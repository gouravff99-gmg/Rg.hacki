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

The 12 seeded complaints are marked **Demo** in the UI. To start clean: stop the server, delete `backend/data/`, start again (or set `SEED_DEMO=false` in `backend/.env`).

## Demo script (≈5 min)
1. Landing page → **Report an issue** → sign in as the citizen (one-click demo buttons on the login page).
2. Report "Sewage overflowing near HSR Sector 2", category *Drainage and sewage*, attach a photo, drop a pin near HSR Layout → copy the generated ID.
3. Sign in as admin → Overview shows the new complaint and a **possible duplicate** (matches demo complaint CIV-…-000005).
4. Open it → *Duplicate check* tab shows the score and reasons → dismiss or confirm → **Assign department** (suggested: Drainage & Sewerage) → change priority (SLA deadline recalculates).
5. Sign in as `drainage@…` → **Start work** → **Mark resolved** with a summary and an "after" photo.
6. Back as the citizen → timeline shows every step; the notification bell has the resolution.
7. Admin overview → trend, category, department performance and SLA panels reflect the change.

## How it works

**Data model:** users (citizen/admin/staff), departments, categories (default dept + priority), sla_policies, complaints, complaint_events (status/assignment/priority/notes/clarifications — the audit timeline, public or internal), attachments (evidence/resolution), duplicate_suggestions, notifications, id_counters (collision-free yearly ID sequence inside a transaction).

**Workflow:** Submitted → Under Review → Assigned → In Progress → Resolved, with Rejected and admin reopen. Transitions and the roles allowed to make them are enforced on the server; resolve/reject require a message.

**Security:** all authorization is server-side and row-scoped (citizens: own complaints; staff: their department; others get 404). Passwords are bcrypt-hashed. Uploads are checked by content (JPEG/PNG/WEBP/PDF), size-limited, stored under random names and served only through an authorized endpoint.

## Known limitations
- Map tiles come from openstreetmap.org and need internet; everything else works offline.
- Notifications are in-app (polled every 20 s), not email/SMS.
- The duplicate stemmer is deliberately simple; it is a suggestion engine and never acts on its own.
