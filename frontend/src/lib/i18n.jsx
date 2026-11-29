// Interface translation (English / ಕನ್ನಡ / हिन्दी). gettext-style: the English text is the key, so untranslated strings fall
// back to English instead of showing a key. User-entered content is never translated. The root <App> subscribes to the
// language, so changing it re-renders the whole tree in place (no remount, form state is kept).
import { createContext, useContext, useEffect, useMemo, useState } from 'react';

export const UI_LANGUAGES = [{ code: 'en', label: 'English' }, { code: 'kn', label: 'ಕನ್ನಡ' }, { code: 'hi', label: 'हिन्दी' }];
// Translation dictionaries are separate chunks, fetched the first time a language is chosen.
const LOADERS = { kn: () => import('./locales/kn.js'), hi: () => import('./locales/hi.js') };
const DICTS = { en: {} };
const SUPPORTED = ['en', 'kn', 'hi'];
const KEY = 'jansuvidha.ui-lang';
let current = 'en';

const read = () => { try { const v = localStorage.getItem(KEY); return SUPPORTED.includes(v) ? v : null; } catch { return null; } };

/** Translate an English UI string; {name} placeholders are filled from vars. */
export function t(text, vars) {
  let out = DICTS[current]?.[text] || text;
  if (vars) out = out.replace(/\{(\w+)\}/g, (m, k) => (vars[k] ?? m));
  return out;
}
export const currentLanguage = () => current;
/** Locale for Intl date/number formatting. */
export const locale = () => ({ en: 'en-IN', kn: 'kn-IN', hi: 'hi-IN' }[current]);

const Ctx = createContext({ lang: 'en', setLang: () => {} });

async function ensure(l) {
  if (!DICTS[l] && LOADERS[l]) DICTS[l] = (await LOADERS[l]()).default;
}

export function I18nProvider({ children, initial }) {
  const [lang, setLangState] = useState('en');
  current = lang;
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);
  const choose = async (l) => {
    if (!SUPPORTED.includes(l)) return;
    try { await ensure(l); } catch { return; } // dictionary failed to load: stay in the current language
    current = l; setLangState(l);
  };
  useEffect(() => { const start = read() || (SUPPORTED.includes(initial) ? initial : 'en'); if (start !== 'en') choose(start); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const value = useMemo(() => ({
    lang,
    setLang: (l) => { try { localStorage.setItem(KEY, l); } catch { /* private mode: keep for this session */ } choose(l); },
  }), [lang]); // eslint-disable-line react-hooks/exhaustive-deps
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
export const useI18n = () => useContext(Ctx);

const SHORT = { en: 'EN', kn: 'ಕ', hi: 'हि' };
export function LanguageSwitcher({ compact }) {
  const { lang, setLang } = useI18n();
  return (
    <div className={`seg lang-switch${compact ? ' seg-sm' : ''}`} role="radiogroup" aria-label={t('Interface language')}>
      {UI_LANGUAGES.map((l) => <button key={l.code} type="button" role="radio" aria-checked={lang === l.code} lang={l.code} onClick={() => setLang(l.code)} aria-label={l.label}>{compact ? <><span className="lang-long">{l.label}</span><span className="lang-short" aria-hidden>{SHORT[l.code]}</span></> : l.label}</button>)}
    </div>
  );
}
