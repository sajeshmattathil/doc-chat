import { createHash, randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Router } from "express";
import multer from "multer";
import type { Config } from "../config.js";
import type { DB } from "../db.js";
import { now, tx } from "../db.js";
import { detectKind } from "../ingest/extract.js";
import type { PipelineDeps } from "../ingest/pipeline.js";
import { processVersion } from "../ingest/pipeline.js";

export interface VersionRow {
  id: string;
  document_id: string;
  version_no: number;
  filename: string;
  size_bytes: number;
  status: string;
  error: string | null;
  page_count: number | null;
  chunk_count: number | null;
  warnings: string | null;
  summary: string | null;
  suggested_questions: string | null;
  created_at: string;
  superseded_at: string | null;
}

const titleFromFilename = (name: string) =>
  name.replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").trim().slice(0, 200) || "Untitled";

/** Deletes a document and everything derived from it. Returns file paths to remove. */
export function deleteDocument(db: DB, userId: string, documentId: string): string[] | null {
  return tx(db, () => {
    const doc = db.prepare("SELECT id FROM documents WHERE id = ? AND user_id = ?").get(documentId, userId);
    if (!doc) return null;
    const files = (
      db
        .prepare("SELECT storage_path FROM document_versions WHERE document_id = ? AND user_id = ?")
        .all(documentId, userId) as { storage_path: string | null }[]
    )
      .map((f) => f.storage_path)
      .filter((p): p is string => !!p);

    db.prepare(
      "DELETE FROM chunks_fts WHERE rowid IN (SELECT id FROM chunks WHERE document_id = ? AND user_id = ?)",
    ).run(documentId, userId);
    db.prepare("DELETE FROM chunks WHERE document_id = ? AND user_id = ?").run(documentId, userId);

    // Answers that quoted this document contain its text: redact them.
    db.prepare(
      `UPDATE messages SET content = ?, status = 'redacted', sources = '[]'
        WHERE user_id = ? AND id IN (SELECT message_id FROM message_documents WHERE document_id = ?)`,
    ).run("This answer was removed because a document it quoted was deleted.", userId, documentId);
    db.prepare("DELETE FROM message_documents WHERE document_id = ?").run(documentId);

    db.prepare("DELETE FROM document_versions WHERE document_id = ? AND user_id = ?").run(documentId, userId);
    db.prepare("DELETE FROM documents WHERE id = ? AND user_id = ?").run(documentId, userId);
    return files;
  });
}

export function documentsRouter(db: DB, cfg: Config, deps: PipelineDeps, onQueued?: (p: Promise<void>) => void) {
  const r = Router();
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: cfg.maxUploadBytes, files: 1 } });

  const listDocs = (userId: string) => {
    const docs = db
      .prepare("SELECT id, title, current_version_id, created_at, updated_at FROM documents WHERE user_id = ? ORDER BY updated_at DESC")
      .all(userId) as { id: string; title: string; current_version_id: string | null; created_at: string; updated_at: string }[];
    const versions = db
      .prepare(
        `SELECT id, document_id, version_no, filename, size_bytes, status, error, page_count, chunk_count, warnings,
                summary, suggested_questions, created_at, superseded_at
           FROM document_versions WHERE user_id = ? ORDER BY version_no DESC`,
      )
      .all(userId) as unknown as VersionRow[];
    return docs.map((d) => {
      const vs = versions.filter((v) => v.document_id === d.id);
      const current = vs.find((v) => v.id === d.current_version_id) ?? null;
      const pending = vs.find((v) => v.status === "processing" || (v.status === "failed" && v.version_no > (current?.version_no ?? 0))) ?? null;
      const shape = (v: VersionRow) => ({
        id: v.id,
        versionNo: v.version_no,
        filename: v.filename,
        sizeBytes: v.size_bytes,
        status: v.status,
        error: v.error,
        pageCount: v.page_count,
        chunkCount: v.chunk_count,
        warnings: v.warnings ? (JSON.parse(v.warnings) as string[]) : [],
        summary: v.summary,
        suggestedQuestions: v.suggested_questions ? (JSON.parse(v.suggested_questions) as string[]) : [],
        createdAt: v.created_at,
        supersededAt: v.superseded_at,
      });
      return {
        id: d.id,
        title: d.title,
        createdAt: d.created_at,
        updatedAt: d.updated_at,
        current: current ? shape(current) : null,
        pending: pending ? shape(pending) : null,
        versions: vs.map(shape),
      };
    });
  };

  r.get("/", (req, res) => {
    res.json({ documents: listDocs(req.userId!) });
  });

  /**
   * Upload a file. With `documentId` it becomes a new version of that document; otherwise a
   * new document is created. Identical re-uploads (same bytes as the current version) are
   * rejected so nobody thinks they updated a file when nothing changed.
   */
  r.post("/", (req, res, next) => {
    upload.single("file")(req, res, (err: unknown) => {
      if (err) {
        const msg = (err as { code?: string }).code === "LIMIT_FILE_SIZE"
          ? `File is too large (max ${Math.round(cfg.maxUploadBytes / 1048576)} MB).`
          : "Upload failed.";
        return res.status(400).json({ error: msg });
      }
      next();
    });
  }, async (req, res) => {
    const userId = req.userId!;
    const file = req.file;
    if (!file) return res.status(400).json({ error: "Choose a file to upload." });
    const filename = path.basename(Buffer.from(file.originalname, "latin1").toString("utf8")).slice(0, 255);
    const kind = detectKind(filename, file.mimetype, file.buffer);
    if (!kind) return res.status(415).json({ error: "Unsupported file type. Upload a PDF, Word (.docx), text or Markdown file." });

    const sha256 = createHash("sha256").update(file.buffer).digest("hex");
    const documentId = typeof req.body?.documentId === "string" && req.body.documentId ? req.body.documentId : null;

    let docId: string;
    let versionNo = 1;
    if (documentId) {
      const doc = db.prepare("SELECT id, current_version_id FROM documents WHERE id = ? AND user_id = ?").get(documentId, userId) as
        | { id: string; current_version_id: string | null }
        | undefined;
      if (!doc) return res.status(404).json({ error: "Document not found." });
      const cur = doc.current_version_id
        ? (db.prepare("SELECT sha256 FROM document_versions WHERE id = ?").get(doc.current_version_id) as { sha256: string })
        : null;
      if (cur?.sha256 === sha256) return res.status(409).json({ error: "This file is identical to the current version." });
      if (db.prepare("SELECT 1 FROM document_versions WHERE document_id = ? AND status = 'processing'").get(doc.id)) {
        return res.status(409).json({ error: "A version of this document is still processing. Try again when it finishes." });
      }
      docId = doc.id;
      versionNo =
        ((db.prepare("SELECT MAX(version_no) AS n FROM document_versions WHERE document_id = ?").get(doc.id) as { n: number | null }).n ?? 0) + 1;
    } else {
      const dup = db
        .prepare(
          `SELECT d.title FROM documents d JOIN document_versions v ON v.id = d.current_version_id
            WHERE d.user_id = ? AND v.sha256 = ?`,
        )
        .get(userId, sha256) as { title: string } | undefined;
      if (dup) return res.status(409).json({ error: `You already uploaded this exact file as "${dup.title}".` });
      docId = randomUUID();
      const t = now();
      db.prepare("INSERT INTO documents (id, user_id, title, current_version_id, created_at, updated_at) VALUES (?,?,?,?,?,?)").run(
        docId,
        userId,
        titleFromFilename(filename),
        null,
        t,
        t,
      );
    }

    const versionId = randomUUID();
    const dir = path.join(cfg.uploadDir, userId);
    await mkdir(dir, { recursive: true });
    const storagePath = path.join(dir, `${versionId}.bin`);
    await writeFile(storagePath, file.buffer);
    db.prepare(
      `INSERT INTO document_versions (id, document_id, user_id, version_no, filename, mime, size_bytes, sha256, status, storage_path, created_at)
       VALUES (?,?,?,?,?,?,?,?, 'processing', ?, ?)`,
    ).run(versionId, docId, userId, versionNo, filename, kind, file.size, sha256, storagePath, now());
    db.prepare("UPDATE documents SET updated_at = ? WHERE id = ?").run(now(), docId);

    const job = processVersion(deps, versionId);
    onQueued?.(job);
    res.status(202).json({ documentId: docId, versionId, versionNo });
  });

  r.patch("/:id", (req, res) => {
    const title = typeof req.body?.title === "string" ? req.body.title.trim().slice(0, 200) : "";
    if (!title) return res.status(400).json({ error: "Title can't be empty." });
    const out = db.prepare("UPDATE documents SET title = ? WHERE id = ? AND user_id = ?").run(title, req.params.id, req.userId!);
    if (!out.changes) return res.status(404).json({ error: "Document not found." });
    res.json({ ok: true });
  });

  r.delete("/:id", async (req, res) => {
    const files = deleteDocument(db, req.userId!, req.params.id);
    if (!files) return res.status(404).json({ error: "Document not found." });
    await Promise.all(files.map((f) => rm(f, { force: true })));
    res.json({ ok: true });
  });

  return r;
}
