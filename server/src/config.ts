import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export type LlmProvider = "anthropic" | "openai" | "gemini" | "mock";
export type EmbeddingsProvider = "local" | "openai" | "mock";

function pick<T extends string>(value: string | undefined, allowed: readonly T[], fallback: T): T {
  const v = (value ?? "").trim().toLowerCase();
  return (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
}

export interface Config {
  port: number;
  dataDir: string;
  uploadDir: string;
  dbPath: string;
  jwtSecret: string;
  maxUploadBytes: number;
  llmProvider: LlmProvider;
  anthropicKey: string;
  anthropicModel: string;
  openaiKey: string;
  openaiModel: string;
  geminiKey: string;
  geminiModel: string;
  embeddingsProvider: EmbeddingsProvider;
  openaiEmbeddingModel: string;
  secureCookies: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const dataDir = path.resolve(env.DATA_DIR || path.join(process.cwd(), "data"));
  mkdirSync(dataDir, { recursive: true });
  const uploadDir = path.join(dataDir, "uploads");
  mkdirSync(uploadDir, { recursive: true });

  let jwtSecret = (env.JWT_SECRET ?? "").trim();
  if (!jwtSecret) {
    const secretFile = path.join(dataDir, ".jwt-secret");
    if (existsSync(secretFile)) {
      jwtSecret = readFileSync(secretFile, "utf8").trim();
    } else {
      jwtSecret = randomBytes(48).toString("hex");
      writeFileSync(secretFile, jwtSecret, { mode: 0o600 });
    }
  }

  return {
    port: Number(env.PORT) || 4000,
    dataDir,
    uploadDir,
    dbPath: path.join(dataDir, "app.db"),
    jwtSecret,
    maxUploadBytes: (Number(env.MAX_UPLOAD_MB) || 25) * 1024 * 1024,
    llmProvider: pick(env.LLM_PROVIDER, ["anthropic", "openai", "gemini", "mock"] as const, "anthropic"),
    anthropicKey: env.ANTHROPIC_API_KEY ?? "",
    anthropicModel: env.ANTHROPIC_MODEL || "claude-sonnet-5-5",
    openaiKey: env.OPENAI_API_KEY ?? "",
    openaiModel: env.OPENAI_MODEL || "gpt-4.1-mini",
    geminiKey: env.GEMINI_API_KEY ?? "",
    geminiModel: env.GEMINI_MODEL || "gemini-3.8-flash",
    embeddingsProvider: pick(env.EMBEDDINGS_PROVIDER, ["local", "openai", "mock"] as const, "local"),
    openaiEmbeddingModel: env.OPENAI_EMBEDDING_MODEL || "text-embedding-3-small",
    secureCookies: env.NODE_ENV === "production",
  };
}
