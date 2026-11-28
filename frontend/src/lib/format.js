export const STATUS = {
  submitted: 'Submitted', under_review: 'Under Review', assigned: 'Assigned',
  in_progress: 'In Progress', resolved: 'Resolved', rejected: 'Rejected',
};
export const STATUS_ORDER = ['submitted', 'under_review', 'assigned', 'in_progress', 'resolved'];
export const SLA = {
  on_track: 'Within SLA', at_risk: 'Approaching deadline', overdue: 'Overdue',
  met: 'Resolved in SLA', breached: 'Resolved late', closed: 'Closed',
};
export const ROLE = { citizen: 'Citizen', admin: 'Administrator', staff: 'Department official' };

const dtf = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
const dttf = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
export const date = (iso) => (iso ? dtf.format(new Date(iso)) : '—');
export const dateTime = (iso) => (iso ? dttf.format(new Date(iso)) : '—');

export function ago(iso) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`;
  return date(iso);
}

export function hours(h) {
  if (h === null || h === undefined) return '—';
  if (h < 48) return `${Math.round(h)}h`;
  return `${(h / 24).toFixed(1)}d`;
}

/** "Due in 2d 4h" / "Overdue by 5h" from the actual deadline. */
export function dueText(c) {
  if (c.status === 'resolved') return `Resolved ${date(c.resolved_at)}`;
  if (c.status === 'rejected') return 'Closed';
  const diff = (new Date(c.due_at).getTime() - Date.now()) / 3600e3;
  const span = (x) => (x >= 48 ? `${Math.floor(x / 24)}d ${Math.round(x % 24)}h` : `${Math.max(1, Math.round(x))}h`);
  return diff >= 0 ? `Due in ${span(diff)}` : `Overdue by ${span(-diff)}`;
}

export const initials = (name = '') => name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0].toUpperCase()).join('');
export const fileSize = (b) => (b < 1024 * 1024 ? `${Math.round(b / 1024)} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`);

// Fixed categorical order (validated palette); color follows the category, never its rank.
export const CATEGORY_COLORS = {
  'roads-and-potholes': '#2a78d6', 'waste-management': '#eb6834', 'water-supply': '#1baf7a',
  'street-lighting': '#eda100', 'drainage-and-sewage': '#e87ba4', 'public-safety': '#e34948',
  sanitation: '#008300', 'public-infrastructure': '#6250d6', 'other-civic-issues': '#75777e',
};
export const catColor = (slug) => CATEGORY_COLORS[slug] || '#75777e';
