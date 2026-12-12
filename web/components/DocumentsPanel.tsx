"use client";

import { useRef, useState } from "react";
import { api, type Doc, fmtDate, fmtSize } from "@/lib/api";
import Modal from "./Modal";

const ACCEPT = ".pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown";

const titleOf = (filename: string) => filename.replace(/\.[^.]+$/, "").replace(/_+/g, " ").trim().toLowerCase();

function StatusPill({ doc }: { doc: Doc }) {
  if (doc.pending?.status === "processing")
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-soft px-2 py-0.5 text-xs font-medium text-brand">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brand" />
        {doc.current ? `Processing v${doc.pending.versionNo}…` : "Processing…"}
      </span>
    );
  if (doc.pending?.status === "failed")
    return <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-bad">v{doc.pending.versionNo} failed</span>;
  if (doc.current)
    return (
      <span className="rounded-full bg-green-50 px-2 py-0.5 text-xs font-medium text-ok">
        v{doc.current.versionNo}
        {doc.current.pageCount ? ` · ${doc.current.pageCount} pages` : ""}
      </span>
    );
  return null;
}

export default function DocumentsPanel({
  docs,
  scope,
  setScope,
  onChanged,
  onAsk,
}: {
  docs: Doc[];
  scope: string[];
  setScope: (ids: string[]) => void;
  onChanged: () => void;
  onAsk: (q: string) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [target, setTarget] = useState<string | null>(null); // document id for "new version"
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState<null | { file: File; match: Doc }>(null);
  const [confirmDelete, setConfirmDelete] = useState<Doc | null>(null);

  const pick = (docId: string | null) => {
    setTarget(docId);
    setError("");
    fileRef.current?.click();
  };

  async function send(file: File, documentId: string | null) {
    setBusy(true);
    setError("");
    try {
      const fd = new FormData();
      fd.append("file", file);
      if (documentId) fd.append("documentId", documentId);
      const res = await api<{ documentId: string }>("/documents", { method: "POST", body: fd });
      setOpen(res.documentId);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setBusy(false);
    }
  }

  function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (target) return send(file, target);
    // Same name as an existing document? Ask whether this is a new version of it.
    const match = docs.find(
      (d) => d.title.toLowerCase() === titleOf(file.name) || d.versions.some((v) => v.filename.toLowerCase() === file.name.toLowerCase()),
    );
    if (match) setAsk({ file, match });
    else send(file, null);
  }

  async function doDelete(doc: Doc) {
    setConfirmDelete(null);
    try {
      await api(`/documents/${doc.id}`, { method: "DELETE" });
      setScope(scope.filter((id) => id !== doc.id));
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed.");
    }
  }

  const toggleScope = (id: string) => setScope(scope.includes(id) ? scope.filter((x) => x !== id) : [...scope, id]);

  return (
    <section aria-labelledby="docs-h" className="flex min-h-0 flex-col">
      <div className="flex items-center justify-between gap-2">
        <h2 id="docs-h" className="text-sm font-semibold uppercase tracking-wide text-muted">
          Documents
        </h2>
        <button
          onClick={() => pick(null)}
          disabled={busy}
          className="rounded-lg bg-brand px-3 py-1.5 text-sm font-medium text-white disabled:opacity-60"
        >
          {busy ? "Uploading…" : "Upload"}
        </button>
        <input ref={fileRef} type="file" accept={ACCEPT} className="hidden" onChange={onFile} />
      </div>
      <p className="mt-1 text-xs text-muted">PDF, Word, text or Markdown · up to 25 MB</p>
      {error && (
        <p role="alert" className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-bad">
          {error}
        </p>
      )}

      {docs.length === 0 && (
        <div className="mt-4 rounded-xl border border-dashed border-line p-5 text-sm text-muted">
          No documents yet. Upload a contract, policy, manual or report, then ask questions about it.
        </div>
      )}

      <ul className="mt-3 min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
        {docs.map((d) => {
          const isOpen = open === d.id;
          const v = d.current;
          return (
            <li key={d.id} className="rounded-xl border border-line bg-white">
              <div className="flex items-start gap-2 p-3">
                <input
                  type="checkbox"
                  className="mt-1 h-4 w-4 accent-brand"
                  aria-label={`Search only selected documents: ${d.title}`}
                  disabled={!v}
                  checked={scope.includes(d.id)}
                  onChange={() => toggleScope(d.id)}
                />
                <button className="min-w-0 flex-1 text-left" onClick={() => setOpen(isOpen ? null : d.id)} aria-expanded={isOpen}>
                  <div className="truncate font-medium">{d.title}</div>
                  <div className="mt-1">
                    <StatusPill doc={d} />
                  </div>
                </button>
              </div>

              {isOpen && (
                <div className="space-y-3 border-t border-line px-3 pb-3 pt-3 text-sm">
                  {d.pending?.status === "failed" && (
                    <p className="rounded-lg bg-red-50 px-3 py-2 text-bad">
                      {d.pending.filename}: {d.pending.error}
                      {d.current ? ` Answers still use v${d.current.versionNo}.` : ""}
                    </p>
                  )}
                  {v?.warnings.map((w) => (
                    <p key={w} className="rounded-lg bg-amber-50 px-3 py-2 text-warn">
                      {w}
                    </p>
                  ))}
                  {v?.summary && (
                    <div>
                      <div className="text-xs font-medium text-muted">AI summary (check against the document)</div>
                      <p className="mt-1">{v.summary}</p>
                    </div>
                  )}
                  {!!v?.suggestedQuestions.length && (
                    <div className="flex flex-wrap gap-1.5">
                      {v.suggestedQuestions.map((q) => (
                        <button key={q} onClick={() => onAsk(q)} className="rounded-full border border-line px-2.5 py-1 text-left text-xs hover:bg-panel">
                          {q}
                        </button>
                      ))}
                    </div>
                  )}
                  <div>
                    <div className="text-xs font-medium text-muted">Versions</div>
                    <ul className="mt-1 space-y-1">
                      {d.versions.map((ver) => (
                        <li key={ver.id} className="flex flex-wrap items-baseline gap-x-2 text-xs">
                          <span className="font-medium">v{ver.versionNo}</span>
                          <span className="truncate">{ver.filename}</span>
                          <span className="text-muted">
                            {fmtSize(ver.sizeBytes)} · {fmtDate(ver.createdAt)}
                          </span>
                          <span className={ver.id === v?.id ? "text-ok" : "text-muted"}>
                            {ver.id === v?.id ? "answers use this" : ver.status === "superseded" ? "replaced, text deleted" : ver.status}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div className="flex gap-2">
                    <button
                      onClick={() => pick(d.id)}
                      disabled={d.pending?.status === "processing"}
                      className="rounded-lg border border-line px-3 py-1.5 font-medium disabled:opacity-50"
                    >
                      Upload new version
                    </button>
                    <button onClick={() => setConfirmDelete(d)} className="rounded-lg border border-red-200 px-3 py-1.5 font-medium text-bad">
                      Delete
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {ask && (
        <Modal title="New version of an existing document?" onClose={() => setAsk(null)}>
          <p>
            <b className="text-ink">{ask.file.name}</b> looks like <b className="text-ink">{ask.match.title}</b>. If it is a newer version,
            answers will come only from the new file and the old file&apos;s text will be deleted.
          </p>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <button onClick={() => setAsk(null)} className="rounded-lg px-3 py-2 font-medium text-ink">
              Cancel
            </button>
            <button
              onClick={() => {
                const a = ask;
                setAsk(null);
                send(a.file, null);
              }}
              className="rounded-lg border border-line px-3 py-2 font-medium text-ink"
            >
              Keep both
            </button>
            <button
              data-autofocus
              onClick={() => {
                const a = ask;
                setAsk(null);
                send(a.file, a.match.id);
              }}
              className="rounded-lg bg-brand px-3 py-2 font-medium text-white"
            >
              Replace with new version
            </button>
          </div>
        </Modal>
      )}

      {confirmDelete && (
        <Modal title={`Delete “${confirmDelete.title}”?`} onClose={() => setConfirmDelete(null)}>
          <p>
            This permanently deletes the file, all {confirmDelete.versions.length} version(s), its search index, and removes chat answers that
            quoted it. This can&apos;t be undone.
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <button data-autofocus onClick={() => setConfirmDelete(null)} className="rounded-lg px-3 py-2 font-medium text-ink">
              Cancel
            </button>
            <button onClick={() => doDelete(confirmDelete)} className="rounded-lg bg-bad px-3 py-2 font-medium text-white">
              Delete permanently
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
