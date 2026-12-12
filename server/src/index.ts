import { loadConfig } from "./config.js";
import { createApp } from "./app.js";

const cfg = loadConfig();
const { app, llm, embedder } = createApp(cfg);

app.listen(cfg.port, "127.0.0.1", () => {
  console.log(`API on http://localhost:${cfg.port}`);
  console.log(`Embeddings: ${embedder.name}`);
  if (llm) console.log(`Answers: ${llm.name}`);
  else console.warn("No answer model configured: set ANTHROPIC_API_KEY, OPENAI_API_KEY or GEMINI_API_KEY in .env (see .env.example).");
});
