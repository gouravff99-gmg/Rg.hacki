import bcrypt from 'bcryptjs';
import { db, now, tx } from './db.js';
import { createComplaint, addEvent, addHours } from './services/complaints.js';

const DEPARTMENTS = [
  ['Roads & Infrastructure', 'RDI', 'Road surfaces, footpaths, bridges and public structures'],
  ['Solid Waste Management', 'SWM', 'Garbage collection, dumping and street cleaning'],
  ['Water Supply Board', 'WSB', 'Drinking water supply, leaks and pipelines'],
  ['Electrical & Street Lighting', 'ESL', 'Streetlights and public electrical fixtures'],
  ['Drainage & Sewerage', 'DSW', 'Storm drains, sewage lines and waterlogging'],
  ['Public Health & Sanitation', 'PHS', 'Public toilets, sanitation and disease vectors'],
  ['Public Safety', 'PSF', 'Hazards, encroachments and unsafe public spaces'],
];
// [name, department code, default priority]
const CATEGORIES = [
  ['Roads and potholes', 'RDI', 'high'],
  ['Waste management', 'SWM', 'medium'],
  ['Water supply', 'WSB', 'high'],
  ['Street lighting', 'ESL', 'medium'],
  ['Drainage and sewage', 'DSW', 'high'],
  ['Public safety', 'PSF', 'critical'],
  ['Sanitation', 'PHS', 'medium'],
  ['Public infrastructure', 'RDI', 'medium'],
  ['Other civic issues', null, 'low'],
];
const SLA = { critical: 24, high: 72, medium: 168, low: 336 };

export const DEMO_USERS = [
  { name: 'Meera Iyer', email: 'admin@civitrace.demo', password: 'Admin@2026', role: 'admin' },
  { name: 'Ravi Kumar', email: 'roads@civitrace.demo', password: 'Staff@2026', role: 'staff', dept: 'RDI' },
  { name: 'Farah Khan', email: 'waste@civitrace.demo', password: 'Staff@2026', role: 'staff', dept: 'SWM' },
  { name: 'Joseph D\'Souza', email: 'water@civitrace.demo', password: 'Staff@2026', role: 'staff', dept: 'WSB' },
  { name: 'Lakshmi N', email: 'lights@civitrace.demo', password: 'Staff@2026', role: 'staff', dept: 'ESL' },
  { name: 'Arjun Shetty', email: 'drainage@civitrace.demo', password: 'Staff@2026', role: 'staff', dept: 'DSW' },
  { name: 'Asha Rao', email: 'citizen@civitrace.demo', password: 'Citizen@2026', role: 'citizen' },
  { name: 'Vikram Patel', email: 'vikram@civitrace.demo', password: 'Citizen@2026', role: 'citizen' },
];

// Demo complaints (flagged is_demo=1, shown with a "Demo" badge). [daysAgo, citizenIdx, category, title, description, address, lat, lng, steps]
// steps: [hoursAfterSubmit, action, value, message]
const DEMO = [
  [24, 6, 'Roads and potholes', 'Deep pothole outside Jayanagar 4th Block bus stop', 'A pothole roughly a metre wide has formed right in front of the bus stop. Two-wheelers swerve into traffic to avoid it and it fills with water when it rains.', '11th Main Rd, Jayanagar 4th Block', 12.9299, 77.5826,
    [[3, 'review'], [6, 'assign', 'RDI'], [20, 'status', 'in_progress', 'Crew inspected the site; patching scheduled.'], [52, 'status', 'resolved', 'Pothole filled with hot-mix asphalt and compacted.']]],
  [21, 7, 'Waste management', 'Garbage not collected for a week on 3rd Cross', 'Household garbage has not been collected for seven days. Bags are piled near the transformer and stray dogs are tearing them open.', '3rd Cross, Indiranagar 2nd Stage', 12.9716, 77.6412,
    [[2, 'assign', 'SWM'], [10, 'status', 'in_progress', 'Collection vehicle rerouted.'], [30, 'status', 'resolved', 'Area cleared and daily pickup restored.']]],
  [18, 6, 'Street lighting', 'Streetlights dark along the 80 Feet Road stretch', 'Around six consecutive streetlights between the park and the signal have not worked for two weeks. The stretch is very dark and unsafe at night.', '80 Feet Rd, Koramangala 4th Block', 12.9352, 77.6245,
    [[5, 'assign', 'ESL'], [30, 'status', 'in_progress', 'Faulty cable identified.'], [200, 'status', 'resolved', 'Underground cable replaced, all six lights working.']]],
  [15, 7, 'Water supply', 'Drinking water pipeline leaking near temple', 'Clean water has been gushing out of a broken pipeline joint near the temple since yesterday morning. The road is flooded and households downstream report low pressure.', 'Temple St, Malleshwaram 8th Cross', 13.0035, 77.5709,
    [[1, 'assign', 'WSB'], [4, 'status', 'in_progress', 'Valve shut, repair team on site.'], [14, 'status', 'resolved', 'Joint replaced and supply pressure restored.']]],
  [12, 6, 'Drainage and sewage', 'Storm drain overflowing into houses after rain', 'The storm water drain on our lane overflows every time it rains. Last night sewage water entered three ground floor houses.', '5th Main, HSR Layout Sector 2', 12.9116, 77.6474,
    [[4, 'assign', 'DSW'], [26, 'status', 'in_progress', 'Desilting work started.']]],
  [9, 7, 'Roads and potholes', 'Pothole near Jayanagar 4th Block bus stop getting worse', 'The pothole in front of the 4th Block bus stop has reopened and is wider than before. Buses are stopping in the middle of the road because of it.', 'Near 11th Main bus stop, Jayanagar', 12.9301, 77.5829,
    [[8, 'review']]],
  [8, 6, 'Public safety', 'Open manhole without cover near school gate', 'There is an uncovered manhole right next to the primary school gate. Children walk past it every morning. Someone could fall in.', 'Kanakapura Rd, Basavanagudi', 12.9417, 77.5737,
    [[1, 'assign', 'RDI'], [3, 'status', 'in_progress', 'Barricade placed; new cover ordered.']]],
  [6, 7, 'Sanitation', 'Public toilet at market not cleaned', 'The public toilet at the vegetable market has not been cleaned in days. There is no water and the smell spreads into the market.', 'KR Market, Chickpet', 12.9634, 77.5770,
    [[6, 'review']]],
  [4, 6, 'Waste management', 'Construction debris dumped on footpath', 'Someone has dumped a large pile of construction debris on the footpath, forcing pedestrians to walk on the main road.', '100 Feet Rd, Indiranagar', 12.9784, 77.6408,
    [[5, 'assign', 'SWM']]],
  [3, 7, 'Street lighting', 'Flickering streetlight at bus depot junction', 'The streetlight at the depot junction keeps flickering on and off all night. It is distracting for drivers at the turn.', 'Shanthinagar Bus Depot Junction', 12.9569, 77.5986, []],
  [2, 6, 'Water supply', 'No water supply for two days in Block C', 'Our apartment block has had no municipal water supply for two days. We have not received any notice about maintenance work.', 'Block C, BTM Layout 2nd Stage', 12.9166, 77.6101,
    [[2, 'assign', 'WSB']]],
  [1, 7, 'Public infrastructure', 'Broken bench and railing in neighbourhood park', 'The railing near the children\'s play area is broken with sharp edges exposed, and two benches have collapsed.', 'Cubbon Park east gate', 12.9763, 77.5929, []],
];

const statusStep = (cid, from, to, at, actor, message) => {
  db.prepare(`UPDATE complaints SET status = ?, updated_at = ? ${to === 'resolved' ? ', resolved_at = ?' : ''} WHERE id = ?`)
    .run(...(to === 'resolved' ? [to, at, at, cid] : [to, at, cid]));
  addEvent({ complaint_id: cid, type: 'status', from_status: from, to_status: to, message, actor_id: actor, created_at: at });
};

export function seed() {
  if (db.prepare('SELECT COUNT(*) AS n FROM departments').get().n > 0) return false;
  const t = now();
  tx(() => {
    for (const [name, code, desc] of DEPARTMENTS) db.prepare('INSERT INTO departments (name, code, description, created_at) VALUES (?, ?, ?, ?)').run(name, code, desc, t);
    const dept = (code) => code && db.prepare('SELECT id FROM departments WHERE code = ?').get(code).id;
    for (const [name, code, pr] of CATEGORIES) {
      db.prepare('INSERT INTO categories (name, slug, default_department_id, default_priority) VALUES (?, ?, ?, ?)')
        .run(name, name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), dept(code) || null, pr);
    }
    for (const [p, h] of Object.entries(SLA)) db.prepare('INSERT INTO sla_policies (priority, hours) VALUES (?, ?)').run(p, h);
    for (const u of DEMO_USERS) {
      db.prepare('INSERT INTO users (name, email, password_hash, role, department_id, is_demo, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)')
        .run(u.name, u.email, bcrypt.hashSync(u.password, 10), u.role, dept(u.dept) || null, t);
    }
  });
  return true;
}

export function seedDemoComplaints() {
  if (db.prepare('SELECT COUNT(*) AS n FROM complaints').get().n > 0) return 0;
  const users = DEMO_USERS.map((u) => db.prepare('SELECT * FROM users WHERE email = ?').get(u.email));
  const admin = users[0];
  for (const [daysAgo, ci, cat, title, description, address, lat, lng, steps] of DEMO) {
    const created = new Date(Date.now() - daysAgo * 86400e3 - 3 * 3600e3).toISOString();
    const category = db.prepare('SELECT id FROM categories WHERE name = ?').get(cat);
    // createComplaint uses nested tx; run steps outside it.
    const { id } = createComplaint(users[ci], { title, description, category_id: category.id, address, lat, lng, created_at: created, is_demo: true });
    let status = 'submitted';
    tx(() => {
      for (const [h, action, value, message] of steps) {
        const at = addHours(created, h);
        if (action === 'review') { statusStep(id, status, 'under_review', at, admin.id, 'Complaint verified by administration'); status = 'under_review'; }
        if (action === 'assign') {
          const d = db.prepare('SELECT id, name FROM departments WHERE code = ?').get(value);
          db.prepare("UPDATE complaints SET department_id = ?, assigned_at = ?, status = 'assigned', updated_at = ? WHERE id = ?").run(d.id, at, at, id);
          addEvent({ complaint_id: id, type: 'assignment', from_status: status, to_status: 'assigned', message: `Assigned to ${d.name}`, actor_id: admin.id, created_at: at });
          status = 'assigned';
        }
        if (action === 'status') {
          const staff = db.prepare("SELECT u.id FROM users u JOIN complaints c ON c.department_id = u.department_id WHERE c.id = ? AND u.role = 'staff'").get(id);
          statusStep(id, status, value, at, staff?.id ?? admin.id, message);
          status = value;
        }
      }
    });
  }
  return DEMO.length;
}
