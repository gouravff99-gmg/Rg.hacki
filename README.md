# CIVITRACE — Intelligent Civic Accountability Platform (FS-PS02)

Citizens report civic issues (text, voice, photos, GPS) and get a unique ID (`CIV-2026-000001`). An AI assistant (Gemini + RAG)
drafts a structured complaint and suggests the department; the citizen confirms. Administrators review and assign departments;
department managers assign field workers; workers repair, upload completion photos; managers verify. Every role sees the same record.

## Run

```bash
npm install        # once, from the project root (installs backend + frontend)
npm run dev        # API on http://localhost:4000, app on http://localhost:5173
```

Open **http://localhost:5173**. Requires Node 22.13+. The database is created in `backend/data/` on first start.
One side only: `npm run dev:backend` / `npm run dev:frontend`. Tests: `npm test`. Production: `npm run build` then `npm start`.

## Configuration (`backend/.env`, git-ignored)

```
GEMINI_API_KEY=        # from https://aistudio.google.com/apikey — server-side only, never sent to the browser
GEMINI_MODEL=          # optional, e.g. gemini-3.8-flash; empty = auto-select via the Models API
GEMINI_FALLBACK_MODELS= # optional comma list; default = other available flash models, then flash-lite
DATASET_DIR=           # road-damage dataset folder (auto-detected on the Desktop)
ANTHROPIC_API_KEY=     # optional secondary provider (Claude, CLAUDE_MODEL default claude-haiku-5-5)
RG_FOLDER=             # road-sector PDFs for the knowledge base (auto-detected: Desktop
g folder)
```

`backend/.env.example` documents every setting — keep real keys out of it (it is committed).
Gemini models are tried in order; overloaded (503/504), unavailable (404) or rate-limited (429) models are skipped for a while
and the next is used, within a time budget. Check the connection as an admin: `GET /api/admin/ai-status`.

## Hybrid AI pipeline (road sector)

```
photo ──► Vision (Gemini)            vision.js      category, visual severity, image quality → stored server-side (analysis_id)
text  ──► RAG retrieval              knowledge.js   BM25 + embeddings over the indexed PDFs, road-type filtered, real page numbers
      ──► LLM understanding          ai.js          Gemini (primary) → Claude Haiku (secondary, text only) → local drafter
          + grounded guidance                       must cite retrieved passage ids; uncited/fabricated ids are dropped
      ──► Rule Engine                rules.js       issue map, road ownership → department, priority from evidence, SLA
      ──► backend validation + save  complaints.js  analysis stored with the complaint; officials make every decision
```

Gemini recommends, RAG supplies text, the Rule Engine validates, the backend authorises and stores, officials decide.
Rule configuration: `backend/src/rules/road_rules.json` (**demo configuration** — road-ownership routing and SLA hours are
not official jurisdiction or government deadlines). Unknown road ownership → `PENDING_JURISDICTION_REVIEW`, never guessed.

**Knowledge base.** `npm run kb:ingest --prefix backend` imports the PDFs listed in `backend/src/rules/kb_sources.json` from the
Desktop *rg folder* (originals are only read; copies go to `backend/data/kb/`). Pipeline: pypdf page text → cleaning (legacy
Kannada-font mojibake removed) → paragraph chunks that never cross a page → duplicate removal → `gemini-embedding-001` vectors
stored once in SQLite. A document shows **Indexed** only when every chunk has an embedding; otherwise **Requires review**
(keyword search still works). Admins manage it at *Knowledge base & AI* (upload, versions, chunks, search, re-index, remove,
provider health). Quality check: `npm run kb:eval --prefix backend` (manually verified questions; see results below).
Connection checks: `npm run gemini:check --prefix backend` and `npm run claude:check --prefix backend` (the latter needs `ANTHROPIC_API_KEY`).

Python with `pypdf` is required for ingestion (`pip install pypdf`). Embeddings on the Gemini free tier are limited to
100 texts/minute and a daily cap; ingestion paces itself, and an interrupted run resumes without re-embedding.

## Citizen, field worker and admin features (work.mm.md)

- **Reporting:** *AI-assisted* (description + photo → every field filled, editable, uncertain fields highlighted, final
  confirmation dialog) or *Manual form*. Progress shows four real steps: photo check, understanding, guidance, department.
  Changing road type / damage type in review re-runs only the Rule Engine (`POST /api/complaints/draft/:id/rules`, no AI call).
- **Location:** *Detect my location* fills locality, town, taluk, district, state and PIN from OpenStreetMap; every field is
  editable; a district is only filled from the geocoder's district field, never guessed from a city name.
- **Photos:** severity criteria, safety risk, confidence, quality flags (blurry / dark / far / low resolution / not a road),
  "try another photo" on low confidence. Gemini first, Claude Haiku as image fallback (`CLAUDE_VISION`). Large phone photos and
  HEIC are compressed in the browser with EXIF orientation applied; photos within limits are uploaded byte-identical.
- **Department:** recommended by the Rule Engine; the citizen confirms or reports it as incorrect (stored and shown to officials).
- **Field workers:** sign in with their Work ID (*Field worker* tab on the login page); see task, manager and photos; upload
  before-work and after-work photos; cannot verify their own work. 10 failed sign-ins lock an identifier for 15 minutes.
- **Road issue heatmap:** filters for state, district, taluk, town, locality, category, severity, status; category breakdown
  and locality explorer. Only live application records are shown; no demo or external data is mixed in.
- **District analytics:** total, resolved, pending, overdue, average time, resolution rate, SLA compliance, reopened, score,
  rank, per-indicator contribution, sortable table, comparison chart. External official data: *Data unavailable* (none integrated).
- **Design:** tokens adopted from the rg-folder design (Newsreader + Inter, monochrome, pill buttons) in `frontend/src/styles.css`.

Tests: `npm test --prefix backend` (25 tests incl. `test/workflow.test.js`, the full end-to-end flow, failure cases and escalation policy).

## District Performance Rankings (public)

- **Public page:** `/rankings`, no sign-in needed; also `/app/rankings` inside the app for every role. Data comes from `GET /api/public/districts/ranking` (read-only, aggregate figures only: an explicit allow-list in `ranking.js`) and boundaries from `GET /api/public/geo/districts`.
- **Formula:** in `backend/src/services/ranking.js`, shared by the public page and admin analytics (`services/districtRanking.js`). SLA compliance 30%, resolution rate 25%, resolution speed 20%, pending complaints (not overdue) 15%, not reopened 10%. Each component is a 0-100 rate. Districts with fewer than 3 complaints are shown as "Insufficient data" and not ranked.
- **Demo vs live:** the public page shows the labelled demo set (*DEMO DATA — SIMULATED RESULTS, NOT OFFICIAL GOVERNMENT STATISTICS.*) by default. That set is the Karnataka demo dataset plus 16 simulated districts in 8 other states; it is generated in memory and never written to the complaints table. Admins can switch the public page to live records in District analytics, and only once a district has enough complaints with a resolved outcome.
- **Your district:** comes from a saved choice, then the signed-in citizen's latest complaint, then the browser location (only if permission was already granted). The nearest district is computed in the browser, so the location is never sent to the server. Manual selection always works.
- **Map:** "District performance" is its own layer on the heatmap page, separate from complaint density. Karnataka districts use the official KSRSAC boundaries; other states are shown as points, because their boundaries are not bundled.

## Demo accounts

| Role | Email | Password |
|---|---|---|
| Administrator | admin@civitrace.demo | Admin@2026 |
| Citizen | citizen@civitrace.demo, vikram@civitrace.demo | Citizen@2026 |
| Roads dept. manager | roads@civitrace.demo | Staff@2026 |
| Other dept. managers | waste@ / water@ / lights@ / drainage@civitrace.demo | Staff@2026 |
| Roads field workers (DEMO) | worker1@ … worker4@civitrace.demo (WORK-1001 … WORK-1004) | Worker@2026 |

Work IDs are demo labels, not employee credentials. No demo complaints are seeded; complaints come from real use.

## Road-damage dataset (RDD2022 India)

Kept outside the repository in one folder: `Desktop/CIVITRACE_Road_Damage_Dataset` (see its `README.md`).
Build or rebuild it with the scripts in `backend/scripts/dataset/` (Python 3 + Pillow):

```bash
python download_rdd2022_india.py   # official Figshare mirror, India entries only, CRC-verified, safe extraction
python prepare_dataset.py          # metadata, category folders, RAG chunks, SQLite FTS5 index, summary report
python optimize_dataset.py         # verifies extraction, drops the ZIP, thumbnails, damage crops, few-shot set
```

9,665 images (7,706 annotated; 8,203 damage objects: pothole 3,187, alligator 2,021, longitudinal 1,555, transverse 68).
Licence: CC BY-SA 4.0 (README) / CC BY 4.0 (Figshare). Cite Arya et al. (2024), *Geoscience Data Journal* 11(4).
The dataset is DEMO reference data only: it is never inserted as complaints and has no locations.

## Demo script

1. **Citizen** → Report an issue → *Detect location* (fills "District, Place") → *Capture live photo* → *Analyse photo with AI*
   (suggestion + labelled DEMO examples) → describe in English/ಕನ್ನಡ/हिन्दी or by voice → *Understand my complaint* →
   review (department, damage type, place, SLA, sources) → tick the department confirmation → submit.
2. **Admin** → assign the department (the citizen-confirmed one is preselected).
3. **Roads manager** (`roads@`) → *Assign field workers* → pick WORK-1001 (+ instructions).
4. **Worker** (`worker1@`) → My assignments → Accept → Start work → *Upload photos & submit report*.
5. **Manager** → *Review completion evidence* → request rework or approve. Only approval resolves the complaint.
6. **Citizen** → progress (sent → worker assigned → work started → repair completed → verified), before/after photos, notifications.
7. **Admin** → full history, Map → Heatmap (district layer, damage filter, DEMO dataset panel), District performance.

## Architecture

```
backend/src/
  services/complaints.js   workflow, scoping, SLA, stats, heatmap, confirmations
  services/fieldwork.js    worker assignments, completion reports, verification
  services/gemini.js       Gemini client: model discovery, fallback chain, retries, errors
  services/vision.js       road-damage photo classification (+ few-shot dataset crops, result cache)
  services/ai.js           pipeline orchestration: vision result + RAG → Gemini → Claude Haiku → local; grounding check
  services/knowledge.js    road-sector knowledge base: ingestion, chunks, embeddings, hybrid retrieval
  services/rules.js        deterministic Rule Engine (src/rules/road_rules.json)
  services/escalation.js   automatic SLA sweep + admin-editable demo escalation policy
  services/audit.js        append-only audit log for sign-ins and admin changes
  services/providers.js    AI provider health (admin monitor)
  services/rag.js          SQLite FTS5/BM25 retrieval: civic rules (live DB) + dataset index
  services/geocode.js      reverse geocoding (OpenStreetMap Nominatim, cached, 1 req/s)
backend/scripts/           dataset scripts, eval_vision*.mjs (accuracy checks with your key)
frontend/src/              React app (pages/, components/FieldWork.jsx, Capture.jsx, MapView.jsx, Heat.jsx …)
```

Statuses stay Submitted → Under Review → Assigned → In Progress → Resolved/Rejected (SLA and analytics unchanged); field
stages are tracked in `work_status`. With field workers assigned, a complaint is resolved only by an approved verification.

## Known limitations

- **Photo classification is a suggestion.** Measured with the currently available model (`gemini-3.5-flash-lite`; the larger
  flash models were overloaded): close-up damage photos — damage detected 9/12, exact type 6/12; wide dashcam photos —
  3/9 detected. The UI says so, never auto-rejects, and the citizen chooses. Re-measure with `node scripts/eval_vision_crops.mjs`.
- Voice input uses the browser's speech service (Chrome/Edge); camera, GPS and voice need HTTPS or localhost.
- Map tiles and reverse geocoding need internet; coordinates go to OpenStreetMap only when "Detect location" is clicked.
- Updates sync by polling (complaint page every 10 s), not push.
- **RAG quality (measured 2026-11-29, `npm run kb:eval`, 10 manually verified questions):** correct document + page at rank 1
  in 7/10, within top 4 in 8/10 (MRR 0.75); 18/18 passages on an expected page contained the expected topic. 1 of 3 off-topic
  questions ("PWD engineer salary") still returned passages. Only 590 of 1,785 chunks are embedded so far (Gemini free-tier
  embedding quota), and several eval queries fell back to keyword search for the same reason; the Hindi query failed in
  keyword mode. Re-run `npm run kb:ingest` then `npm run kb:eval` when quota allows.
- Claude Haiku (`claude-haiku-5-5`) is wired as the secondary provider and tested with stubs, but a real API call needs
  `ANTHROPIC_API_KEY` in `backend/.env`; `npm run claude:check --prefix backend` reports the exact blocker.
- No OCR: image-only PDF pages are skipped and reported (e.g. 68 of 176 pages of the Karnataka PWD notes are images or
  legacy-font Kannada). There is no image-similarity search.
- The rg folder contains no rule-engine or department-mapping files; the rules are the app's own (categories, SLA table)
  plus `road_rules.json`, all demo configuration. No document source URLs are recorded because the PDFs don't state them.
- Escalation is shown (overdue / at-risk SLA states, attention reasons) and an automatic sweep runs every 10 minutes by
  default (admin-editable). It is labelled **Demo escalation policy — not an official government SLA** in the admin settings,
  complaint timeline, AI analysis and notifications; SLA-window and threshold changes are audit-logged with before/after values.
