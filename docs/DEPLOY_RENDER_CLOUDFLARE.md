# Render + Cloudflare Deployment (JAN SUVIDHA / CIVITRACE)

## Architecture
- **Backend**: Express + SQLite on Render Web Service (persistent disk). 
- **Frontend**: Vite React static build on Cloudflare Pages.
- **Auth**: cookie-based JWT; cross-origin requires HTTPS, exact `CORS_ORIGINS`, and `SameSite=None; Secure` cookies (handled by backend config).

## 1. Render backend

### Create service
1. Push this repo to GitHub (no secrets committed).
2. Render Dashboard -> New -> Web Service -> connect repo.
3. Root Directory: repo root (leave blank).
4. Runtime: Node. Ensure Node 22.13+.
5. Build Command: `npm install`
6. Start Command: `npm start`
7. Health Check Path: `/api/health`

### Persistent disk (required)
- Add Disk: Name `civitrace-data`, Mount Path `/var/data`, Size `1` GB (increase if uploads/KB grow).
- Without disk, SQLite/uploads/KB/JWT-secret can be lost on redeploy.

### Environment variables (Render)
Set these in Render Environment (never in frontend):
- `NODE_ENV=production`
- `HOST=0.0.0.0`
- `DATA_DIR=/var/data`
- `DB_PATH=/var/data/civitrace.db`
- `JWT_SECRET=<long random secret>`
- `CORS_ORIGINS=https://<your-project>.pages.dev`
- `CORS_ALLOW_PAGES_PREVIEWS=false`
- `GEMINI_API_KEY=<optional>`
- `ANTHROPIC_API_KEY=<optional>`

### Verify backend
- `GET https://<render-service>.onrender.com/api/health` -> `{"ok":true,"db":"ok",...}`
- Logs should show data dir `/var/data` and DB `/var/data/civitrace.db`.

## 2. Cloudflare Pages frontend

1. Cloudflare Dashboard -> Workers & Pages -> Create -> Pages -> Connect to Git.
2. Build command: `npm install && npm run build -w frontend`
3. Build output directory: `frontend/dist`
4. Env vars:
   - `VITE_API_BASE_URL=https://<render-service>.onrender.com`
   - `VITE_MAPTILER_API_KEY=<your MapTiler key>` (required for Leaflet base map tiles; do not commit key)
   - Optional: `VITE_MAP_TILE_URL`, `VITE_MAP_TILE_ATTRIBUTION`, `VITE_MAP_TILE_MAX_ZOOM` for a custom supported tile provider
5. Deploy. `frontend/public/_redirects` handles SPA routes.

CLI alternative:
```powershell
cd frontend
$env:VITE_API_BASE_URL="https://<render-service>.onrender.com"
npm run build
npx wrangler pages deploy dist --project-name <project>
```

## 3. Production smoke tests
```bash
curl -i https://<render-service>.onrender.com/api/health

curl -i -c cookies.txt -b cookies.txt -X POST https://<render-service>.onrender.com/api/auth/login \
  -H "Content-Type: application/json" -H "Origin: https://<your-project>.pages.dev" \
  -d '{"email":"admin@civitrace.demo","password":"Admin@2026","as":"admin"}'

curl -i -c cookies.txt -b cookies.txt https://<render-service>.onrender.com/api/auth/me \
  -H "Origin: https://<your-project>.pages.dev"

curl -i -c cookies.txt -b cookies.txt -X POST https://<render-service>.onrender.com/api/auth/logout \
  -H "Origin: https://<your-project>.pages.dev"
```

## 4. Backup/restore
Backup before risky deploy:
```bash
npm run db:backup --prefix backend
```
Restore:
```bash
npm run db:restore --prefix backend -- /var/data/backups/civitrace-<timestamp>.db
```

## 5. Data safety
- No new DB creation; use existing persistent DB_PATH.
- `removeDemoComplaints()` removes only `is_demo=1` seeded demo complaints. Real complaints are not deleted.
- Migrations are additive; complaint_events migration backs up and checks row count.