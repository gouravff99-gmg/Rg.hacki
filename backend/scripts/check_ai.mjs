import '../src/config.js';
import { checkGemini } from '../src/services/gemini.js';
import { claudeEnabled, claudeModel, getClaude } from '../src/services/claude.js';

const which = process.argv[2] || 'gemini';
if (which === 'gemini') {
  const result = await checkGemini();
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
} else if (which === 'claude') {
  if (!claudeEnabled()) {
    console.log(JSON.stringify({ ok: false, configured: false, model: claudeModel(), message: 'ANTHROPIC_API_KEY is not set in backend/.env.' }, null, 2));
    process.exitCode = 1;
  } else {
    try {
      const message = await getClaude().messages.create({ model: claudeModel(), max_tokens: 16, messages: [{ role: 'user', content: 'Reply with OK.' }] });
      const reply = message.content?.map((c) => c.text || '').join('') || '';
      console.log(JSON.stringify({ ok: /OK/i.test(reply), configured: true, model: claudeModel(), reply: reply.slice(0, 100) }, null, 2));
      if (!/OK/i.test(reply)) process.exitCode = 1;
    } catch (e) {
      console.log(JSON.stringify({ ok: false, configured: true, model: claudeModel(), message: String(e?.message || e).slice(0, 300) }, null, 2));
      process.exitCode = 1;
    }
  }
} else {
  console.error('Usage: node scripts/check_ai.mjs gemini|claude');
  process.exitCode = 1;
}
