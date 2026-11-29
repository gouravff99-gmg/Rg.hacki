// AI provider health for the admin monitor. In-memory (resets on restart); never stores keys or prompts.
const state = {};
const get = (name) => (state[name] ||= { last_success_at: null, last_error_at: null, last_error: null, last_error_kind: null, successes: 0, failures: 0, quota_errors: 0, fallbacks_to_next: 0 });

export function recordSuccess(name) { const s = get(name); s.last_success_at = new Date().toISOString(); s.successes++; }
export function recordFailure(name, err, { fellBack = true } = {}) {
  const s = get(name);
  s.last_error_at = new Date().toISOString();
  s.last_error = String(err?.message || err).slice(0, 200);
  s.last_error_kind = err?.kind || (err?.status ? `http_${err.status}` : 'error');
  s.failures++;
  if (s.last_error_kind === 'quota' || err?.status === 429) s.quota_errors++;
  if (fellBack) s.fallbacks_to_next++;
}
/** healthy = last call succeeded; degraded = last call failed; unknown = not used since start. */
export function providerHealth(name, configured) {
  const s = get(name);
  const status = !configured ? 'not_configured' : !s.last_success_at && !s.last_error_at ? 'unknown'
    : (s.last_error_at || '') > (s.last_success_at || '') ? 'degraded' : 'healthy';
  return { configured, status, ...s };
}
export const resetProvidersForTests = () => { for (const k of Object.keys(state)) delete state[k]; };
