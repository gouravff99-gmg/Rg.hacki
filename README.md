# CIVITRACE — Intelligent Civic Accountability Platform (FS-PS02)

Citizens report civic issues with photos and a map pin, get a unique ID (`CIV-2026-000001`) and track every step.
Administrators review, detect duplicates, assign departments, set priority and monitor SLAs.
Department officials work their queue, post updates and attach resolution evidence.

## Run

```bash
npm install        # once, from the project root (installs backend + frontend)
npm run dev        # starts both: API on http://localhost:4000, app on http://localhost:5173
```

Open **http://localhost:5173**. Requires Node 22.13+ (uses the built-in `node:sqlite`, no native build step).

Run one side only, from the root: `npm run dev:backend` / `npm run dev:frontend`
(or `cd backend && npm run dev` / `cd frontend && npm run dev`).

Other root scripts: `npm test` (backend tests), `npm run build` then `npm start` (backend serves the built app on :4000).

## Project structure

```
RG.hacki/
├── package.json          root: npm workspaces; `npm run dev` starts both apps
├── backend/              API server (Express 5 + SQLite)
│   ├── package.json      npm run dev | start | test
│   ├── .env.example      optional settings (copy to backend/.env)
│   ├── src/
│   │   ├── index.js      entry: seeds the database, listens on :4000
│   │   ├── app.js        middleware, routes, error handling
│   │   ├── config.js     env + paths
│   │   ├── db.js         schema, transactions
│   │   ├── auth.js       session cookie (JWT, httpOnly), role guards
│   │   ├── errors.js     HTTP errors + input validators
│   │   ├── uploads.js    file validation (magic bytes, 5 MB, 4 files)
│   │   ├── seed.js       departments, categories, SLA, demo accounts + complaints
│   │   ├── routes/       auth.js, complaints.js, admin.js
│   │   └── services/     complaints.js (workflow, SLA, stats), duplicates.js (TF-IDF), notify.js
│   ├── test/api.test.js
│   └── data/             created at runtime: database + uploads (git-ignored)
└── frontend/             web app (React 19 + Vite)
    ├── package.json      npm run dev | build | preview
    ├── index.html
    ├── vite.config.js    dev server :5173, proxies /api → :4000
    └── src/
        ├── main.jsx      routes
        ├── styles.css    design system (tokens + components)
        ├── lib/          api client, auth context, hooks, formatting
        ├── components/   Shell, ui (modal/toast/badges), Complaints (table/timeline/upload), Charts, MapView
        └── pages/        Landing, Auth, Dashboard, NewComplaint, ComplaintDetail, ComplaintsPage,
                          MapPage, Duplicates, Settings, Account
```

## Demo accounts

| Role | Email | Password |
|---|---|---|
| Administrator | admin@civitrace.demo | Admin@2026 |
| Citizen | citizen@civitrace.demo | Citizen@2026 |
| Citizen | vikram@civitrace.demo | Citizen@2026 |
| Roads dept. | roads@civitrace.demo | Staff@2026 |
| Waste dept. | waste@civitrace.demo | Staff@2026 |
| Water dept. | water@civitrace.demo | Staff@2026 |
| Street lighting | lights@civitrace.demo | Staff@2026 |
| Drainage dept. | drainage@civitrace.demo | Staff@2026 |

No demo complaints are seeded: the platform starts empty and every complaint, notification and metric comes from real use. On each start, any complaints seeded by older versions (`is_demo = 1`) are removed together with their notifications, events and files; real submissions are never touched.

## AI-assisted drafting

Set `ANTHROPIC_API_KEY` in `backend/.env` to draft complaints with Claude (`claude-opus-5-5`, structured output, server-side refusal fallback enabled). The key stays on the server. Without a key, a local rule-based drafter (English, Kannada and Hindi keywords) is used and labelled as such in the UI. Either way the citizen reviews the proposal, must confirm the department (or leave it to the administrator), and nothing is submitted automatically.

## Demo script (≈6 min)
1. Sign in as the citizen → **Profile**: add phone, locality, preferred language (ಕನ್ನಡ), photo.
2. **Report an issue** → allow location (GPS becomes the pin; drag to adjust) → describe the problem in your words or by voice → **Capture live photo** → **Understand my complaint** → review → confirm department → submit.
3. Sign in as `vikram@…` → report the same problem nearby → the **Similar open reports** panel offers **Still broken** on the first report. **Map** → *Demonstrate Live Location* → Stop.
4. Sign in as admin → the complaint shows accountability (1 citizen confirms) → set district → **Assign** (citizen-confirmed department preselected). **Map → Heatmap**, **District performance** (real data, or the labelled synthetic preview).
5. Sign in as `roads@…` → **Start work** → **Mark resolved** with an after-photo (camera or file).
6. Back as the citizen → **Before and after** comparison (side by side or slider), timeline and notifications; **Problem is not fixed** if it isn't.

## How it works

**Data model:** users (citizen/admin/staff), departments, categories (default dept + priority), sla_policies, complaints, complaint_events (status/assignment/priority/notes/clarifications — the audit timeline, public or internal), attachments (evidence/resolution), duplicate_suggestions, notifications, id_counters (collision-free yearly ID sequence inside a transaction).

**Workflow:** Submitted → Under Review → Assigned → In Progress → Resolved, with Rejected and admin reopen. Transitions and the roles allowed to make them are enforced on the server; resolve/reject require a message.

**Security:** all authorization is server-side and row-scoped (citizens: own complaints; staff: their department; others get 404). Passwords are bcrypt-hashed. Uploads are checked by content (JPEG/PNG/WEBP/PDF), size-limited, stored under random names and served only through an authorized endpoint.

**District ranking:** pure function in `backend/src/services/ranking.js`; every component is a rate (resolution rate, SLA compliance, overdue rate, citizen-confirmed-unresolved rate, median-time speed), districts with fewer than 3 complaints are not ranked, and the method is shown on the page.

## Known limitations
- Map tiles come from openstreetmap.org and need internet; voice input uses the browser's speech service (Chrome/Edge) and may also need internet.
- Geolocation, camera and voice need HTTPS or localhost.
- Without an API key, drafting is rule-based: no translation or real rewriting.
- Duplicate detection uses text, category and distance; there is no image similarity.
- Notifications are in-app (polled every 20 s), not email/SMS.
