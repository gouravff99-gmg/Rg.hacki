import { useCallback, useEffect, useRef, useState } from 'react';

/* ---------------- Geolocation ---------------- */

export function geoError(err) {
  if (!window.isSecureContext) return 'Location needs a secure connection (HTTPS or localhost). Place the pin on the map instead.';
  if (!('geolocation' in navigator)) return 'This browser does not support location. Place the pin on the map instead.';
  switch (err?.code) {
    case 1: return 'Location permission was denied. Allow it in your browser settings, or place the pin on the map.';
    case 2: return 'Your position is unavailable (GPS/network could not determine it). Place the pin on the map.';
    case 3: return 'Getting your location timed out. Try “Refresh GPS” again, or place the pin on the map.';
    default: return err?.message || 'Could not get your location.';
  }
}

const geoSupported = () => window.isSecureContext && 'geolocation' in navigator;

/** One-shot current position. Auto-locates only when permission was already granted; otherwise waits for an explicit request. */
export function useCurrentPosition({ autoIfGranted = true } = {}) {
  const [state, setState] = useState({ status: 'idle', position: null, error: null, permission: 'unknown' });
  const request = useCallback(() => {
    if (!geoSupported()) { setState((s) => ({ ...s, status: 'error', error: geoError() })); return; }
    setState((s) => ({ ...s, status: 'locating', error: null }));
    navigator.geolocation.getCurrentPosition(
      (p) => setState((s) => ({ ...s, status: 'ok', permission: 'granted', position: { lat: +p.coords.latitude.toFixed(6), lng: +p.coords.longitude.toFixed(6), accuracy: Math.round(p.coords.accuracy), at: p.timestamp } })),
      (e) => setState((s) => ({ ...s, status: 'error', error: geoError(e), permission: e.code === 1 ? 'denied' : s.permission })),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    );
  }, []);
  useEffect(() => {
    if (!geoSupported() || !navigator.permissions?.query) return;
    let alive = true;
    navigator.permissions.query({ name: 'geolocation' }).then((p) => {
      if (!alive) return;
      setState((s) => ({ ...s, permission: p.state }));
      if (autoIfGranted && p.state === 'granted') request();
    }).catch(() => {});
    return () => { alive = false; };
  }, [autoIfGranted, request]);
  return { ...state, request, supported: geoSupported() };
}

/** Continuous tracking via watchPosition. Only starts on explicit start(); always cleared on stop/unmount. */
export function useLiveTracking() {
  const [state, setState] = useState({ tracking: false, simulated: false, position: null, updates: 0, error: null });
  const watchId = useRef(null);
  const timer = useRef(null);
  const stop = useCallback(() => {
    if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current);
    if (timer.current) clearInterval(timer.current);
    watchId.current = null; timer.current = null;
    setState((s) => ({ ...s, tracking: false }));
  }, []);
  const start = useCallback(() => {
    stop();
    if (!geoSupported()) { setState((s) => ({ ...s, error: geoError() })); return; }
    setState({ tracking: true, simulated: false, position: null, updates: 0, error: null });
    watchId.current = navigator.geolocation.watchPosition(
      (p) => setState((s) => ({ ...s, position: { lat: +p.coords.latitude.toFixed(6), lng: +p.coords.longitude.toFixed(6), accuracy: Math.round(p.coords.accuracy), speed: p.coords.speed, at: p.timestamp }, updates: s.updates + 1, error: null })),
      (e) => { setState((s) => ({ ...s, error: geoError(e) })); if (e.code === 1) stop(); },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 },
    );
  }, [stop]);
  /** Presentation-only random walk from a starting point. Every position is flagged simulated. */
  const startSimulated = useCallback((from) => {
    stop();
    let pos = { lat: from.lat, lng: from.lng };
    setState({ tracking: true, simulated: true, position: { ...pos, accuracy: null, at: Date.now() }, updates: 1, error: null });
    timer.current = setInterval(() => {
      pos = { lat: +(pos.lat + (Math.random() - 0.45) * 0.00025).toFixed(6), lng: +(pos.lng + (Math.random() - 0.45) * 0.00025).toFixed(6) };
      setState((s) => ({ ...s, position: { ...pos, accuracy: null, at: Date.now() }, updates: s.updates + 1 }));
    }, 2000);
  }, [stop]);
  useEffect(() => stop, [stop]);
  return { ...state, start, startSimulated, stop, supported: geoSupported() };
}

/* ---------------- Speech recognition ---------------- */

const Recognition = typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null;
export const speechSupported = () => !!Recognition && window.isSecureContext;

/** Browser speech-to-text. onFinal receives each finalized phrase; nothing is submitted automatically. */
export function useSpeech({ lang, onFinal }) {
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState('');
  const [error, setError] = useState('');
  const [errorCode, setErrorCode] = useState('');
  const rec = useRef(null);
  const finals = useRef([]);
  const cb = useRef(onFinal);
  cb.current = onFinal;
  const stop = useCallback(() => { rec.current?.stop(); }, []);
  /** Cancel discards everything recognized in this session. */
  const cancel = useCallback(() => {
    const said = finals.current;
    finals.current = [];
    rec.current?.abort();
    setInterim('');
    return said;
  }, []);
  const start = useCallback(() => {
    if (!speechSupported()) { setError('Voice input is not supported in this browser. Try Chrome or Edge, or type your complaint.'); return; }
    setError(''); setErrorCode(''); setInterim(''); finals.current = [];
    const r = new Recognition();
    r.lang = lang; r.continuous = true; r.interimResults = true;
    r.onresult = (e) => {
      let tmp = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript;
        if (e.results[i].isFinal) { finals.current.push(t.trim()); cb.current(t.trim()); } else tmp += t;
      }
      setInterim(tmp);
    };
    r.onerror = (e) => { setErrorCode(e.error); setError({
      'not-allowed': 'Microphone permission was denied. Allow it in your browser settings, or type your complaint.',
      'service-not-allowed': 'Speech recognition is blocked in this browser.',
      'no-speech': 'No speech was detected. Try again closer to the microphone.',
      'audio-capture': 'No microphone was found.',
      network: 'Speech recognition needs an internet connection in this browser.',
      'language-not-supported': 'This language is not supported for voice input in this browser.',
      aborted: '',
    }[e.error] ?? `Voice input error: ${e.error}`); };
    r.onend = () => { setListening(false); setInterim(''); };
    rec.current = r;
    r.start();
    setListening(true);
  }, [lang]);
  useEffect(() => () => rec.current?.abort(), []);
  return { listening, interim, error, errorCode, start, stop, cancel, supported: speechSupported() };
}

/** Brave exposes webkitSpeechRecognition but has no speech service behind it (recognition fails with "network"). */
export const isBrave = () => typeof navigator !== 'undefined' && !!navigator.brave;
export const recordingSupported = () => typeof window !== 'undefined' && window.isSecureContext && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';
/** First audio format this browser can record (webm/opus in Chrome/Brave/Firefox, mp4 in Safari). */
export function recordingMime() {
  if (typeof MediaRecorder === 'undefined') return null;
  return ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'].find((m) => MediaRecorder.isTypeSupported?.(m)) || '';
}
/** Readable message for getUserMedia / MediaRecorder errors. */
export function micError(e) {
  if (!window.isSecureContext) return 'The microphone needs a secure connection (HTTPS or localhost).';
  return ({
    NotAllowedError: isBrave() ? 'Microphone permission was denied. In Brave, click the lock icon in the address bar → Site settings → Microphone → Allow, then try again.' : 'Microphone permission was denied. Allow it in your browser’s site settings, then try again.',
    SecurityError: 'Microphone access is blocked on this page.',
    NotFoundError: 'No microphone was found.',
    NotReadableError: 'The microphone is in use by another app.',
    AbortError: 'Recording was interrupted.',
  })[e?.name] || `Could not start recording (${e?.message || e}).`;
}

/** Records up to maxSeconds of audio; onDone(blob) receives the recording. */
export function useRecorder({ maxSeconds = 60, onDone }) {
  const [state, setState] = useState('idle'); // idle | recording
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState('');
  const rec = useRef(null), stream = useRef(null), timer = useRef(null), chunks = useRef([]);
  const cb = useRef(onDone); cb.current = onDone;
  const cleanup = () => { clearInterval(timer.current); stream.current?.getTracks().forEach((track) => track.stop()); stream.current = null; };
  const start = useCallback(async () => {
    setError(''); setSeconds(0); chunks.current = [];
    if (!recordingSupported()) { setError(window.isSecureContext ? 'Audio recording is not supported in this browser.' : 'The microphone needs a secure connection (HTTPS or localhost).'); return; }
    try {
      stream.current = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      const mime = recordingMime();
      const r = new MediaRecorder(stream.current, mime ? { mimeType: mime } : undefined);
      r.ondataavailable = (e) => { if (e.data.size) chunks.current.push(e.data); };
      r.onstop = () => { cleanup(); setState('idle'); const blob = new Blob(chunks.current, { type: r.mimeType || mime || 'audio/webm' }); if (blob.size > 1000) cb.current(blob); else setError('The recording was empty. Try again.'); };
      r.onerror = (e) => { setError(micError(e.error)); cleanup(); setState('idle'); };
      r.start(500);
      rec.current = r; setState('recording');
      const started = Date.now();
      timer.current = setInterval(() => { const s = Math.floor((Date.now() - started) / 1000); setSeconds(s); if (s >= maxSeconds) r.stop(); }, 250);
    } catch (e) { cleanup(); setState('idle'); setError(micError(e)); }
  }, [maxSeconds]);
  const stop = useCallback(() => { if (rec.current?.state === 'recording') rec.current.stop(); }, []);
  const cancel = useCallback(() => { if (rec.current) { rec.current.onstop = () => { cleanup(); setState('idle'); }; if (rec.current.state === 'recording') rec.current.stop(); } }, []);
  useEffect(() => () => { cleanup(); }, []);
  return { state, seconds, error, setError, start, stop, cancel, supported: recordingSupported() };
}
