import type { DB } from "./db.js";
import type { Embedder } from "./ai/embeddings.js";
import { dot, fromBlob } from "./ai/embeddings.js";

export interface RetrievedChunk {
  chunkId: number;
  documentId: string;
  versionId: string;
  versionNo: number;
  title: string;
  pageStart: number;
  pageEnd: number;
  text: string;
  /** Cosine similarity to the query (0..1 for normalised vectors). */
  similarity: number;
  /** True when the keyword index also matched this chunk. */
  keywordHit: boolean;
  score: number;
}

interface Row {
  id: number;
  document_id: string;
  version_id: string;
  version_no: number;
  title: string;
  page_start: number;
  page_end: number;
  text: string;
  embedding: Uint8Array;
}

const STOP = new Set(
  "a an and are as at be by can do does for from has have how i if in into is it its me my of on or our so that the their them then there these they this to us was we what when where which who why will with you your".split(
    " ",
  ),
);

/** Builds a safe FTS5 query: quoted terms OR-ed together (user text never becomes syntax). */
export function ftsQuery(question: string): string | null {
  const terms = (question.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((t) => t.length > 1 && !STOP.has(t));
  const uniq = [...new Set(terms)].slice(0, 16);
  return uniq.length ? uniq.map((t) => `"${t}"`).join(" OR ") : null;
}

/**
 * Hybrid search over the user's *current* document versions only:
 * dense similarity (meaning) + BM25 keywords (exact numbers, names, clause ids), merged
 * with reciprocal-rank fusion. Every SQL statement filters by user_id.
 */
export async function retrieve(
  db: DB,
  embedder: Embedder,
  userId: string,
  question: string,
  opts: { documentIds?: string[]; k?: number } = {},
): Promise<RetrievedChunk[]> {
  const k = opts.k ?? 8;
  const docFilter = opts.documentIds?.length
    ? ` AND d.id IN (${opts.documentIds.map(() => "?").join(",")})`
    : "";
  const params = [userId, userId, ...(opts.documentIds ?? [])];

  const rows = db
    .prepare(
      `SELECT c.id, c.document_id, c.version_id, v.version_no, d.title, c.page_start, c.page_end, c.text, c.embedding
         FROM chunks c
         JOIN documents d ON d.id = c.document_id AND d.current_version_id = c.version_id
         JOIN document_versions v ON v.id = c.version_id
        WHERE c.user_id = ? AND d.user_id = ?${docFilter}`,
    )
    .all(...params) as unknown as Row[];
  if (!rows.length) return [];

  const qv = await embedder.embedQuery(question);
  const dense = rows
    .map((r) => ({ r, sim: dot(qv, fromBlob(r.embedding)) }))
    .sort((a, b) => b.sim - a.sim);

  const keyword = new Map<number, number>();
  const fq = ftsQuery(question);
  if (fq) {
    const allowed = new Set(rows.map((r) => r.id));
    const hits = db
      .prepare(
        `SELECT f.rowid AS id FROM chunks_fts f JOIN chunks c ON c.id = f.rowid
          WHERE chunks_fts MATCH ? AND c.user_id = ? ORDER BY bm25(chunks_fts) LIMIT 40`,
      )
      .all(fq, userId) as { id: number }[];
    let rank = 0;
    for (const h of hits) if (allowed.has(h.id)) keyword.set(h.id, rank++);
  }

  const fused = new Map<number, { r: Row; sim: number; score: number }>();
  dense.slice(0, 40).forEach(({ r, sim }, i) => fused.set(r.id, { r, sim, score: 1 / (60 + i) }));
  for (const [id, rank] of keyword) {
    const cur = fused.get(id);
    if (cur) cur.score += 1 / (60 + rank);
    else {
      const d = dense.find((x) => x.r.id === id)!;
      fused.set(id, { r: d.r, sim: d.sim, score: 1 / (60 + rank) });
    }
  }

  return [...fused.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, k)
    .map(({ r, sim, score }) => ({
      chunkId: r.id,
      documentId: r.document_id,
      versionId: r.version_id,
      versionNo: r.version_no,
      title: r.title,
      pageStart: r.page_start,
      pageEnd: r.page_end,
      text: r.text,
      similarity: sim,
      keywordHit: keyword.has(r.id),
      score,
    }));
}
