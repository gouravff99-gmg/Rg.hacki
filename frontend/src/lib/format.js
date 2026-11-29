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

import { t, locale } from './i18n.jsx';

const fmt = {};
const df = (kind) => (fmt[kind + locale()] ||= new Intl.DateTimeFormat(locale(), kind === 'd' ? { day: 'numeric', month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }));
export const date = (iso) => (iso ? df('d').format(new Date(iso)) : '—');
export const dateTime = (iso) => (iso ? df('dt').format(new Date(iso)) : '—');

export function ago(iso) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return t('just now');
  if (s < 3600) return t('{n}m ago', { n: Math.floor(s / 60) });
  if (s < 86400) return t('{n}h ago', { n: Math.floor(s / 3600) });
  if (s < 86400 * 30) return t('{n}d ago', { n: Math.floor(s / 86400) });
  return date(iso);
}

export function hours(h) {
  if (h === null || h === undefined) return '—';
  if (h < 48) return `${Math.round(h)}h`;
  return `${(h / 24).toFixed(1)}d`;
}

/** "Due in 2d 4h" / "Overdue by 5h" from the actual deadline. */
export function dueText(c) {
  if (c.status === 'resolved') return t('Resolved {d}', { d: date(c.resolved_at) });
  if (c.status === 'rejected') return t('Closed');
  const diff = (new Date(c.due_at).getTime() - Date.now()) / 3600e3;
  const span = (x) => (x >= 48 ? `${Math.floor(x / 24)}d ${Math.round(x % 24)}h` : `${Math.max(1, Math.round(x))}h`);
  return diff >= 0 ? t('Due in {s}', { s: span(diff) }) : t('Overdue by {s}', { s: span(-diff) });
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
