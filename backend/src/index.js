import { config } from './config.js';
import { createApp } from './app.js';
import { seed, removeDemoComplaints } from './seed.js';
import { aiEnabled } from './services/ai.js';

if (seed()) console.log('[civitrace] Seeded departments, categories, SLA policies and demo accounts');
const cleaned = removeDemoComplaints();
if (cleaned.complaints) console.log(`[civitrace] Removed ${cleaned.complaints} seeded demo complaints and ${cleaned.notifications} related notifications`);
console.log(`[civitrace] Complaint drafting assistant: ${aiEnabled() ? 'Claude API' : 'local rule-based (set ANTHROPIC_API_KEY in backend/.env to enable Claude)'}`);

createApp().listen(config.port, () => console.log(`[civitrace] API listening on http://localhost:${config.port}`));
