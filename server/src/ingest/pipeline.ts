import { readFile, rm } from "node:fs/promises";
import type { DB } from "../db.js";
import { now, tx } from "../db.js";
import type { Embedder } from "../ai/embeddings.js";
import { toBlob } from "../ai/embeddings.js";
import type { LLM } from "../ai/llm.js";
import { chunkPages } from "./chunk.js";
import { extractText } from "./extract.js";
import { summarise } from "../answer.js";

export interface PipelineDeps {
  db: DB;
  embedder: Embedder;
  llm: LLM | null;
}

/**
 * Processes one uploaded version: extract → chunk → embed → index. Only when that fully
 * succeeds does the version become the document's current version, and only then is the
 * previous version retired (its chunks, keyword rows and file deleted). Until that moment
 * the old version keeps answering, so there's never a window with no answers, and never a
 * window where both versions answer.
 */
export async function processVersion(deps: PipelineDeps, versionId: string): Promise<void> {
  const { db, embedder } = deps;
  const v = db
    .prepare("SELECT id, document_id, user_id, storage_path, mime, filename FROM document_versions WHERE id = ?")
    .get(versionId) as
    | { id: string; document_id: string; user_id: string; storage_path: string; mime: string; filename: string }
    | undefined;
  if (!v) return;

  try {
    const data = new Uint8Array(await readFile(v.storage_path));
    const kind = v.mime as "pdf" | "docx" | "txt";
    const extracted = await extractText(kind, data);
    const docTitle = (db.prepare("SELECT title FROM documents WHERE id = ?").get(v.document_id) as { title: string })
      .title;
    const chunks = chunkPages(extracted.pages);
    if (!chunks.length) throw new Error("No readable text was found in this file.");

    // The title and page go into the embedded text so "the leave policy" can match a chunk
    // whose body never repeats the document's name.
    const vectors = await embedder.embedPassages(
      chunks.map((c) => `${docTitle}${c.pageStart ? ` (page ${c.pageStart})` : ""}\n${c.text}`),
    );

    // The document may have been deleted while we were embedding.
    const stillThere = db.prepare("SELECT 1 FROM document_versions WHERE id = ?").get(v.id);
    if (!stillThere) return;

    const retired = tx(db, () => {
      const ins = db.prepare(
        "INSERT INTO chunks (version_id, document_id, user_id, ord, page_start, page_end, text, embedding) VALUES (?,?,?,?,?,?,?,?)",
      );
      const insFts = db.prepare("INSERT INTO chunks_fts (rowid, text) VALUES (?, ?)");
      chunks.forEach((c, i) => {
        const r = ins.run(v.id, v.document_id, v.user_id, c.ord, c.pageStart, c.pageEnd, c.text, toBlob(vectors[i]));
        insFts.run(Number(r.lastInsertRowid), `${docTitle}\n${c.text}`);
      });
      db.prepare(
        "UPDATE document_versions SET status='ready', error=NULL, page_count=?, chunk_count=?, warnings=? WHERE id=?",
      ).run(extracted.pageCount, chunks.length, JSON.stringify(extracted.warnings), v.id);

      const prev = db
        .prepare("SELECT current_version_id AS id FROM documents WHERE id = ?")
        .get(v.document_id) as { id: string | null };
      db.prepare("UPDATE documents SET current_version_id = ?, updated_at = ? WHERE id = ?").run(
        v.id,
        now(),
        v.document_id,
      );
      if (prev?.id && prev.id !== v.id) return retireVersion(db, prev.id);
      return null;
    });
    if (retired) await rm(retired, { force: true });

    if (deps.llm) {
      const sample = chunks
        .slice(0, 8)
        .map((c) => c.text)
        .join("\n\n")
        .slice(0, 7000);
      const s = await summarise(deps.llm, docTitle, sample).catch(() => null);
      if (s) {
        db.prepare("UPDATE document_versions SET summary = ?, suggested_questions = ? WHERE id = ?").run(
          s.summary,
          JSON.stringify(s.questions),
          v.id,
        );
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    db.prepare("UPDATE document_versions SET status='failed', error=? WHERE id=?").run(message.slice(0, 500), v.id);
  }
}

/**
 * Removes everything searchable for a version: chunks and keyword rows. Keeps the version
 * row as history (name, date, size). Returns the file path to delete after the transaction.
 * Must run inside a transaction.
 */
export function retireVersion(db: DB, versionId: string): string | null {
  const row = db.prepare("SELECT storage_path FROM document_versions WHERE id = ?").get(versionId) as
    | { storage_path: string | null }
    | undefined;
  db.prepare("DELETE FROM chunks_fts WHERE rowid IN (SELECT id FROM chunks WHERE version_id = ?)").run(versionId);
  db.prepare("DELETE FROM chunks WHERE version_id = ?").run(versionId);
  db.prepare(
    "UPDATE document_versions SET status='superseded', superseded_at=?, storage_path=NULL, summary=NULL, suggested_questions=NULL WHERE id = ?",
  ).run(now(), versionId);
  return row?.storage_path ?? null;
}
