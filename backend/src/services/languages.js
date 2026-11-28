// Supported citizen languages. Add an entry here (plus keywords in drafter.js) to support another language.
export const LANGUAGES = [
  { code: 'en', label: 'English', native: 'English', speech: 'en-IN' },
  { code: 'kn', label: 'Kannada', native: 'ಕನ್ನಡ', speech: 'kn-IN' },
  { code: 'hi', label: 'Hindi', native: 'हिन्दी', speech: 'hi-IN' },
];
export const LANGUAGE_CODES = LANGUAGES.map((l) => l.code);
export const languageName = (code) => LANGUAGES.find((l) => l.code === code)?.label || 'English';

/** Script-based detection (no network). Returns a language code or null when the text is Latin-script. */
export function detectScript(text) {
  const s = String(text);
  if (/[ಀ-೿]/.test(s)) return 'kn';
  if (/[ऀ-ॿ]/.test(s)) return 'hi';
  return null;
}
