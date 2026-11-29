// Speech-to-text fallback for browsers without a working Web Speech service (e.g. Brave, Firefox): the browser records
// audio with MediaRecorder and the backend transcribes it with Gemini (audio input). Nothing is stored.
import { generateJson, geminiEnabled, AiUnavailable } from './gemini.js';
import { languageName } from './languages.js';

// Audio type by magic bytes, never by the client's header.
const AUDIO = [
  { mime: 'audio/webm', test: (b) => b.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) },
  { mime: 'audio/ogg', test: (b) => b.subarray(0, 4).toString('latin1') === 'OggS' },
  { mime: 'audio/mp4', test: (b) => b.subarray(4, 8).toString('latin1') === 'ftyp' },
  { mime: 'audio/wav', test: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WAVE' },
  { mime: 'audio/mpeg', test: (b) => b.subarray(0, 3).toString('latin1') === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) },
];
export const detectAudio = (buf) => (buf?.length >= 12 ? AUDIO.find((a) => a.test(buf))?.mime || null : null);

const SCHEMA = {
  type: 'object',
  properties: {
    transcript: { type: 'string', description: 'Verbatim transcript in the language spoken, in its own script. Empty if no speech.' },
    detected_language: { type: 'string', description: 'ISO code: en, kn or hi' },
    speech_found: { type: 'boolean' },
  },
  required: ['transcript', 'detected_language', 'speech_found'],
};

export async function transcribe(buffer, mime, language) {
  if (!geminiEnabled()) throw new AiUnavailable('Voice transcription needs an AI service (GEMINI_API_KEY). Please type your complaint.', 'config');
  const r = await generateJson({
    parts: [
      { text: `Transcribe this short recording of a citizen describing a civic problem. Expected language: ${languageName(language)} (${language}), but transcribe whatever language is spoken, in its own script (Kannada in Kannada script, Hindi in Devanagari). Write only what was said; do not summarise, translate or add anything. If there is no intelligible speech, return an empty transcript and speech_found=false.` },
      { inlineData: { mimeType: mime, data: buffer.toString('base64') } },
    ],
    schema: SCHEMA, timeoutMs: 30000, maxOutputTokens: 1200,
  });
  const text = String(r.data.transcript || '').replace(/\s+/g, ' ').trim().slice(0, 4000);
  return { transcript: r.data.speech_found === false ? '' : text, detected_language: r.data.detected_language || null, model: r.model, engine: 'gemini' };
}
