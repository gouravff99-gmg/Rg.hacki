import { useEffect, useRef, useState } from 'react';
import { Camera, RotateCcw, Check, Mic, Square, X, SwitchCamera } from 'lucide-react';
import { Button, Modal } from './ui.jsx';
import { useSpeech, useRecorder, speechSupported, isBrave } from '../lib/device.js';
import { api } from '../lib/api.js';

import { t } from '../lib/i18n.jsx';
/** Live camera capture → JPEG File flagged with civSource = 'camera'. Stops the camera on close. */
export function CameraCapture({ open, onClose, onCapture }) {
  const video = useRef(null);
  const stream = useRef(null);
  const [error, setError] = useState('');
  const [shot, setShot] = useState(null); // { blob, url }
  const [facing, setFacing] = useState('environment');

  const stopStream = () => { stream.current?.getTracks().forEach((track) => track.stop()); stream.current = null; };
  useEffect(() => {
    if (!open || shot) return undefined;
    let cancelled = false;
    setError('');
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setError(t('Camera access needs a secure connection (HTTPS or localhost) and a supported browser. Use “Drop photos” to upload a file instead.'));
      return undefined;
    }
    navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: facing }, width: { ideal: 1920 } }, audio: false })
      .then((s) => {
        if (cancelled) { s.getTracks().forEach((track) => track.stop()); return; }
        stream.current = s;
        if (video.current) { video.current.srcObject = s; video.current.play().catch(() => {}); }
      })
      .catch((e) => setError({
        NotAllowedError: 'Camera permission was denied. Allow it in your browser settings, or upload a photo instead.',
        NotFoundError: 'No camera was found on this device. Upload a photo instead.',
        NotReadableError: 'The camera is being used by another application.',
      }[e.name] || `Could not open the camera: ${e.message}`));
    return () => { cancelled = true; stopStream(); };
  }, [open, shot, facing]);
  useEffect(() => () => { if (shot) URL.revokeObjectURL(shot.url); }, [shot]);

  const close = () => { stopStream(); setShot(null); onClose(); };
  const capture = () => {
    const v = video.current;
    if (!v?.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = v.videoWidth; canvas.height = v.videoHeight;
    canvas.getContext('2d').drawImage(v, 0, 0);
    canvas.toBlob((blob) => { if (blob) { stopStream(); setShot({ blob, url: URL.createObjectURL(blob) }); } }, 'image/jpeg', 0.9);
  };
  const use = () => {
    const file = new File([shot.blob], `live-photo-${new Date().toISOString().replace(/[:.]/g, '-')}.jpg`, { type: 'image/jpeg' });
    file.civSource = 'camera';
    onCapture(file);
    close();
  };

  return (
    <Modal open={open} onClose={close} title={t('Capture live photo')} description={t('Taken directly from your camera. The capture method is recorded; it is not proof of authenticity.')} wide
      footer={shot
        ? <><Button icon={RotateCcw} onClick={() => setShot(null)}>{t('Retake')}</Button><Button variant="primary" icon={Check} onClick={use} data-autofocus>{t('Use this photo')}</Button></>
        : <><Button onClick={close}>{t('Cancel')}</Button><Button icon={SwitchCamera} onClick={() => setFacing((f) => (f === 'environment' ? 'user' : 'environment'))} disabled={!!error}>{t('Switch camera')}</Button><Button variant="primary" icon={Camera} onClick={capture} disabled={!!error} data-autofocus>{t('Capture')}</Button></>}>
      {error ? <div className="notice">{error}</div> : (
        <div className="camera-frame">
          {shot ? <img src={shot.url} alt={t('Captured preview')} /> : <video ref={video} playsInline muted aria-label={t('Camera preview')} />}
        </div>
      )}
    </Modal>
  );
}

/** Microphone button + live transcript. Appends recognized text via onText; never submits anything. */
/**
 * Voice input. Uses the browser's live speech recognition where it works (Chrome, Edge, Safari). Where it does not
 * (Brave ships the API without a speech service; Firefox has none) or it fails, it records audio with MediaRecorder
 * and transcribes it on the server. Recognised text is appended for the citizen to review; nothing is submitted.
 */
export function VoiceInput({ lang, langLabel, onText, onDiscard }) {
  const s = useSpeech({ lang, onFinal: onText });
  const [mode, setMode] = useState(() => (speechSupported() && !isBrave() ? 'live' : 'record'));
  const [busy, setBusy] = useState(false);
  const r = useRecorder({
    maxSeconds: 60,
    onDone: async (blob) => {
      setBusy(true);
      try {
        const fd = new FormData();
        fd.append('audio', blob, 'voice'); fd.append('language', (lang || 'en').slice(0, 2));
        const out = await api.upload('/complaints/transcribe', fd);
        if (out.transcript) onText(out.transcript); else r.setError(t('No speech was recognised. Try again closer to the microphone.'));
      } catch (x) { r.setError(x.message); } finally { setBusy(false); }
    },
  });
  // The live service failed for a reason recording can fix (e.g. Brave's "network" error): switch over.
  useEffect(() => { if (mode === 'live' && s.errorCode && ['network', 'service-not-allowed', 'language-not-supported'].includes(s.errorCode) && r.supported) setMode('record'); }, [s.errorCode]); // eslint-disable-line react-hooks/exhaustive-deps
  if (mode === 'record' && !r.supported) return <span className="small muted">{t('Voice input isn’t available in this browser (try Chrome or Edge).')}</span>;
  if (mode === 'record') {
    return (
      <div className="voice">
        {r.state !== 'recording' ? (
          <Button size="sm" icon={busy ? undefined : Mic} loading={busy} onClick={r.start} disabled={busy}>{busy ? t('Transcribing…') : t('Record voice ({l})', { l: langLabel })}</Button>
        ) : (
          <>
            <span className="rec-dot" aria-hidden /> <span className="small mono" role="status">{t('Recording')} · {String(Math.floor(r.seconds / 60)).padStart(1, '0')}:{String(r.seconds % 60).padStart(2, '0')} / 1:00</span>
            <Button size="sm" icon={Square} onClick={r.stop}>{t('Stop and transcribe')}</Button>
            <Button size="sm" variant="ghost" icon={X} onClick={r.cancel}>{t('Cancel')}</Button>
          </>
        )}
        {isBrave() && r.state === 'idle' && !busy && !r.error && <span className="small muted">{t('Brave: your recording is transcribed on our server, then shown here for you to check.')}</span>}
        {r.error && <span className="small" role="alert" style={{ color: 'var(--critical)' }}>{r.error}</span>}
      </div>
    );
  }
  return (
    <div className="voice">
      {!s.listening ? (
        <Button size="sm" icon={Mic} onClick={s.start}>{t('Speak ({l})', { l: langLabel })}</Button>
      ) : (
        <>
          <span className="rec-dot" aria-hidden /> <span className="small" role="status">{t('Listening in {l}…', { l: langLabel })}</span>
          <Button size="sm" icon={Square} onClick={s.stop}>{t('Stop')}</Button>
          <Button size="sm" variant="ghost" icon={X} onClick={() => onDiscard(s.cancel())}>{t('Cancel')}</Button>
        </>
      )}
      {s.interim && <span className="small muted interim">“{s.interim}”</span>}
      {s.error && <span className="small" role="alert" style={{ color: 'var(--critical)' }}>{s.error}</span>}
      {r.supported && !s.listening && <Button size="sm" variant="ghost" onClick={() => setMode('record')}>{t('Record instead')}</Button>}
    </div>
  );
}
