# Feature parity matrix — vs Gemini Notebook (Dec 2026)

**CiteNote AI**. No demo data anywhere;
empty states are real. Anything not actually working is labelled in the UI, never faked.

Legend: ✅ Implemented · 🟡 Functional equivalent / partial · 🔑 Needs external
account, OAuth or paid API · ❌ Not possible / not in this build (phase 2 candidates)

## Dashboard & notebooks
| Gemini Notebook feature | Status | Notes |
|---|---|---|
| Notebooks list | ✅ | With icon, colour, source count |
| Search / sort (recent, title) | ✅ | Client-side search + sort |
| Collections / folders | ✅ | Collection tag per notebook + filter |
| Shared with me | ✅ | Filter + role/owner shown |
| Discover / public notebooks gallery | 🟡 | Public read-only links work; no public gallery to browse other people's notebooks |
| Notebook title/icon/colour | ✅ | Notebook settings |
| Custom instructions, output language, chat style/length | ✅ | Applied to Gemini answers (concise/balanced/detailed) |
| Delete chat history | ✅ | Settings + chat header |
| Usage counts | ✅ | Sources/chars/chats/notes in settings |

## Sources
| Feature | Status | Notes |
|---|---|---|
| PDF, DOCX, PPTX, XLSX, CSV, TXT, MD, ePub | ✅ | Text extracted server-side (20 MB cap) |
| Images | 🔑 | OCR + description via Gemini vision — needs your free Gemini key; honest error without it |
| Audio | 🔑 | Transcription via Gemini — needs key, ≤15 MB |
| Web URLs | ✅ | Readable-text extraction, SSRF-protected |
| YouTube URLs | 🟡 | Public captions only; clear error when a video has no captions |
| Pasted text | ✅ | |
| Notes as sources | ✅ | Manual + studio notes convertible, selectable, citable |
| Google Docs/Slides/Sheets links | 🟡 | Public ("anyone with link") files via export; private files 🔑 need Google OAuth (phase 2) |
| Source select/deselect | ✅ | Only ticked sources are used |
| Source guide (summary, key topics, suggested questions) | ✅ | Extractive, labelled |
| Notebook auto-summary + suggested questions | ✅ | Extractive summary + topic chips + question chips |
| Play Books / Drive picker | 🔑 | Needs Google OAuth + APIs (phase 2) |

## Discover / research
| Feature | Status | Notes |
|---|---|---|
| Fast Research (search → review → import) | ✅ | Bing RSS + DuckDuckGo fallback, tick results, import via SSRF-safe fetcher. If search is unreachable the UI says so — no fake results |
| Deep Research (multi-source report + import) | 🔑 | Bounded version: Gemini plans 3 queries → imports ≤8 pages → cited report note. Needs Gemini key |

## Chat
| Feature | Status | Notes |
|---|---|---|
| Source-grounded answers | ✅ | Gemini when key connected; otherwise clearly-labelled source search (real passages, no fake prose) |
| Inline citations to exact passage | ✅ | Tap [n] to see the passage + source |
| Save response to note / copy | ✅ | |
| Suggested questions | ✅ | From source topics |
| History | ✅ | Persisted per notebook |
| Gemini-app sync / voice chat | ❌ | Proprietary Google features |

## Notes & Studio
| Feature | Status | Notes |
|---|---|---|
| Manual notes, edit/delete, export .md | ✅ | Download works on iPhone (Save to Files) + laptop |
| Notes convertible to sources | ✅ | |
| Audio Overview (language/length/focus, play/download) | 🟡 | Two-host script (Gemini or extractive) + browser voice playback + download. Not a generated MP3 with AI voices 🔑 |
| Video Overview | 🟡 | **Presentation mode**: fullscreen narrated slides (browser voice), clearly labelled — not an MP4. True video generation 🔑 paid/proprietary |
| Mind Map (click node to ask) | ✅ | Visual SVG tree; tap node fills chat question |
| Reports: study guide / briefing / FAQ / custom | ✅ | Custom prompt supported |
| Flashcards (interactive) | ✅ | Flip, know / still-learning, progress |
| Quiz (interactive) | ✅ | MCQ, instant marking, score, explanations + source |
| Infographic (PNG download) | 🟡 | Generated structured infographic (SVG) with PNG/SVG download. Not AI image generation 🔑 |
| Slide Deck | 🟡 | Slide viewer + present mode + print/PDF + HTML download. No PPTX export yet (phase 2) |
| Data Table (CSV export) | ✅ | Table view + CSV download (Sheets export 🔑 needs Google OAuth) |
| Timeline | ✅ | Dated events extracted in order |

## Sharing & export
| Feature | Status | Notes |
|---|---|---|
| Share viewer/editor by email | ✅ | Existing accounts only; permissions enforced on every API route |
| Public read-only link + revoke | ✅ | Token link `/p/…`, revoke/rotate |
| Shared-with-me list | ✅ | Dashboard filter |
| Export notebook | ✅ | .zip: notebook.json + sources .txt + notes .md + chat.md |

## Platform
| Feature | Status | Notes |
|---|---|---|
| Accounts, per-user isolation | ✅ | scrypt passwords, hashed session tokens |
| Bring-your-own Gemini key, encrypted | ✅ | AES-256-GCM, never returned to browser, test/remove |
| Works without any key | ✅ | Source search + extractive studio, honestly labelled |
| Mobile (iPhone) + desktop | ✅ | Three panels → mobile tabs |
| Durable free hosting | ✅ | Production: Render free web service + Neon free Postgres via `DATABASE_URL` (durable). Local dev: SQLite file. `/api/health` reports `db: postgres/sqlite` |
