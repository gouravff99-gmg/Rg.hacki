// Anthropic Claude client (secondary provider). Server-side only; the key never reaches the browser.
// Model is configurable (CLAUDE_MODEL, default Claude Haiku 5.5). The SDK retries 429/5xx/network errors with exponential
// backoff (maxRetries); each call sets its own timeout. Used for text drafting and, when Gemini fails, photo analysis.
import Anthropic from '@anthropic-ai/sdk';

export const claudeModel = () => process.env.CLAUDE_MODEL || 'claude-haiku-5-5';
let client = process.env.ANTHROPIC_API_KEY ? new Anthropic({ maxRetries: 2 }) : null;
// After a billing or authentication refusal, retrying every request only adds latency: skip Claude for a while.
let blockedUntil = 0, blockedReason = null;
export const getClaude = () => (Date.now() < blockedUntil ? null : client);
export const claudeBlock = () => (Date.now() < blockedUntil ? { until: new Date(blockedUntil).toISOString(), reason: blockedReason } : null);
/** Plain-language reason for a Claude API error; billing/auth errors pause Claude for 10 minutes. */
export function noteClaudeError(e) {
  const msg = String(e?.message || '');
  const status = e?.status;
  let reason = null;
  if (/credit balance is too low/i.test(msg)) reason = 'The Anthropic account has no API credits (Plans & Billing in the Anthropic Console).';
  else if (status === 401) reason = 'The Anthropic API key was rejected (ANTHROPIC_API_KEY).';
  else if (status === 403) reason = 'The Anthropic API key is not allowed to use this model.';
  else if (status === 404) reason = `The Claude model "${claudeModel()}" is not available for this key (CLAUDE_MODEL).`;
  if (reason) { blockedUntil = Date.now() + 10 * 60e3; blockedReason = reason; }
  return reason || msg.slice(0, 200);
}
export const resetClaudeBlockForTests = () => { blockedUntil = 0; blockedReason = null; };
/** Rebuilds the client from the current environment (after the key or model is changed in the admin console). */
export function reloadClaude() {
  client = process.env.ANTHROPIC_API_KEY ? new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 2 }) : null;
  blockedUntil = 0; blockedReason = null;
}
export const claudeEnabled = () => !!client;
/** Test hook: a stub with the same `beta.messages.parse` shape. Pass null to disable. */
export const setClaudeForTests = (c) => { client = c; blockedUntil = 0; blockedReason = null; };
// Image fallback can be switched off without disabling text fallback.
export const claudeVisionEnabled = () => !!client && process.env.CLAUDE_VISION !== 'false';
