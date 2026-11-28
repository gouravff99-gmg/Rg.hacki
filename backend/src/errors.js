export class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}
export const bad = (msg, details) => new HttpError(400, msg, details);
export const forbidden = (msg = 'You do not have permission to do that') => new HttpError(403, msg);
export const notFound = (msg = 'Not found') => new HttpError(404, msg);

// Small validators used at the API boundary.
export function str(v, { field, min = 1, max = 500, optional = false } = {}) {
  if (v === undefined || v === null || String(v).trim() === '') {
    if (optional) return null;
    throw bad(`${field} is required`, { field });
  }
  const s = String(v).trim();
  if (s.length < min) throw bad(`${field} must be at least ${min} characters`, { field });
  if (s.length > max) throw bad(`${field} must be at most ${max} characters`, { field });
  return s;
}
export function oneOf(v, list, field) {
  if (!list.includes(v)) throw bad(`${field} must be one of: ${list.join(', ')}`, { field });
  return v;
}
export function int(v, field, { optional = false } = {}) {
  if ((v === undefined || v === null || v === '') && optional) return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw bad(`${field} is invalid`, { field });
  return n;
}
