"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import Answer from "@/components/Answer";
import DocumentsPanel from "@/components/DocumentsPanel";
import Modal from "@/components/Modal";
import { api, ApiError, type Conversation, type Doc, type Message } from "@/lib/api";

export default function Home() {
  const router = useRouter();
  const [me, setMe] = useState<{ email: string } | null>(null);
  const [llmConfigured, setLlmConfigured] = useState(true);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [convs, setConvs] = useState<Conversation[]>([]);
  const [convId, setConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [scope, setScope] = useState<string[]>([]);
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState("");
  const [confirmAccount, setConfirmAccount] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);

  const onAuthError = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 401) router.replace("/login");
      else throw err;
    },
    [router],
  );

  const loadDocs = useCallback(() => api<{ documents: Doc[] }>("/documents").then((r) => setDocs(r.documents)).catch(onAuthError), [onAuthError]);
  const loadConvs = useCallback(
    () => api<{ conversations: Conversation[] }>("/chat/conversations").then((r) => setConvs(r.conversations)).catch(onAuthError),
    [onAuthError],
  );

  useEffect(() => {
    api<{ user: { email: string }; llmConfigured: boolean }>("/me")
      .then((r) => {
        setMe(r.user);
        setLlmConfigured(r.llmConfigured);
        loadDocs();
        loadConvs();
      })
      .catch(onAuthError);
  }, [loadDocs, loadConvs, onAuthError]);

  // Poll while something is processing.
  const processing = docs.some((d) => d.pending?.status === "processing");
  useEffect(() => {
    if (!processing) return;
    const t = setInterval(loadDocs, 2000);
    return () => clearInterval(t);
  }, [processing, loadDocs]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, asking]);

  async function openConversation(id: string) {
    setError("");
    const r = await api<{ messages: Message[] }>(`/chat/conversations/${id}`);
    setConvId(id);
    setMessages(r.messages);
  }

  function newChat() {
    setConvId(null);
    setMessages([]);
    setError("");
  }

  async function ask(q: string) {
    const text = q.trim();
    if (!text || asking) return;
    setQuestion("");
    setError("");
    setAsking(true);
    setMessages((m) => [...m, { id: `tmp-${Date.now()}`, role: "user", content: text, status: null, sources: [] }]);
    try {
      const r = await api<{ conversationId: string; message: Message }>("/chat/ask", {
        method: "POST",
        json: { question: text, conversationId: convId ?? undefined, documentIds: scope.length ? scope : undefined },
      });
      setConvId(r.conversationId);
      setMessages((m) => [...m, r.message]);
      loadConvs();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setAsking(false);
    }
  }

  async function logout() {
    await api("/auth/logout", { method: "POST" }).catch(() => {});
    router.replace("/login");
  }

  async function deleteAccount() {
    await api("/me", { method: "DELETE" });
    router.replace("/signup");
  }

  const readyDocs = docs.filter((d) => d.current);
  const current: Record<string, number> = Object.fromEntries(readyDocs.map((d) => [d.id, d.current!.versionNo]));
  const scopeLabel = scope.length
    ? `Searching ${scope.length} selected document${scope.length > 1 ? "s" : ""}`
    : `Searching all ${readyDocs.length} document${readyDocs.length === 1 ? "" : "s"}`;

  if (!me) return <div className="grid h-full place-items-center text-muted">Loading…</div>;

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center justify-between border-b border-line px-4 py-3">
        <div className="font-semibold tracking-tight">DocChat</div>
        <div className="flex items-center gap-3 text-sm">
          <span className="hidden text-muted sm:inline">{me.email}</span>
          <button onClick={logout} className="rounded-lg px-2 py-1 font-medium hover:bg-panel">
            Sign out
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <aside className="flex max-h-[45vh] min-h-0 flex-col gap-5 border-b border-line bg-panel p-4 md:max-h-none md:w-[340px] md:border-b-0 md:border-r">
          <DocumentsPanel
            docs={docs}
            scope={scope}
            setScope={setScope}
            onChanged={() => {
              loadDocs();
              // A delete may have redacted answers in the open chat.
              if (convId) openConversation(convId).catch(() => {});
            }}
            onAsk={ask}
          />
          <section aria-labelledby="chats-h" className="hidden min-h-0 flex-col md:flex">
            <div className="flex items-center justify-between">
              <h2 id="chats-h" className="text-sm font-semibold uppercase tracking-wide text-muted">
                Chats
              </h2>
              <button onClick={newChat} className="rounded-lg px-2 py-1 text-sm font-medium text-brand hover:bg-white">
                + New chat
              </button>
            </div>
            <ul className="mt-2 max-h-48 space-y-0.5 overflow-y-auto">
              {convs.map((c) => (
                <li key={c.id}>
                  <button
                    onClick={() => openConversation(c.id)}
                    className={`w-full truncate rounded-lg px-2 py-1.5 text-left text-sm ${c.id === convId ? "bg-white font-medium" : "hover:bg-white"}`}
                  >
                    {c.title}
                  </button>
                </li>
              ))}
              {!convs.length && <li className="px-2 text-sm text-muted">No chats yet.</li>}
            </ul>
            <button onClick={() => setConfirmAccount(true)} className="mt-4 self-start text-xs text-muted underline">
              Delete my account and all data
            </button>
          </section>
        </aside>

        <main className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6">
            <div className="mx-auto max-w-3xl space-y-5">
              {!llmConfigured && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-bad">
                  No answer model is configured. Add ANTHROPIC_API_KEY, OPENAI_API_KEY or GEMINI_API_KEY to the server&apos;s .env and restart.
                </div>
              )}
              {messages.length === 0 && (
                <div className="rounded-xl border border-line p-6">
                  <h1 className="text-xl font-semibold">Ask a question about your documents</h1>
                  <p className="mt-2 text-muted">
                    Answers come only from your documents, with numbered sources you can check. If the answer isn&apos;t there, you&apos;ll be
                    told so instead of getting a guess.
                  </p>
                  {readyDocs.length === 0 && <p className="mt-3 text-sm text-muted">Start by uploading a document on the left.</p>}
                </div>
              )}
              {messages.map((m) =>
                m.role === "user" ? (
                  <div key={m.id} className="flex justify-end">
                    <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl bg-ink px-4 py-2.5 text-white">{m.content}</div>
                  </div>
                ) : (
                  <Answer key={m.id} msg={m} current={current} />
                ),
              )}
              {asking && (
                <div className="flex items-center gap-2 text-sm text-muted" role="status">
                  <span className="h-2 w-2 animate-pulse rounded-full bg-brand" /> Searching your documents…
                </div>
              )}
              {error && (
                <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-bad">
                  {error}
                </p>
              )}
              <div ref={bottom} />
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              ask(question);
            }}
            className="border-t border-line bg-white px-4 py-3"
          >
            <div className="mx-auto max-w-3xl">
              <div className="mb-2 flex items-center gap-2 text-xs text-muted">
                <span>{scopeLabel}</span>
                {scope.length > 0 && (
                  <button type="button" onClick={() => setScope([])} className="font-medium text-brand">
                    Search all
                  </button>
                )}
              </div>
              <div className="flex gap-2">
                <textarea
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      ask(question);
                    }
                  }}
                  rows={1}
                  placeholder={readyDocs.length ? "Ask about your documents…" : "Upload a document to start"}
                  aria-label="Your question"
                  className="max-h-40 min-h-11 flex-1 resize-y rounded-lg border border-line px-3 py-2.5 text-base"
                />
                <button
                  type="submit"
                  disabled={asking || !question.trim()}
                  className="rounded-lg bg-brand px-4 font-medium text-white disabled:opacity-50"
                >
                  Ask
                </button>
              </div>
            </div>
          </form>
        </main>
      </div>

      {confirmAccount && (
        <Modal title="Delete your account?" onClose={() => setConfirmAccount(false)}>
          <p>This permanently deletes your account, every document and file, all versions, search data and chats. This can&apos;t be undone.</p>
          <div className="mt-5 flex justify-end gap-2">
            <button data-autofocus onClick={() => setConfirmAccount(false)} className="rounded-lg px-3 py-2 font-medium text-ink">
              Cancel
            </button>
            <button onClick={deleteAccount} className="rounded-lg bg-bad px-3 py-2 font-medium text-white">
              Delete everything
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
