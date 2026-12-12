import type { ExtractedPage } from "./extract.js";

export interface Chunk {
  ord: number;
  pageStart: number;
  pageEnd: number;
  text: string;
}

/**
 * Splits pages into ~TARGET-character chunks on line boundaries, so a table row is never
 * cut in half. Chunks overlap by roughly OVERLAP characters so a fact near a boundary is
 * still found. A table's header row is repeated at the top of a chunk that continues the
 * table, otherwise "30 | 45" would lose the meaning of its columns.
 */
const TARGET = 1100;
const OVERLAP = 180;

const isTableRow = (line: string) => (line.match(/ \| /g)?.length ?? 0) >= 1;

export function chunkPages(pages: ExtractedPage[]): Chunk[] {
  const chunks: Chunk[] = [];
  let buf: { line: string; page: number }[] = [];
  let size = 0;
  let tableHeader: string | null = null;

  const flush = () => {
    if (!buf.length) return;
    const text = buf.map((b) => b.line).join("\n").trim();
    if (text) {
      chunks.push({ ord: chunks.length, pageStart: buf[0].page, pageEnd: buf[buf.length - 1].page, text });
    }
    // Keep the tail as overlap for the next chunk.
    const keep: typeof buf = [];
    let kept = 0;
    for (let i = buf.length - 1; i >= 0 && kept < OVERLAP; i--) {
      keep.unshift(buf[i]);
      kept += buf[i].line.length + 1;
    }
    buf = keep.length === buf.length ? [] : keep;
    size = buf.reduce((n, b) => n + b.line.length + 1, 0);
    // Repeat the table header when the next chunk starts inside a table.
    if (tableHeader && buf.length && isTableRow(buf[0].line) && buf[0].line !== tableHeader) {
      buf.unshift({ line: tableHeader, page: buf[0].page });
      size += tableHeader.length + 1;
    }
  };

  for (const p of pages) {
    // Chunks never span pages, so every citation can point to one exact page.
    if (buf.length && buf[buf.length - 1].page !== p.page) {
      flush();
      buf = [];
      size = 0;
      // A table that continues onto this page gets its header repeated here too.
      const first = p.text.split("\n").find((l) => l.trim())?.trim() ?? "";
      if (tableHeader && isTableRow(first) && first !== tableHeader) {
        buf.push({ line: tableHeader, page: p.page });
        size = tableHeader.length + 1;
      }
    }
    for (const raw of p.text.split("\n")) {
      const line = raw.trim();
      if (!line) continue;
      if (isTableRow(line)) {
        if (!tableHeader) tableHeader = line;
      } else {
        tableHeader = null;
      }
      // Very long single lines (minified text) get hard-split.
      const parts = line.length > TARGET ? line.match(new RegExp(`.{1,${TARGET}}`, "g")) ?? [line] : [line];
      for (const part of parts) {
        if (size + part.length > TARGET && buf.length) flush();
        buf.push({ line: part, page: p.page });
        size += part.length + 1;
      }
    }
  }
  if (buf.length) {
    // Avoid emitting a final chunk that is only overlap from the previous one.
    const last = chunks[chunks.length - 1];
    const text = buf.map((b) => b.line).join("\n").trim();
    if (!last || !last.text.endsWith(text)) {
      chunks.push({ ord: chunks.length, pageStart: buf[0].page, pageEnd: buf[buf.length - 1].page, text });
    }
  }
  return chunks;
}
