/**
 * Turns an uploaded file into plain text pages.
 *
 * PDFs are the hard case: text is stored as positioned fragments, and tables have no
 * structure at all. We rebuild lines from the fragments' coordinates and put " | "
 * between fragments with a wide horizontal gap, so a table row stays on one line with
 * its cells separated. That keeps "Notice period | 30 days" together in one chunk
 * instead of scattering the label and the value.
 */

export interface ExtractedPage {
  /** 1-based page number, or 0 when the format has no pages (DOCX, TXT). */
  page: number;
  text: string;
}

export interface Extracted {
  pages: ExtractedPage[];
  pageCount: number | null;
  warnings: string[];
}

export const SUPPORTED_TYPES: Record<string, string> = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "text/plain": "txt",
  "text/markdown": "md",
};

export function detectKind(filename: string, mime: string, head: Uint8Array): "pdf" | "docx" | "txt" | null {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  const magic = Buffer.from(head.subarray(0, 5)).toString("latin1");
  if (magic.startsWith("%PDF")) return "pdf";
  if (magic.startsWith("PK") && (ext === "docx" || mime.includes("wordprocessingml"))) return "docx";
  if (["txt", "md", "markdown", "csv"].includes(ext) || mime.startsWith("text/")) {
    // Reject binary data pretending to be text.
    const sample = head.subarray(0, 2048);
    let nul = 0;
    for (const b of sample) if (b === 0) nul++;
    return nul === 0 ? "txt" : null;
  }
  return null;
}

interface Frag {
  x: number;
  y: number;
  w: number;
  size: number;
  str: string;
}

function layoutPage(items: any[]): string {
  const frags: Frag[] = [];
  for (const it of items) {
    if (typeof it.str !== "string" || !it.transform) continue;
    if (!it.str.trim()) continue;
    const [a, b, , d, e, f] = it.transform as number[];
    const size = Math.max(Math.hypot(a, b), Math.abs(d), 1);
    frags.push({ x: e, y: f, w: it.width ?? it.str.length * size * 0.5, size, str: it.str });
  }
  // Top of page first, then left to right.
  frags.sort((p, q) => q.y - p.y || p.x - q.x);

  const lines: Frag[][] = [];
  for (const fr of frags) {
    const line = lines[lines.length - 1];
    if (line && Math.abs(line[0].y - fr.y) <= Math.max(2, 0.4 * Math.min(line[0].size, fr.size))) {
      line.push(fr);
    } else {
      lines.push([fr]);
    }
  }

  return lines
    .map((line) => {
      line.sort((p, q) => p.x - q.x);
      let out = "";
      let prevEnd: number | null = null;
      for (const fr of line) {
        if (prevEnd !== null) {
          const gap = fr.x - prevEnd;
          if (gap > fr.size * 1.6) out += " | ";
          else if (gap > fr.size * 0.12 && !out.endsWith(" ") && !fr.str.startsWith(" ")) out += " ";
        }
        out += fr.str;
        prevEnd = fr.x + fr.w;
      }
      return out.replace(/\s+/g, " ").trim();
    })
    .filter(Boolean)
    .join("\n");
}

async function extractPdf(data: Uint8Array): Promise<Extracted> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({
    data,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  }).promise;
  const pages: ExtractedPage[] = [];
  const empty: number[] = [];
  try {
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const text = layoutPage(content.items as any[]);
      if (text.replace(/\W/g, "").length < 20) empty.push(p);
      pages.push({ page: p, text });
      page.cleanup();
    }
  } finally {
    await doc.destroy();
  }
  const warnings: string[] = [];
  if (empty.length === doc.numPages) {
    throw new Error(
      "This PDF has no text layer (it looks like a scanned image). OCR is not supported yet, so it can't be searched.",
    );
  }
  if (empty.length) {
    warnings.push(
      `${empty.length} page(s) have little or no text and can't be searched (scanned images?): ${compactRanges(empty)}.`,
    );
  }
  return { pages, pageCount: doc.numPages, warnings };
}

function htmlToText(html: string): string {
  return html
    .replace(/<\/(td|th)>/gi, " | ")
    .replace(/<\/tr>/gi, "\n")
    .replace(/<(br|\/p|\/h[1-6]|\/li|\/table)[^>]*>/gi, "\n")
    .replace(/<li[^>]*>/gi, "- ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/ \| \n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function extractDocx(data: Uint8Array): Promise<Extracted> {
  const mammoth = await import("mammoth");
  const { value } = await mammoth.convertToHtml({ buffer: Buffer.from(data) });
  const text = htmlToText(value);
  if (!text) throw new Error("This Word document has no readable text.");
  return { pages: [{ page: 0, text }], pageCount: null, warnings: [] };
}

export async function extractText(kind: "pdf" | "docx" | "txt", data: Uint8Array): Promise<Extracted> {
  if (kind === "pdf") return extractPdf(data);
  if (kind === "docx") return extractDocx(data);
  const text = new TextDecoder("utf-8").decode(data).replace(/\r\n/g, "\n").trim();
  if (!text) throw new Error("The file is empty.");
  return { pages: [{ page: 0, text }], pageCount: null, warnings: [] };
}

export function compactRanges(nums: number[]): string {
  const out: string[] = [];
  for (let i = 0; i < nums.length; i++) {
    let j = i;
    while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j++;
    out.push(i === j ? `${nums[i]}` : `${nums[i]}-${nums[j]}`);
    i = j;
  }
  return out.join(", ");
}
