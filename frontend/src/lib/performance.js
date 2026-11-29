import { useEffect, useRef, useState } from 'react';

// Performance bands: same thresholds as the backend (ranking.js BANDS). Colours are always shown with the band's text label.
export const BAND_STYLE = {
  excellent: { color: '#1b7f3b', label: 'Excellent' },
  good: { color: '#7cc05a', label: 'Good' },
  moderate: { color: '#ef9a1a', label: 'Moderate' }, // amber / orange
  needs_improvement: { color: '#d33a2c', label: 'Needs improvement' }, // red
};
export const NO_DATA = { color: '#b9bcc4', label: 'Insufficient data' };
export const bandStyle = (band) => BAND_STYLE[band] || NO_DATA;

export const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Animated number that counts up to `value` (instant when the user prefers reduced motion). */
export function useCountUp(value, ms = 900) {
  const [shown, setShown] = useState(reducedMotion() ? value : 0);
  const from = useRef(0);
  useEffect(() => {
    if (value === null || value === undefined) return undefined;
    if (reducedMotion()) { setShown(value); return undefined; }
    const start = performance.now(), a = from.current;
    let raf;
    const step = (t) => {
      const k = Math.min(1, (t - start) / ms), e = 1 - (1 - k) ** 3;
      setShown(a + (value - a) * e);
      if (k < 1) raf = requestAnimationFrame(step); else from.current = value;
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, ms]);
  return shown;
}

/** Runs a state change inside a View Transition when supported (smooth re-ordering), otherwise immediately. */
export function withTransition(fn) {
  if (document.startViewTransition && !reducedMotion()) document.startViewTransition(fn);
  else fn();
}

const km = (a, b) => {
  const toR = Math.PI / 180, dLat = (b[0] - a[0]) * toR, dLng = (b[1] - a[1]) * toR;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * toR) * Math.cos(b[0] * toR) * Math.sin(dLng / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};
/** Nearest district to a point, computed in the browser (the location is never sent to the server). */
export function nearestDistrict(districts, lat, lng, maxKm = 120) {
  let best = null;
  for (const d of districts) if (d.centroid) {
    const dist = km([lat, lng], d.centroid);
    if (!best || dist < best.dist) best = { name: d.district_name, dist };
  }
  return best && best.dist <= maxKm ? best.name : null;
}

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-zಀ-೿ऀ-ॿ]/g, '');
/** Search by district name, older spellings (aliases) or state. */
export const matchesDistrict = (d, q) => !q || [d.district_name, d.state, ...(d.aliases || [])].some((x) => norm(x).includes(norm(q)));
