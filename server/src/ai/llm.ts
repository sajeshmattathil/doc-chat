import type { Config } from "../config.js";

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface LLM {
  readonly name: string;
  /** Returns the model's raw text reply. */
  complete(system: string, messages: ChatMessage[], opts?: { maxTokens?: number }): Promise<string>;
}

export class AnthropicLLM implements LLM {
  readonly name: string;
  constructor(private apiKey: string, private model: string) {
    this.name = `anthropic:${model}`;
  }
  async complete(system: string, messages: ChatMessage[], opts: { maxTokens?: number } = {}) {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      signal: AbortSignal.timeout(90_000),
      headers: {
        "content-type": "application/json",
        "x-api-key": this.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: this.model,
        max_tokens: opts.maxTokens ?? 1200,
        temperature: 0,
        system,
        messages,
      }),
    });
    if (!res.ok) throw new Error(`Anthropic request failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
    const json = (await res.json()) as { content: { type: string; text?: string }[] };
    return json.content.filter((c) => c.type === "text").map((c) => c.text ?? "").join("");
  }
}

export class OpenAILLM implements LLM {
  readonly name: string;
  constructor(
    private apiKey: string,
    private model: string,
    private baseUrl = "https://api.openai.com/v1/",
    label = "openai",
  ) {
    this.name = `${label}:${model}`;
  }
  async complete(system: string, messages: ChatMessage[], opts: { maxTokens?: number } = {}) {
    const res = await fetch(new URL("chat/completions", this.baseUrl), {
      method: "POST",
      signal: AbortSignal.timeout(90_000),
      headers: { "content-type": "application/json", authorization: `Bearer ${this.apiKey}` },
      body: JSON.stringify({
        model: this.model,
        temperature: 0,
        max_tokens: opts.maxTokens ?? 1200,
        messages: [{ role: "system", content: system }, ...messages],
      }),
    });
    if (!res.ok) throw new Error(`${this.name} request failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
    const json = (await res.json()) as { choices: { message: { content: string } }[] };
    return json.choices[0]?.message?.content ?? "";
  }
}

/**
 * Test double. For answer prompts it cites the first source and quotes its first line;
 * if no source shares a word with the question it returns "not_found".
 */
export class MockLLM implements LLM {
  readonly name = "mock";
  async complete(system: string, messages: ChatMessage[]) {
    const last = messages[messages.length - 1]?.content ?? "";
    if (system.includes("summarise")) {
      return JSON.stringify({ summary: "Mock summary of the document.", questions: ["What is this document about?"] });
    }
    const q = (last.match(/<question>([\s\S]*?)<\/question>/)?.[1] ?? "").toLowerCase();
    const words = new Set(q.match(/[a-z0-9]{4,}/g) ?? []);
    const sources = [...last.matchAll(/<source id="(S\d+)"[^>]*>([\s\S]*?)<\/source>/g)];
    const hit = sources.find(([, , body]) => [...words].some((w) => body.toLowerCase().includes(w)));
    if (!hit) return JSON.stringify({ status: "not_found", answer: "", citations: [] });
    const score = (l: string) => [...words].filter((w) => l.toLowerCase().includes(w)).length;
    const line = hit[2]
      .trim()
      .split("\n")
      .reduce((best, l) => (score(l) > score(best) ? l : best), "");
    return JSON.stringify({ status: "answered", answer: `${line.trim()} [${hit[1]}]`, citations: [hit[1]] });
  }
}

export function createLLM(cfg: Config): LLM | null {
  if (cfg.llmProvider === "mock") return new MockLLM();
  if (cfg.llmProvider === "gemini") {
    // Gemini's OpenAI-compatible endpoint; free keys from aistudio.google.com.
    return cfg.geminiKey
      ? new OpenAILLM(cfg.geminiKey, cfg.geminiModel, "https://generativelanguage.googleapis.com/v1beta/openai/", "gemini")
      : null;
  }
  if (cfg.llmProvider === "openai") return cfg.openaiKey ? new OpenAILLM(cfg.openaiKey, cfg.openaiModel) : null;
  return cfg.anthropicKey ? new AnthropicLLM(cfg.anthropicKey, cfg.anthropicModel) : null;
}
