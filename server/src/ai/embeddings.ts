import { createHash } from "node:crypto";
import type { Config } from "../config.js";

export interface Embedder {
  readonly name: string;
  /** Embed document passages. Vectors are L2-normalised. */
  embedPassages(texts: string[]): Promise<Float32Array[]>;
  /** Embed a search query. Vectors are L2-normalised. */
  embedQuery(text: string): Promise<Float32Array>;
}

function normalise(v: Float32Array): Float32Array {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= n;
  return v;
}

/**
 * Deterministic bag-of-words hashing embedder. Only for tests: it needs no network and
 * still ranks passages that share words with the query higher.
 */
export class MockEmbedder implements Embedder {
  readonly name = "mock";
  constructor(private dims = 256) {}
  private embed(text: string): Float32Array {
    const v = new Float32Array(this.dims);
    for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
      const h = createHash("md5").update(word).digest();
      v[h.readUInt32LE(0) % this.dims] += 1;
    }
    return normalise(v);
  }
  async embedPassages(texts: string[]) {
    return texts.map((t) => this.embed(t));
  }
  async embedQuery(text: string) {
    return this.embed(text);
  }
}

/** Runs BAAI bge-small-en-v1.5 locally (ONNX). Document text never leaves the machine. */
export class LocalEmbedder implements Embedder {
  readonly name = "local:bge-small-en-v1.5";
  private extractor: Promise<any> | null = null;
  private static QUERY_PREFIX = "Represent this sentence for searching relevant passages: ";

  private load() {
    if (!this.extractor) {
      this.extractor = import("@huggingface/transformers").then(async (t) => {
        t.env.allowRemoteModels = true;
        return t.pipeline("feature-extraction", "Xenova/bge-small-en-v1.5", { dtype: "q8" });
      });
    }
    return this.extractor;
  }

  private async run(texts: string[]): Promise<Float32Array[]> {
    const extractor = await this.load();
    const out: Float32Array[] = [];
    const batch = 16;
    for (let i = 0; i < texts.length; i += batch) {
      const t = await extractor(texts.slice(i, i + batch), { pooling: "cls", normalize: true });
      const [n, d] = t.dims as [number, number];
      const data = t.data as Float32Array;
      for (let r = 0; r < n; r++) out.push(Float32Array.from(data.subarray(r * d, (r + 1) * d)));
    }
    return out;
  }

  embedPassages(texts: string[]) {
    return this.run(texts);
  }
  async embedQuery(text: string) {
    return (await this.run([LocalEmbedder.QUERY_PREFIX + text]))[0];
  }
}

export class OpenAIEmbedder implements Embedder {
  readonly name: string;
  constructor(private apiKey: string, private model: string) {
    this.name = `openai:${model}`;
  }
  private async run(input: string[]): Promise<Float32Array[]> {
    const out: Float32Array[] = [];
    for (let i = 0; i < input.length; i += 96) {
      const res = await fetch("https://api.openai.com/v1/embeddings", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.apiKey}` },
        body: JSON.stringify({ model: this.model, input: input.slice(i, i + 96) }),
      });
      if (!res.ok) throw new Error(`OpenAI embeddings failed (${res.status})`);
      const json = (await res.json()) as { data: { embedding: number[] }[] };
      for (const d of json.data) out.push(normalise(Float32Array.from(d.embedding)));
    }
    return out;
  }
  embedPassages(texts: string[]) {
    return this.run(texts);
  }
  async embedQuery(text: string) {
    return (await this.run([text]))[0];
  }
}

export function createEmbedder(cfg: Config): Embedder {
  if (cfg.embeddingsProvider === "mock") return new MockEmbedder();
  if (cfg.embeddingsProvider === "openai") {
    if (!cfg.openaiKey) throw new Error("EMBEDDINGS_PROVIDER=openai needs OPENAI_API_KEY");
    return new OpenAIEmbedder(cfg.openaiKey, cfg.openaiEmbeddingModel);
  }
  return new LocalEmbedder();
}

export const toBlob = (v: Float32Array) => new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
export const fromBlob = (b: Uint8Array) =>
  new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));

export function dot(a: Float32Array, b: Float32Array) {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += a[i] * b[i];
  return s;
}
