# Second Brain

> **Use it from your AI agent.** The [Chat with PDF: Ask Questions About Your Documents & Files](https://agensi.io/skills/chat-with-pdf-ask-questions-about-your-documents-files) skill on Agensi teaches Claude Code, Codex, Cursor and other agents to run it for you. Also on [Payhip](https://payhip.com/b/cGL81), [Gumroad](https://iustinprodan.gumroad.com/l/uyoumi) and [AgentAlley](https://agentalley.io/item/?slug=secondbrain-search-your-files-with-checked-citations).

> **Try it free first.** [SecondBrain Lite](https://agensi.io/skills/free-ask-your-documents-answers-with-exact-quotes) is a free, instructions-only version: paste your input and your agent does the core job, nothing to install. Also on [Payhip](https://payhip.com/b/HnU5j), [Gumroad](https://iustinprodan.gumroad.com/l/secondbrain-lite) and [AgentAlley](https://agentalley.io/item/?slug=secondbrain-lite-free-ask-your-documents).

A private knowledge base you can question. Put your PDFs, lecture notes, saved articles and documentation in, then ask in plain language — and get an answer built only from your own material, where every claim carries a quote you can open and check.

Everything runs on your machine. The documents never leave it.

![Hybrid search on the sample handbook: the expenses rule found first by both keyword and meaning search](docs/search.png)

![An AI agent's answer checked with brain check: two wrong citations marked unverified](docs/check.png)

The screenshots use the documents in [samples/](samples/), written for this demo.

---

## What makes this more than "documents in a prompt"

Most RAG demos do three things: embed some text, find the nearest vectors, paste them into a prompt. That works in a demo and disappoints in use, for two reasons this project takes seriously.

### 1. Pure vector search fails on the queries people actually type

Embeddings capture meaning, which is exactly what you want for *"how do I stop the connection dropping"*, where none of the words in the answer appear in the question. They are noticeably bad at the opposite case: an error code, a person's name, `art. 1350`, a library version. A rare literal token barely moves a 384-dimension vector, so the right passage lands tenth.

Keyword search has the mirror-image strengths. So both run, on every query, and the two rankings are merged.

The merge is **Reciprocal Rank Fusion**. The obvious alternative — normalize the two scores and add them — quietly fails, because BM25 scores and cosine distances live on unrelated scales that shift with every query. RRF throws the scores away and keeps only the positions:

```
score(passage) = Σ over methods  1 / (60 + rank in that method)
```

A passage both methods rank highly wins. A passage only one method found still places well, which is the whole point: it rescues the exact matches vectors miss, and the paraphrases keywords miss, without either list being able to dominate.

The interface shows you this. Every result is tagged <kbd>keyword #2</kbd> or <kbd>vector #5</kbd>, so you can see *why* something was retrieved — and notice when one method is carrying the query alone.

### 2. "Grounded" is a claim, not a property

Putting your documents in the prompt does not stop a model blending a real passage with something it remembers from training. The result reads identically either way, which is the dangerous part.

So the answer is produced in a checkable form: the model must attach a **verbatim quote** to every claim, naming the passage it came from. Then the code goes and looks:

- Does that passage exist, and was it actually retrieved?
- Does the quote really appear in it?

A citation failing either check is discarded, and the sentence it supported is marked `unverified` in the answer. You are told how many were rejected and why.

The model's own confidence is corrected too. If it says "high" but a third of its citations were fabricated, the answer is downgraded to *partly answered* — because an answer where the checking failed is not a confident one, whatever the model asserted.

Finally, **"your documents don't cover this" is a correct answer**, and the prompt says so explicitly. A knowledge base that invents an answer about your own material is worse than useless.

---

## How it works

```
        ┌──────────── indexing (background queue) ─────────────┐
file →  extract text → reflow → chunk → embed → SQLite
        (PDF/DOCX/HTML)   ↑       ↑        ↑      ├── FTS5        (BM25, exact words)
                          │       │        │      └── sqlite-vec  (meaning)
                   rebuild paragraphs      │
                   and headings            └── local ONNX model, or OpenAI

        ┌──────────── asking ─────────────────────────────────┐
question → keyword search ┐
         → vector search  ┴→ RRF fusion → top passages → Claude → verify quotes → answer
```

### The parts that took the most care

**Chunking.** The single biggest quality lever, and the least glamorous. Passages are cut on structure rather than character count, because a chunk starting mid-sentence embeds as an average of two unrelated halves and retrieves badly. Consecutive chunks overlap by a sentence or two, so an answer straddling a seam survives — but overlap never crosses a section boundary, which would put one topic inside a chunk labelled with another. Each chunk carries its document title and nearest heading into the embedding: a paragraph reading *"it defaults to three retries"* means nothing alone, and a great deal under *"Retry policy"*.

**PDF reflow.** PDFs don't store paragraphs, they store lines, wrapped wherever the layout broke. Extracted text arrives with a newline in the middle of most sentences and no blank line between paragraphs — feed that to a chunker and a whole page is one block with every heading lost. A reflow pass decides, line by line, what continues a sentence and what starts something new, and re-emits headings as markdown so the chunker has one convention to read whatever the source format was.

**One index, two models is impossible.** Vectors from two different embedding models occupy different spaces and cannot be compared. Mixing them doesn't throw an error — it silently returns bad results, the worst failure mode there is. The model that built the index is recorded in the database, and a mismatch is refused with an explanation instead of being tolerated.

**Nothing is ever half-indexed.** If embedding fails partway, the chunks already written are rolled back, because a document present in keyword search but absent from semantic search is worse than one that isn't there at all. And if the process dies mid-run, the next start finds the unfinished document and rebuilds it from the stored text.

---

## Setup

### 1. Install

Requires **Node 22 or newer** (check with `node -v`).

```bash
npm install
```

`better-sqlite3` v13 and `sqlite-vec` ship precompiled binaries, so nothing is compiled on your machine and no build tools are needed — on Windows or anywhere else.

> **If you see a wall of C++ errors** mentioning `node-gyp`, `GetPrototype` or `MSBuild.exe`, you are on an older `better-sqlite3`. Versions before 13 use V8 APIs that were removed in recent Node releases and have no prebuilt binary for them, so npm tries to compile from source and fails. Fix it with:
> ```bash
> npm install better-sqlite3@^13.0.3
> ```
> Version 13 moved to N-API, which is what makes one prebuilt binary work across Node versions.

### 2. Configure

```bash
cp .env.example .env        # Windows cmd: copy .env.example .env
```

Add your Anthropic key for answering:

```
ANTHROPIC_API_KEY=sk-ant-...
```

Search works entirely without it — only the written answer needs it.

### 3. Choose where embeddings come from

Anthropic has no embeddings API, so this is the one piece that needs another provider. Two options:

**Local (the default, recommended).** Runs a small ONNX model on your own CPU. Free, offline after the first download, and your documents never leave the machine — which is the whole point for a personal archive.

```bash
npm run setup:local
```

That installs `@huggingface/transformers` and downloads `Xenova/multilingual-e5-small` (about 120 MB, once). The model is multilingual, so Romanian and English documents share one index and a Romanian question can match an English passage.

**OpenAI.** Faster on large libraries, costs about two cents per million tokens, and sends every chunk of every document to their servers.

```
EMBEDDING_PROVIDER=openai
OPENAI_API_KEY=sk-...
```

### 4. Check everything

```bash
npm run doctor
```

This actually loads the embedding model and runs it, rather than just reading `.env` — a wrong model produces quietly poor search instead of an error, so it is worth catching up front.

### 5. Run

```bash
npm start
```

Open [http://localhost:3007](http://localhost:3007).

---

## Using it

1. **Library → Add files.** Drop in PDFs, DOCX, TXT, Markdown or HTML. Indexing runs in the background with live progress; you can keep working. Re-adding a file you already have is recognised and skipped.
2. **Ask.** Type a question the way you'd say it. *Answer with citations* writes prose with checkable sources; *Search only* just lists the passages, which is faster and needs no API key.
3. **Click any citation** to open the passage it came from, with the quote highlighted, and expand to the surrounding text.
4. **Open "How these passages were found"** to see the two rankings and how they merged.

Collections are optional labels — put your Networking course in one and your work notes in another, then narrow a question to just one of them.

### Getting good answers

- **Ask a real question, not keywords.** Hybrid search handles both, but the answer step works from the question's meaning.
- **Notes with headings index better.** Structure is what the chunker cuts on, so a Markdown note with `##` headings retrieves far better than a wall of text.
- **Scanned PDFs are read with OCR.** Pages with no text layer are rendered and read by Tesseract on your computer; the document is marked "Read with OCR" with the page numbers, since OCR can misread a character. English by default: set `OCR_LANGS` in `.env` (e.g. `eng+ron`) for other languages, or `OCR=off` to skip it.
- **Trust the badge.** *Partly answered* and the `unverified` markers are the system telling you it couldn't back something up. That signal is the most useful thing here.

---

## From an AI agent (Claude Code, Codex, Cursor)

An agent can write the answer itself, so it needs no Anthropic key. What it can't do alone is keep
a searchable index of your files or prove its quotes. The `brain` command line covers both, with
the same code the app uses:

```bash
node bin/brain.js add notes/*.md report.pdf --collection work   # index, and wait until done
node bin/brain.js search "how much can I spend without approval" # hybrid search, passages as JSON
node bin/brain.js show 12 --around 1                              # a passage with its neighbours
node bin/brain.js check answer.json                               # the citation check
node bin/brain.js list                                            # what is indexed
```

`answer.json` is the agent's answer, `{"answer": "... [S1] ...", "citations": [{"marker": "S1",
"passageId": 12, "quote": "..."}]}`. `check` runs the app's verifier. It keeps a citation only if
its passage exists and the quote is in it, and it turns the claim of a failed citation into
`[unverified]`.

The samples in [samples/](samples/) are written for the demo: lecture notes, a team handbook and an
incident postmortem. Indexed with the local model, they gave 20 passages in under 3 seconds. Then:

- **Search by meaning.** "How much can I spend without asking anyone first?" found the expenses
  rule first, though the passage says "approval", not "asking".
- **Checking an answer.** Claude wrote an answer with five citations. Two were wrong on purpose:
  claims expire after 60 days where the handbook says 90, and a 1,000 EUR budget where it says 500.
  `check` kept the three right ones, marked the two wrong claims `[unverified]`, and lowered the
  confidence from high to partial.

The [Second Brain skill on Agensi](https://agensi.io/skills/chat-with-pdf-ask-questions-about-your-documents-files)
does not need this app. It brings its own Python script (standard library only), which searches by
words and reads PDF, Word, Excel, PowerPoint, EPUB, e-mail and text files. It also flags sentences
with no source, shows what was searched when the answer is not in the documents, warns when a saved
answer's source changes, and makes answer sheets, Anki cards and quizzes. This app adds search by
meaning and OCR.

That second test found a gap in the check. A quote's words only had to be 85% present, and numbers
are too short to count as words, so "60 days" passed for "90 days". Every number in a quote must
now be in the passage as written, in the app and in `brain` alike.

---

## Cost and privacy

| | |
|---|---|
| Local embeddings | free, offline, nothing transmitted |
| OpenAI embeddings | ~$0.02 per million tokens; your document text is sent to OpenAI |
| Answering | one Claude call per question; only the retrieved passages are sent, not your whole library |
| Search only | free, no network at all with local embeddings |
| OCR of scanned PDFs | free, runs on your computer; only the Tesseract language data is downloaded, once, into `models/` |

Everything is stored in `data/brain.db`. The server listens on `127.0.0.1`, so nothing on your network can reach it, and it answers only pages served from this computer (`localhost`), so another website open in your browser cannot read or change your library. If you put it behind a name of your own, list that name in `ALLOWED_HOSTS` in `.env`. `data/`, `models/` and `.env` are gitignored.

---

## Project structure

```
secondbrain/
├── server.js               # REST API and the SSE progress stream
├── bin/brain.js            # the command line, for AI agents and scripts
├── lib/
│   ├── db.js               # schema, migrations, FTS5 + sqlite-vec
│   ├── extract.js          # PDF / DOCX / HTML → text, page maps, reflow
│   ├── chunk.js            # structure-aware chunking with overlap
│   ├── embed.js            # local / OpenAI / offline providers
│   ├── search.js           # BM25 + vector KNN + RRF fusion
│   ├── answer.js           # prompt, and the citation verifier
│   ├── ingest.js           # pipeline, queue, recovery
│   └── text.js             # normalization, highlighting, quote checking
├── public/
│   ├── index.html, style.css
│   └── js/ main.js, answer.js, library.js, api.js, util.js
├── scripts/
│   ├── doctor.js           # environment check
│   ├── download-model.js   # pre-fetch the local model
│   └── reindex.js          # rebuild after changing model
├── samples/                # three English documents written for the demo
└── test/                   # 38 tests
```

No framework and no build step: plain ES modules, native `<dialog>`, inline SVG.

## Tests

```bash
npm test
```

The ones worth reading are in `test/search.test.js`, which demonstrates why hybrid retrieval is necessary, and `test/answer.test.js`, which feeds the verifier a reply containing an invented quote and a citation to a source that was never retrieved, and checks both are caught.

Tests use an offline `hash` embedding provider — deterministic, no model, no network — so the suite runs anywhere in under a second.

## Changing the embedding model

```bash
# edit EMBEDDING_MODEL in .env, then:
npm run reindex
```

Because the extracted text is kept alongside each document, this rebuilds locally without asking you to find the original files again.

## Limits, honestly

- **OCR is plain Tesseract.** Clean scans read well; handwriting, photos at an angle and low-resolution faxes do not. Each language is a separate download (about 10 MB, once).
- **Vector search is exact, not approximate.** `sqlite-vec` scans every vector, which is fast up to roughly 100k passages — comfortably more than a personal library. Beyond that you'd want an ANN index or Postgres with pgvector, and the schema maps across cleanly.
- **No reranking model.** RRF fusion does the merging. A cross-encoder reranker would improve the top few results at the cost of another model download.
- **One user, one machine.** No accounts, no sharing — by design.
- **The check proves quotes, not reasoning.** It confirms that every quoted sentence and number is in the passage it names. It does not judge whether the claim beside the quote says the same thing.

---

[Commit history](https://github.com/YUStulinu/SecondBrain/commits/main/) · [Contributors](https://github.com/YUStulinu/SecondBrain/graphs/contributors)
