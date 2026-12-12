import { rm } from "node:fs/promises";
import path from "node:path";
import cookieParser from "cookie-parser";
import express from "express";
import type { Config } from "./config.js";
import { openDb, tx } from "./db.js";
import { createEmbedder, type Embedder } from "./ai/embeddings.js";
import { createLLM, type LLM } from "./ai/llm.js";
import { authRouter, requireAuth } from "./auth.js";
import { documentsRouter } from "./routes/documents.js";
import { chatRouter } from "./routes/chat.js";
import { processVersion } from "./ingest/pipeline.js";

export interface AppOptions {
  embedder?: Embedder;
  llm?: LLM | null;
}

export function createApp(cfg: Config, opts: AppOptions = {}) {
  const db = openDb(cfg.dbPath);
  const embedder = opts.embedder ?? createEmbedder(cfg);
  const llm = opts.llm !== undefined ? opts.llm : createLLM(cfg);
  const jobs = new Set<Promise<void>>();
  const track = (p: Promise<void>) => {
    jobs.add(p);
    p.finally(() => jobs.delete(p));
  };

  // Versions left "processing" by a crash or restart are picked up again.
  const stuck = db.prepare("SELECT id FROM document_versions WHERE status = 'processing'").all() as { id: string }[];
  for (const s of stuck) track(processVersion({ db, embedder, llm }, s.id));

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", "loopback");
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());
  app.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    next();
  });

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, llm: llm?.name ?? null, embeddings: embedder.name });
  });

  app.use("/api/auth", authRouter(db, cfg));
  const auth = requireAuth(db, cfg);

  app.get("/api/me", auth, (req, res) => {
    const u = db.prepare("SELECT id, email, created_at AS createdAt FROM users WHERE id = ?").get(req.userId!);
    res.json({ user: u, llmConfigured: !!llm });
  });

  /** Delete the account and every document, file, chunk and conversation with it. */
  app.delete("/api/me", auth, async (req, res) => {
    const userId = req.userId!;
    tx(db, () => {
      db.prepare("DELETE FROM chunks_fts WHERE rowid IN (SELECT id FROM chunks WHERE user_id = ?)").run(userId);
      db.prepare("DELETE FROM message_documents WHERE message_id IN (SELECT id FROM messages WHERE user_id = ?)").run(userId);
      db.prepare("DELETE FROM users WHERE id = ?").run(userId); // cascades to everything else
    });
    await rm(path.join(cfg.uploadDir, userId), { recursive: true, force: true });
    res.clearCookie("dc_session", { path: "/" });
    res.json({ ok: true });
  });

  app.use("/api/documents", auth, documentsRouter(db, cfg, { db, embedder, llm }, track));
  app.use("/api/chat", auth, chatRouter(db, embedder, llm));

  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error("unhandled:", err instanceof Error ? err.message : err);
    res.status(500).json({ error: "Something went wrong." });
  });

  return { app, db, embedder, llm, idle: () => Promise.all([...jobs]) };
}
