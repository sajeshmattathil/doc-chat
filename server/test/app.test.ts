import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { Client, makeBlankPdf, makePolicyPdf, startServer } from "./helpers.js";

type Srv = Awaited<ReturnType<typeof startServer>>;

describe("documents end to end", () => {
  let srv: Srv;
  let alice: Client;
  let bob: Client;
  let docId: string;

  before(async () => {
    srv = await startServer();
    alice = new Client(srv.base);
    bob = new Client(srv.base);
    assert.equal((await alice.signup("alice@example.com")).status, 201);
    assert.equal((await bob.signup("bob@example.com")).status, 201);
  });
  after(() => srv.close());

  test("auth: wrong password and duplicate email are rejected", async () => {
    const anon = new Client(srv.base);
    assert.equal((await anon.req("POST", "/api/auth/login", { email: "alice@example.com", password: "nope-nope-nope" })).status, 401);
    assert.equal((await anon.signup("alice@example.com")).status, 409);
    assert.equal((await anon.req("GET", "/api/documents")).status, 401);
  });

  test("a PDF table keeps each row on one line", async () => {
    const up = await alice.upload("Acme_Policy.pdf", await makePolicyPdf("30 days"));
    assert.equal(up.status, 202);
    docId = up.json.documentId;
    await srv.idle();
    const { json } = await alice.req("GET", "/api/documents");
    const doc = json.documents.find((d: any) => d.id === docId);
    assert.equal(doc.current.status, "ready");
    assert.equal(doc.current.pageCount, 2);
    assert.equal(doc.title, "Acme Policy");
    const rows = srv.db.prepare("SELECT text FROM chunks WHERE document_id = ?").all(docId) as { text: string }[];
    assert.ok(rows.some((r) => r.text.includes("Notice period | 30 days")), "table row kept together");
  });

  test("answers cite their source with page and version", async () => {
    const { json } = await alice.ask("What is the notice period?");
    assert.equal(json.message.status, "answered");
    assert.match(json.message.content, /30 days/);
    assert.match(json.message.content, /\[S1\]/);
    const s = json.message.sources[0];
    assert.equal(s.documentId, docId);
    assert.equal(s.pageStart, 2);
    assert.equal(s.versionNo, 1);
  });

  test("questions the documents can't answer get 'not found', not a guess", async () => {
    const { json } = await alice.ask("Who won the cricket world cup?");
    assert.equal(json.message.status, "not_found");
    assert.equal(json.message.sources.length, 0);
  });

  test("privacy: another user can't see, search, scope to or delete the document", async () => {
    assert.equal((await bob.req("GET", "/api/documents")).json.documents.length, 0);
    const ask = await bob.ask("What is the notice period?");
    assert.equal(ask.json.message.status, "no_documents");
    assert.equal((await bob.ask("notice period", { documentIds: [docId] })).status, 404);
    assert.equal((await bob.req("DELETE", `/api/documents/${docId}`)).status, 404);
    assert.equal((await bob.upload("x.pdf", await makePolicyPdf("1 day"), docId)).status, 404);
  });

  test("a new version replaces the old one in answers, and the old text is deleted", async () => {
    const before = srv.db.prepare("SELECT id FROM document_versions WHERE document_id = ? AND version_no = 1").get(docId) as {
      id: string;
    };
    const up = await alice.upload("Acme_Policy_v2.pdf", await makePolicyPdf("60 days"), docId);
    assert.equal(up.status, 202);
    assert.equal(up.json.versionNo, 2);
    await srv.idle();

    const { json } = await alice.ask("What is the notice period?");
    assert.match(json.message.content, /60 days/);
    assert.doesNotMatch(json.message.content, /30 days/);
    assert.equal(json.message.sources[0].versionNo, 2);

    const oldChunks = srv.db.prepare("SELECT COUNT(*) AS n FROM chunks WHERE version_id = ?").get(before.id) as { n: number };
    assert.equal(oldChunks.n, 0);
    const v1 = srv.db.prepare("SELECT status, storage_path FROM document_versions WHERE id = ?").get(before.id) as any;
    assert.equal(v1.status, "superseded");
    assert.equal(v1.storage_path, null);
    const fts = srv.db.prepare("SELECT COUNT(*) AS n FROM chunks_fts WHERE chunks_fts MATCH '\"30\"'").get() as { n: number };
    assert.equal(fts.n, 0, "old keyword rows removed");
  });

  test("uploading the identical file again is refused", async () => {
    const same = await alice.upload("again.pdf", await makePolicyPdf("60 days"), docId);
    assert.equal(same.status, 409);
  });

  test("a PDF with no text layer fails with a clear reason", async () => {
    const up = await alice.upload("scan.pdf", await makeBlankPdf());
    await srv.idle();
    const { json } = await alice.req("GET", "/api/documents");
    const doc = json.documents.find((d: any) => d.id === up.json.documentId);
    assert.equal(doc.current, null);
    assert.equal(doc.pending.status, "failed");
    assert.match(doc.pending.error, /no text layer/i);
    await alice.req("DELETE", `/api/documents/${up.json.documentId}`);
  });

  test("unsupported files are rejected", async () => {
    const up = await alice.upload("photo.png", new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0]));
    assert.equal(up.status, 415);
  });

  test("delete removes the file, chunks, keyword rows and redacts answers that quoted it", async () => {
    const conv = await alice.ask("What is the annual leave?");
    assert.equal(conv.json.message.status, "answered");
    const userDir = path.join(srv.cfg.uploadDir, (await alice.req("GET", "/api/me")).json.user.id);
    assert.ok(readdirSync(userDir).length > 0);

    assert.equal((await alice.req("DELETE", `/api/documents/${docId}`)).status, 200);
    assert.equal((srv.db.prepare("SELECT COUNT(*) AS n FROM chunks WHERE document_id = ?").get(docId) as any).n, 0);
    assert.equal((srv.db.prepare("SELECT COUNT(*) AS n FROM chunks_fts").get() as any).n, 0);
    assert.equal((srv.db.prepare("SELECT COUNT(*) AS n FROM document_versions WHERE document_id = ?").get(docId) as any).n, 0);
    assert.equal(readdirSync(userDir).length, 0, "files removed from disk");

    const thread = await alice.req("GET", `/api/chat/conversations/${conv.json.conversationId}`);
    const answer = thread.json.messages.find((m: any) => m.role === "assistant");
    assert.equal(answer.status, "redacted");
    assert.doesNotMatch(answer.content, /24 days/);
    assert.deepEqual(answer.sources, []);
  });

  test("deleting the account removes everything", async () => {
    const up = await bob.upload("bob.txt", new TextEncoder().encode("Bob's secret recipe uses saffron."));
    await srv.idle();
    const me = (await bob.req("GET", "/api/me")).json.user.id;
    assert.equal((await bob.req("DELETE", "/api/me")).status, 200);
    assert.equal((srv.db.prepare("SELECT COUNT(*) AS n FROM chunks WHERE user_id = ?").get(me) as any).n, 0);
    assert.equal((srv.db.prepare("SELECT COUNT(*) AS n FROM documents WHERE id = ?").get(up.json.documentId) as any).n, 0);
    assert.equal(existsSync(path.join(srv.cfg.uploadDir, me)), false);
  });
});
