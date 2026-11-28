import { config } from './config.js';
import { createApp } from './app.js';
import { seed, seedDemoComplaints } from './seed.js';

if (seed()) console.log('[civitrace] Seeded departments, categories, SLA policies and demo accounts');
if (config.seedDemo) {
  const n = seedDemoComplaints();
  if (n) console.log(`[civitrace] Seeded ${n} demo complaints (marked as demo data)`);
}

createApp().listen(config.port, () => console.log(`[civitrace] API listening on http://localhost:${config.port}`));
