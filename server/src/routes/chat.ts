import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import type { DB } from "../db.js";
import { now, tx } from "../db.js";
import type { Embedder } from "../ai/embeddings.js";
import type { ChatMessage, LLM } from "../ai/llm.js";
import { answerQuestion, type Answer } from "../answer.js";
import { retrieve } from "../retrieval.js";

const Ask = z.object({
  question: z.string().trim().min(1, "Ask a question.").max(2000),
  conversationId: z.string().optional(),
  documentIds: z.array(z.string()).max(50).optional(),
});

export function chatRouter(db: DB, embedder: Embedder, llm: LLM | null) {
  const r = Router();

  r.get("/conversations", (req, res) => {
    const rows = db
      .prepare("SELECT id, title, updated_at AS updatedAt FROM conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT 100")
      .all(req.userId!);
    res.json({ conversations: rows });
  });

  r.get("/conversations/:id", (req, res) => {
    const conv = db.prepare("SELECT id, title FROM conversations WHERE id = ? AND user_id = ?").get(req.params.id, req.userId!);
    if (!conv) return res.status(404).json({ error: "Conversation not found." });
    const messages = (
      db
        .prepare("SELECT id, role, content, status, sources, created_at AS createdAt FROM messages WHERE conversation_id = ? AND user_id = ? ORDER BY created_at, rowid")
        .all(req.params.id, req.userId!) as { sources: string | null }[]
    ).map((m) => ({ ...m, sources: m.sources ? JSON.parse(m.sources) : [] }));
    res.json({ conversation: conv, messages });
  });

  r.delete("/conversations/:id", (req, res) => {
    const out = db.prepare("DELETE FROM conversations WHERE id = ? AND user_id = ?").run(req.params.id, req.userId!);
    if (!out.changes) return res.status(404).json({ error: "Conversation not found." });
    res.json({ ok: true });
  });

  r.post("/ask", async (req, res) => {
    const userId = req.userId!;
    const parsed = Ask.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid input" });
    const { question, documentIds } = parsed.data;

    let conversationId = parsed.data.conversationId ?? null;
    if (conversationId) {
      const ok = db.prepare("SELECT 1 FROM conversations WHERE id = ? AND user_id = ?").get(conversationId, userId);
      if (!ok) return res.status(404).json({ error: "Conversation not found." });
    }

    // Only the user's own document ids are honoured.
    let scope: string[] | undefined;
    if (documentIds?.length) {
      const own = db
        .prepare(`SELECT id FROM documents WHERE user_id = ? AND id IN (${documentIds.map(() => "?").join(",")})`)
        .all(userId, ...documentIds) as { id: string }[];
      scope = own.map((o) => o.id);
      if (!scope.length) return res.status(404).json({ error: "Selected documents not found." });
    }

    const history: ChatMessage[] = conversationId
      ? (
          db
            .prepare("SELECT role, content, status FROM messages WHERE conversation_id = ? AND user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 4")
            .all(conversationId, userId) as { role: "user" | "assistant"; content: string; status: string | null }[]
        )
          .reverse()
          .filter((m) => m.status !== "redacted")
          .map((m) => ({ role: m.role, content: m.content }))
      : [];

    const ready = (
      db
        .prepare("SELECT COUNT(*) AS n FROM documents WHERE user_id = ? AND current_version_id IS NOT NULL")
        .get(userId) as { n: number }
    ).n;

    let result: Answer;
    if (!ready) {
      result = { status: "no_documents", answer: "", sources: [] };
    } else if (!llm) {
      result = { status: "unavailable", answer: "", sources: [] };
    } else {
      // A follow-up like "and for managers?" needs the previous question to retrieve well.
      const lastUserQ = [...history].reverse().find((m) => m.role === "user")?.content;
      const searchText = lastUserQ && question.length < 80 ? `${lastUserQ}\n${question}` : question;
      try {
        const chunks = await retrieve(db, embedder, userId, searchText, { documentIds: scope, k: 8 });
        result = await answerQuestion(llm, question, chunks, history, embedder.name);
      } catch (err) {
        console.error("answer failed:", err instanceof Error ? err.message : err);
        return res.status(502).json({ error: "The answer service failed. Please try again." });
      }
    }

    const saved = tx(db, () => {
      if (!conversationId) {
        conversationId = randomUUID();
        db.prepare("INSERT INTO conversations (id, user_id, title, created_at, updated_at) VALUES (?,?,?,?,?)").run(
          conversationId,
          userId,
          question.slice(0, 80),
          now(),
          now(),
        );
      }
      const qId = randomUUID();
      const t = now();
      db.prepare("INSERT INTO messages (id, conversation_id, user_id, role, content, status, sources, created_at) VALUES (?,?,?,?,?,?,?,?)").run(
        qId,
        conversationId,
        userId,
        "user",
        question,
        null,
        null,
        t,
      );
      const aId = randomUUID();
      db.prepare("INSERT INTO messages (id, conversation_id, user_id, role, content, status, sources, created_at) VALUES (?,?,?,?,?,?,?,?)").run(
        aId,
        conversationId,
        userId,
        "assistant",
        result.answer,
        result.status,
        JSON.stringify(result.sources),
        now(),
      );
      const link = db.prepare("INSERT OR IGNORE INTO message_documents (message_id, document_id) VALUES (?, ?)");
      for (const s of result.sources) link.run(aId, s.documentId);
      db.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").run(now(), conversationId);
      return { id: aId };
    });

    res.json({
      conversationId,
      message: { id: saved.id, role: "assistant", content: result.answer, status: result.status, sources: result.sources },
    });
  });

  return r;
}
