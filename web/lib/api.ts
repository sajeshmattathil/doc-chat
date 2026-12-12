export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function api<T = any>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, headers, ...rest } = init;
  const res = await fetch(`/api${path}`, {
    credentials: "same-origin",
    ...rest,
    headers: json !== undefined ? { "content-type": "application/json", ...headers } : headers,
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data?.error || `Request failed (${res.status})`);
  return data as T;
}

export interface Version {
  id: string;
  versionNo: number;
  filename: string;
  sizeBytes: number;
  status: "processing" | "ready" | "failed" | "superseded";
  error: string | null;
  pageCount: number | null;
  chunkCount: number | null;
  warnings: string[];
  summary: string | null;
  suggestedQuestions: string[];
  createdAt: string;
  supersededAt: string | null;
}

export interface Doc {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  current: Version | null;
  pending: Version | null;
  versions: Version[];
}

export interface Source {
  id: string;
  documentId: string;
  versionNo: number;
  title: string;
  pageStart: number;
  pageEnd: number;
  quote: string;
}

export type Status = "answered" | "partial" | "not_found" | "no_documents" | "unavailable" | "redacted" | null;

export interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  status: Status;
  sources: Source[];
}

export interface Conversation {
  id: string;
  title: string;
  updatedAt: string;
}

export const fmtSize = (b: number) => (b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

export const fmtDate = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export const pageLabel = (s: { pageStart: number; pageEnd: number }) =>
  !s.pageStart ? "" : s.pageEnd > s.pageStart ? `pages ${s.pageStart}–${s.pageEnd}` : `page ${s.pageStart}`;
