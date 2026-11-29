// Anthropic Claude client (secondary provider). Server-side only; the key never reaches the browser.
// Model is configurable (CLAUDE_MODEL, default Claude Haiku 5.5). The SDK retries 429/5xx/network errors with exponential
// backoff (maxRetries); each call sets its own timeout. Used for text drafting and, when Gemini fails, photo analysis.
import Anthropic from '@anthropic-ai/sdk';

export const claudeModel = () => process.env.CLAUDE_MODEL || 'claude-haiku-5-5';
let client = process.env.ANTHROPIC_API_KEY ? new Anthropic({ maxRetries: 2 }) : null;
export const getClaude = () => client;
export const claudeEnabled = () => !!client;
/** Test hook: a stub with the same `beta.messages.parse` shape. Pass null to disable. */
export const setClaudeForTests = (c) => { client = c; };
// Image fallback can be switched off without disabling text fallback.
export const claudeVisionEnabled = () => !!client && process.env.CLAUDE_VISION !== 'false';
