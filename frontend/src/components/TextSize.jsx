import { useState } from 'react';
import { t } from '../lib/i18n.jsx';

const KEY = 'jansuvidha.text-size';
const SIZES = [['normal', 'A', 'Normal text'], ['large', 'A+', 'Larger text'], ['xlarge', 'A++', 'Largest text']];
const read = () => { try { const v = localStorage.getItem(KEY); return SIZES.some(([k]) => k === v) ? v : 'normal'; } catch { return 'normal'; } };
/** Applies the saved text size before the first render (called from main.jsx), so the page never jumps. */
export const applySavedTextSize = () => { document.documentElement.dataset.textSize = read(); };

/** Text-size control: scales every rem-based size (all text, buttons and fields) by 100 / 112.5 / 125 %. */
export function TextSize() {
  const [size, setSize] = useState(read);
  const choose = (k) => {
    setSize(k);
    document.documentElement.dataset.textSize = k;
    try { localStorage.setItem(KEY, k); } catch { /* private mode: applies for this visit only */ }
  };
  return (
    <div className="text-size" role="group" aria-label={t('Text size')}>
      {SIZES.map(([k, label, title], i) => (
        <button key={k} type="button" aria-pressed={size === k} title={t(title)} aria-label={t(title)} onClick={() => choose(k)} style={{ fontSize: `${0.8 + i * 0.12}rem` }}>{label}</button>
      ))}
    </div>
  );
}
