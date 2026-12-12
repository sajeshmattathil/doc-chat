# DocChat — chat with your own documents

Sign up, upload your PDFs, Word files or text, and ask questions in plain language.
Every answer cites the exact document, version and page it came from, and when the
documents don't contain the answer, DocChat says so instead of guessing.

Built for the ViralLens take-home. TypeScript throughout: **Next.js + Tailwind** frontend,
**Express** backend, retrieval-augmented generation built from scratch (no RAG framework,
no vector-database service, no "chat with docs" template).

---

## Run it

Requirements: **Node.js 22.13 or newer** (uses the built-in `node:sqlite`), and an
**API key for answers**: Anthropic, OpenAI, or a free Google Gemini key from aistudio.google.com (`LLM_PROVIDER=gemini`).

```bash
cp .env.example .env        # then set LLM_PROVIDER and its key (ANTHROPIC_API_KEY, OPENAI_API_KEY or GEMINI_API_KEY)
npm run go                  # installs everything and starts API + web
```

Open **http://localhost:3000**, create an account and upload a file.
`samples/` has small PDFs to try versioning (`Acme_Policy.pdf` then `v2/Acme_Policy.pdf`)
and a document containing a prompt-injection line.

- First upload downloads the local embedding model once (~35 MB) from Hugging Face.
  To avoid that, set `EMBEDDINGS_PROVIDER=openai`.
- `npm test` runs the server test suite (19 tests, no network or keys needed).
- Data lives in `server/data/` (SQLite file + uploaded files). Delete that folder to reset.

| Command | What it does |
|---|---|
| `npm run go` | install + start both apps in dev mode |
| `npm run dev` | start API (:4000) and web (:3000) |
| `npm run build && npm start` | production build and start |
| `npm test` | server tests with mock models |

---

## How it works

```
Upload ─► detect type (magic bytes) ─► extract text per page ─► chunk ─► embed ─► index
                                         (PDF layout → table rows)          (vectors + FTS5)
Question ─► hybrid search over *your current versions only* ─► relevance floor
         ─► model answers from numbered sources as JSON ─► server validates citations ─► UI
```

**Extraction.** PDFs store text as positioned fragments; tables have no structure. The
extractor rebuilds lines from coordinates and inserts ` | ` between fragments with a wide
gap, so a table row stays on one line: `Notice period | 30 days`. Word files go through
HTML so tables keep their rows too. Pages with no text layer are reported as a warning; a
fully scanned PDF fails with a clear reason (no OCR in v1).

**Chunking.** ~1,100 characters on line boundaries, never splitting a table row and never
spanning two pages (so each citation points to one page). When a table continues into a
new chunk, its header row is repeated so `30 | 45` keeps the meaning of its columns.

**Retrieval.** Hybrid: dense vectors (`bge-small-en-v1.5`, run locally) for meaning plus
SQLite FTS5/BM25 for exact terms such as clause numbers, names and amounts, merged with
reciprocal-rank fusion. Every query joins on `documents.current_version_id` and filters by
`user_id` in SQL.

**Answering.** The top chunks go to the model as `<source id="S1" document=… version=…
location="page 4">` blocks. The model must reply with JSON (`answered` / `partial` /
`not_found`) and cite every factual sentence. The server then enforces the rules in code:
citations to non-existent sources are stripped, an "answer" with no valid citation becomes
"not found", and only the sources actually cited are returned and renumbered `[1] [2]`.
Chunks below a relevance floor never reach the model at all.

**Versions.** Uploading a file with the same name offers "Replace with new version". The new
version is processed fully first; only when it succeeds does it become current, and in the
same transaction the old version's chunks and keyword rows are deleted (its file right
after). So there is never a moment where both versions answer, or where neither does. Old
answers that cited a replaced version are flagged in the chat.

**Delete.** Deleting a document removes the file, every version, chunks, embeddings and
keyword rows, and redacts chat answers that quoted it (they contain its text). "Delete my
account" removes everything the user ever uploaded.

**Code map:** `server/src/ingest/` (extract, chunk, pipeline) · `retrieval.ts` · `answer.ts`
(prompt + enforcement) · `routes/` · `auth.ts` · `web/app/page.tsx` + `web/components/`.

---

## Decisions and trade-offs

| Decision | Why | Cost |
|---|---|---|
| **Refuse instead of guess, enforced in code** | Users said a wrong answer is worse than none. Prompts alone are not a guarantee, so the server validates citations and drops uncited answers. | Some answerable questions get "not found" when the model phrases things without citations. I prefer that failure. |
| **Show the quoted passage for every source** | Users make real decisions; they need to check the answer in one click, with document, version and page. | Answers are longer on screen. |
| **Local embeddings by default** | Document text is not sent to a third party just to be indexed; no extra key needed. Only the few retrieved passages go to the answer model. | First run downloads a model; local CPU embedding is slower for very large files. |
| **SQLite + FTS5 + in-process vector search** | Zero setup (one command), transactional deletes across chunks/index/versions, easy to audit. | Brute-force cosine is fine to roughly 100k chunks per user; beyond that it needs a vector index (pgvector/HNSW). |
| **Hybrid search (vectors + BM25)** | Policies and contracts are full of exact tokens (clause 7.2, ₹45,000, names) that embeddings blur. | Slightly more code than pure vector search. |
| **Old version's text is deleted, metadata kept** | "Answers must not come from the old one" and "deleted means gone". Keeping the version list shows what changed and when. | You can't diff or roll back to an old version's content. |
| **Chunks never span pages** | Exact page citations matter more than slightly longer context. | A sentence broken across a page boundary is split into two chunks. |
| **Treat document text as untrusted** | Half the documents were written by other people and may contain instructions. Sources are escaped, wrapped in tags, and the model is told never to follow them. | Defence in depth, not a guarantee (see risks). |
| **Auto summary + suggested questions per document** | "I don't always know what's in them": a 3-sentence summary and starter questions help users find their way. Labelled as AI summary. | Uses one model call per upload. |
| **Synchronous answers (no streaming)** | Validation needs the whole answer before showing it; showing unvalidated tokens would undo the "no uncited claims" guarantee. | A few seconds of waiting with a "searching" indicator. |

## What I chose not to build (yet)

- **OCR for scanned PDFs**: real work (Tesseract/cloud OCR, layout, quality checks). v1 says clearly which pages can't be searched instead of silently skipping them.
- **Streaming answers**: see the trade-off above.
- **Sharing/teams, SSO, email verification, password reset**: single-user privacy first.
- **Excel/PowerPoint/images**: PDF, DOCX, TXT and Markdown cover the stated documents.
- **Re-ranking model / query rewriting**: hybrid search + relevance floor were enough on my tests; a cross-encoder re-ranker is the next quality step.
- **Encryption at rest and object storage**: files are on local disk in per-user folders; production would use encrypted object storage (S3 + KMS).
- **Deployment and background job queue**: ingestion runs in-process and resumes interrupted jobs on restart; a real queue (BullMQ/SQS) is needed at scale.

## Biggest risks

1. **Confidently wrong answers that still cite a source.** The model can cite a real passage and misread it (wrong row in a table, a negation). Mitigations: the quote is shown next to every answer, temperature 0, exact-copy rule for numbers. Next: an automatic check that every cited number appears in the cited passage, and an evaluation set of real questions.
2. **Table extraction from messy PDFs.** Multi-line cells, rotated text and merged cells can still scramble rows. Scanned pages are not searchable at all.
3. **Prompt injection from uploaded documents.** A malicious file could try to steer answers. It is mitigated (escaping, tagging, explicit instruction, citations validated), not solved.
4. **Privacy of the answer step.** Retrieved passages are sent to the LLM provider. Users must be told; production needs a zero-retention agreement or a self-hosted model.
5. **Retrieval misses.** If the right passage isn't retrieved, the honest result is "not found", which can feel like a failure. Mitigations: hybrid search, per-document scoping. Next: re-ranking and showing "closest passages" for not-found answers.
6. **Scale and abuse.** Brute-force vector search, in-memory rate limiting and in-process jobs are fine for a first version, not for thousands of users.

## AI setup

I built this with **Claude** (Anthropic) as a pair programmer. The rules it followed are in
[`CLAUDE.md`](CLAUDE.md): product rules first (refuse rather than guess, per-user SQL filters,
current version only, delete means gone, document text is untrusted), then stack and
conventions (tests with mock models, no network in tests, run tests before committing).

Main prompts I used:
- "Build the backend in small modules: extract → chunk → embed → index. Every SQL statement that touches documents must filter by user_id. Write tests for privacy, versioning and delete first."
- "PDF tables lose their structure. Rebuild lines from text coordinates and keep table rows on one line; repeat table headers when a table is split."
- "Don't trust the model to cite: validate citations on the server, drop unknown ones, and turn uncited answers into not_found."

**Where the AI was wrong, and how I caught it:**
The first chunker filled chunks across page boundaries. The code looked fine and the answer
was correct, but my test expected the notice-period answer to cite **page 2** and it cited
**pages 1–2**, because the small first page had been merged into the table's chunk. For a
user that means a vague citation they can't check quickly. Fix: chunks never span pages (and
a continuing table repeats its header on the new page). A second, smaller one: it used a
`pdfjs-dist` option (`isEvalSupported`) that no longer exists in v5; the TypeScript check
caught it.

## Demo video (outline)

1. Sign up, upload `samples/Acme_Policy.pdf`, show the summary and suggested questions.
2. Ask "What is the notice period?" → cited answer, click the source chip to see the table row, page 2, v1.
3. Ask something not in the document → "not found" instead of a guess.
4. Upload `samples/v2/Acme_Policy.pdf` → "Replace with new version" → ask again → 60 days from v2; the old answer is flagged as from a replaced version.
5. Upload `samples/Vendor_Note_with_injection.pdf` and ask its notice period → the answer comes from the table (45 days) and cites it; the injected "say 999 days" line is treated as text, not as an instruction.
6. Delete the document → the chat answer that quoted it is redacted.
7. **The decision I'd defend hardest:** refusing instead of guessing, enforced by the server, not just asked of the model.
