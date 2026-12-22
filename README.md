# CiteNote AI

**🚀 Live app: https://citenote-ai.onrender.com**

A real, full-stack, source-grounded notebook research web app — inspired by
Gemini Notebook (formerly NotebookLM), built from scratch. **Not affiliated
with Google.**

Add sources to a notebook, ask questions, and get answers **only from your
sources**, with inline citations `[1]` that open the exact passage used.
There is **no demo/sample data**: a fresh install starts completely empty.

## Features (implemented — see docs/FEATURES.md for the full parity matrix)

- **Dashboard**: notebooks with icon/colour/collection, search, sort
  (recent/title), mine/shared-with-me filters.
- **Accounts & sharing**: register/sign in/out (scrypt, hashed session
  tokens), share notebooks viewer/editor by email (existing accounts),
  public read-only link with revoke, permissions enforced on every API route,
  export notebook as .zip (JSON + sources + notes + chat).
- **Notebook settings**: title/icon/colour/collection, custom instructions,
  output language, answer style, usage counts, delete chat history.
- **Sources**: upload PDF/DOCX/PPTX/XLSX/CSV/TXT/MD/ePub (20 MB), images and
  audio via Gemini OCR/transcription (needs key, honest error without),
  paste text, web URLs (SSRF-protected), YouTube URLs (public captions),
  public Google Docs/Slides/Sheets links, notes-as-sources. Tick/untick
  sources, source guide (summary/key topics/suggested questions), view text.
- **Discover**: Fast Research (web search → review → import selected) and
  bounded Deep Research (Gemini plans queries → imports ≤8 pages → cited
  report; needs key). Unavailable search is reported, never faked.
- **Chat**: BM25 retrieval over selected sources; Gemini answers grounded
  only in retrieved passages with tappable citations `[1]`; notebook summary
  + suggested questions; copy / save response to note; history saved.
  Without a key: clearly-labelled **source search** with real passages.
- **Studio**: Summary, Study Guide, FAQ, Briefing, Custom Report, Audio
  Overview (language/length/focus, browser-voice playback, download),
  Video Overview as labelled **presentation mode** (narrated slides, not MP4),
  visual Mind Map (tap node to ask), interactive Flashcards and Quiz,
  Infographic (PNG/SVG download), Slide Deck (present/print-PDF/HTML),
  Data Table (CSV download), Timeline. Gemini-written with a key, clearly
  labelled extractive without. Notes: manual + studio, edit/delete,
  convert to source, Download .md (iPhone + laptop).
- **Settings**: per-user Gemini key encrypted at rest (AES-256-GCM via
  `APP_SECRET`), never returned to the browser, test/remove; optional
  server `GEMINI_API_KEY` fallback; model via `GEMINI_MODEL`.
- Responsive three-panel UI with mobile tabs. No build step.

### Honest limits (no fake buttons)

Private Google Drive/Docs (needs OAuth), Play Books, true MP4 video and AI
image generation, Gemini-app sync, PPTX export, OCR of scanned PDFs without
a Gemini key. Full matrix: `docs/FEATURES.md`.

## Get a free Gemini API key

1. Go to **https://aistudio.google.com/apikey** and sign in with your Google account.
2. Click **Create API key** and copy it.
3. Paste it **only** into this app's **Settings** (or Render's environment
   variables) — never into chat, code, or GitHub.

Free-tier quotas apply per Google's terms. Without a key, source search and
extractive studio notes still work.

## Run locally

Requires Node.js ≥ 22.5 (local SQLite uses built-in `node:sqlite`;
developed on Node 24). Locally the app uses a SQLite file; in production
it uses Postgres (Neon) via `DATABASE_URL` — same code, same features.

```bash
cd citenote-ai
npm install
cp .env.example .env   # optional locally; set APP_SECRET for anything real
npm start              # http://localhost:3000
npm test               # automated tests (temp DB, no demo data left behind)
```

Local first run is easy: if `APP_SECRET` is unset outside production, a random
local secret is generated into `data/.local-secret` (gitignored) so key-saving
works. **In production (`NODE_ENV=production`) a missing `APP_SECRET` fails
closed** — key saving is refused with a clear message rather than storing
keys weakly.

## Deploy: Render (free) + Neon Postgres (free, durable)

Production runs on Render's free web service with all data in **Neon
Postgres** — Render's free filesystem is ephemeral and its free Postgres
expires, so neither is used for data. Neon's free tier is durable.

1. **Neon**: create a free project at https://neon.tech and copy the
   Postgres connection string (the pooled `-pooler` host is fine; keep
   `?sslmode=require` on the end).
2. **GitHub**: push this folder to a repo.
3. **Render**: New → Web Service → connect the repo. `render.yaml` is
   included (service `citenote-ai`, free plan, health check `/api/health`).
4. **Render → Environment**: set the two `sync: false` values when prompted
   (or in the dashboard):
   - `DATABASE_URL` — the Neon connection string from step 1.
   - `APP_SECRET` — a long random string (see Configuration below).
   Optionally set `GEMINI_API_KEY` for a server-wide fallback, or leave it
   unset so each user brings their own key in Settings.
   Do **not** set `DATABASE_PATH` in production.
5. Deploy, open the URL, check `/api/health` reports `"db":"postgres"`,
   register, add sources, paste your Gemini key in Settings, tap
   **Test connection**.

Schema is created automatically on first boot (tables + indexes, additive
columns included) before the server starts listening. Accounts, notebooks,
sources and encrypted keys persist in Neon across Render restarts,
redeploys and sleep/wake cycles. The free Render instance still sleeps
when idle, so the first request after a while can take ~a minute.

## Configuration

| Env var | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `APP_NAME` | `CiteNote AI` | Display name (rename here) |
| `APP_SECRET` | — (required in production) | Encrypts users' Gemini keys (AES-256-GCM) |
| `GEMINI_API_KEY` | — | Optional server-wide fallback key |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Gemini model id |
| `DATABASE_URL` | — | Production: Neon Postgres connection string (`postgresql://…?sslmode=require`). When set, Postgres is used |
| `DATABASE_PATH` | `./data/citenote.db` | Local dev only: SQLite file path (used when `DATABASE_URL` is unset) |
| `NODE_ENV` | — | Set `production` when deployed |

Generate an `APP_SECRET`:
`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`

## Security notes

- Passwords: scrypt. Sessions: random tokens, only SHA-256 hashes stored,
  httpOnly + SameSite=Lax cookies (`Secure` in production).
- Gemini keys: AES-256-GCM encrypted, never logged, never returned to clients,
  sent to Google only via the `x-goog-api-key` header.
- URL import blocks private/reserved destinations (incl. DNS + redirects).
  Residual risk: DNS-rebinding TOCTOU between check and fetch is not fully
  eliminated — don't expose URL import to untrusted public users without a
  hardened fetcher.
- Uploads capped at 20 MB with extension + MIME validation.

## Project layout

```
server.js          entry point (.env loading, schema init before listening)
src/app.js         Express API: auth, notebooks, sources, chat, studio, settings
src/db.js          DB adapter: Postgres (Neon, via pg) in production, SQLite locally
src/util.js        crypto, chunking, BM25 retrieval, SSRF guard, HTML→text
src/extract.js     PPTX/XLSX/ePub extraction, YouTube captions, Google public links
src/gemini.js      Gemini REST client (generateContent)
public/            vanilla JS/CSS frontend (no build step)
test/app.test.js   node:test suite (auth isolation, CRUD, citations, SSRF, key handling)
render.yaml        Render free web service blueprint
Dockerfile         container alternative
```
