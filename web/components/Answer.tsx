"use client";

import { useState } from "react";
import { type Message, pageLabel } from "@/lib/api";

const NOTICES: Record<string, { tone: string; text: string }> = {
  not_found: {
    tone: "bg-amber-50 text-warn border-amber-200",
    text: "I couldn't find this in your documents, so I won't guess. Try rephrasing, or check that the right document is uploaded and selected.",
  },
  no_documents: {
    tone: "bg-panel text-muted border-line",
    text: "Upload a document first. I only answer from your own documents.",
  },
  unavailable: {
    tone: "bg-red-50 text-bad border-red-200",
    text: "The answer model isn't configured on the server (missing API key), so I can't answer yet.",
  },
  redacted: {
    tone: "bg-panel text-muted border-line",
    text: "This answer was removed because a document it quoted was deleted.",
  },
};

/** Renders "text [S1] more [S2]" with clickable citation chips. */
function WithCitations({ text, onCite, active }: { text: string; onCite: (id: string) => void; active: string | null }) {
  const parts = text.split(/(\[S\d+\])/g);
  return (
    <>
      {parts.map((p, i) => {
        const m = p.match(/^\[(S(\d+))\]$/);
        if (!m) return <span key={i}>{p}</span>;
        return (
          <button
            key={i}
            onClick={() => onCite(m[1])}
            aria-label={`Show source ${m[2]}`}
            className={`mx-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded px-1 align-baseline text-[11px] font-semibold ${
              active === m[1] ? "bg-brand text-white" : "bg-brand-soft text-brand"
            }`}
          >
            {m[2]}
          </button>
        );
      })}
    </>
  );
}

export default function Answer({ msg, current }: { msg: Message; current: Record<string, number> }) {
  const [active, setActive] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  if (msg.status && NOTICES[msg.status]) {
    const n = NOTICES[msg.status];
    return <div className={`rounded-xl border px-4 py-3 text-sm ${n.tone}`}>{n.text}</div>;
  }

  const outdated = msg.sources.filter((s) => current[s.documentId] !== undefined && current[s.documentId] !== s.versionNo);
  return (
    <div className="rounded-xl border border-line bg-white px-4 py-3">
      {outdated.length > 0 && (
        <div className="mb-2 rounded-lg bg-amber-50 px-3 py-2 text-xs font-medium text-warn">
          This answer used an older version of {[...new Set(outdated.map((s) => s.title))].join(", ")} that has since been replaced. Ask again
          to get an answer from the current version.
        </div>
      )}
      {msg.status === "partial" && (
        <div className="mb-2 text-xs font-medium text-warn">Partial answer: your documents only cover part of this question.</div>
      )}
      <div className="whitespace-pre-wrap leading-relaxed">
        <WithCitations text={msg.content} active={active} onCite={(id) => setActive(active === id ? null : id)} />
      </div>
      {msg.sources.length > 0 && (
        <div className="mt-3 border-t border-line pt-3">
          <div className="text-xs font-medium text-muted">Sources</div>
          <ol className="mt-2 space-y-2">
            {msg.sources.map((s) => {
              const n = s.id.slice(1);
              const isOpen = expanded[s.id] || active === s.id;
              return (
                <li
                  key={s.id}
                  className={`rounded-lg border p-2.5 text-sm ${active === s.id ? "border-brand bg-brand-soft/40" : "border-line"}`}
                >
                  <button
                    className="flex w-full items-baseline gap-2 text-left"
                    onClick={() => setExpanded({ ...expanded, [s.id]: !isOpen })}
                    aria-expanded={isOpen}
                  >
                    <span className="inline-flex h-5 min-w-5 items-center justify-center rounded bg-brand-soft px-1 text-[11px] font-semibold text-brand">
                      {n}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-medium">{s.title}</span>
                    <span className="shrink-0 text-xs text-muted">
                      v{s.versionNo}
                      {current[s.documentId] !== undefined && current[s.documentId] !== s.versionNo ? " (replaced)" : ""}
                      {pageLabel(s) ? ` · ${pageLabel(s)}` : ""}
                    </span>
                  </button>
                  <blockquote className={`mt-2 whitespace-pre-wrap border-l-2 border-line pl-3 text-xs text-muted ${isOpen ? "" : "line-clamp-3"}`}>
                    {s.quote}
                  </blockquote>
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </div>
  );
}
