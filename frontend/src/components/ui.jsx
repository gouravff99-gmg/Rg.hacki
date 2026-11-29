import { Link } from 'react-router-dom';
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  CheckCircle2, AlertCircle, X, Copy, Check, Circle, Eye, UserCheck, Wrench, XCircle, Send,
  Clock, AlertTriangle, TimerOff, BadgeCheck, Hourglass, MinusCircle,
} from 'lucide-react';
import { STATUS, SLA } from '../lib/format.js';

import { t } from '../lib/i18n.jsx';
export function Button({ variant, size, loading, icon: Icon, children, className = '', ...rest }) {
  const cls = ['btn', variant && `btn-${variant}`, size && `btn-${size}`, !children && 'btn-icon', className].filter(Boolean).join(' ');
  return (
    <button type="button" className={cls} disabled={loading || rest.disabled} aria-busy={loading || undefined} {...rest}>
      {loading ? <span className="spin" aria-hidden /> : Icon && <Icon aria-hidden />}
      {children}
    </button>
  );
}

const STATUS_ICON = { submitted: Send, under_review: Eye, assigned: UserCheck, in_progress: Wrench, resolved: CheckCircle2, rejected: XCircle };
export function StatusBadge({ status }) {
  const Icon = STATUS_ICON[status] || Circle;
  return <span className={`badge st-${status}`}><Icon aria-hidden />{t(STATUS[status] || status)}</span>;
}

export function Priority({ value }) {
  return (
    <span className={`prio prio-${value}`} title={t('{p} priority', { p: t(value) })}>
      <span className={`prio-bars prio-${value}`} aria-hidden><i /><i /><i /><i /></span>{t(value)}
    </span>
  );
}

const SLA_ICON = { on_track: Clock, at_risk: AlertTriangle, overdue: TimerOff, met: BadgeCheck, breached: Hourglass, closed: MinusCircle };
export function SlaTag({ state, short }) {
  const Icon = SLA_ICON[state] || Clock;
  const label = short ? { on_track: 'On track', at_risk: 'At risk', overdue: 'Overdue', met: 'Met', breached: 'Late', closed: 'Closed' }[state] : SLA[state];
  return <span className={`sla sla-${state}`}><Icon aria-hidden />{t(label)}</span>;
}

export const DemoBadge = () => <span className="badge badge-demo" title={t('Seeded demonstration record, not a real report')}>{t('Demo')}</span>;

export function Field({ label, hint, error, children, htmlFor }) {
  return (
    <div className={`field${error ? ' invalid' : ''}`}>
      {label && <label htmlFor={htmlFor}>{label}</label>}
      {children}
      {error ? <span className="error" role="alert"><AlertCircle size={13} aria-hidden />{error}</span> : hint && <span className="hint">{hint}</span>}
    </div>
  );
}

export function Skeleton({ h = 16, w = '100%', style }) {
  return <div className="skel" style={{ height: h, width: w, ...style }} aria-hidden />;
}

export function Empty({ icon: Icon, title, children, action }) {
  return (
    <div className="empty">
      {Icon && <div className="ico"><Icon size={22} aria-hidden /></div>}
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

/** Counts a number up from 0 once (ease-out, ~0.9 s). Non-numbers and reduced-motion users get the value immediately. */
export function CountUp({ value }) {
  const [shown, setShown] = useState(typeof value === 'number' ? 0 : value);
  useEffect(() => {
    if (typeof value !== 'number' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { setShown(value); return undefined; }
    let raf; const start = performance.now(), dur = 900;
    const step = (now) => { const p = Math.min(1, (now - start) / dur); setShown(Math.round(value * (1 - (1 - p) ** 3))); if (p < 1) raf = requestAnimationFrame(step); };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return <>{shown}</>;
}

/** A dashboard number; with `to`, the whole tile links to the matching filtered list. */
export function Metric({ icon: Icon, label, value, unit, foot, tone, loading, to }) {
  const Tag = to ? Link : 'div';
  return (
    <Tag to={to} className={`card metric ${tone || ''}${to ? ' metric-link' : ''}`}>
      <div className="label">{Icon && <Icon aria-hidden />}{label}</div>
      {loading ? <Skeleton h={34} w="50%" style={{ marginTop: 10 }} /> : <div className="value"><CountUp value={value} />{unit && <small>{unit}</small>}</div>}
      {foot && <div className="m-foot">{foot}</div>}
    </Tag>
  );
}

export function CopyId({ code }) {
  const [done, setDone] = useState(false);
  const toast = useToast();
  const copy = async (e) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(code);
      setDone(true);
      setTimeout(() => setDone(false), 1600);
    } catch { toast.error(t('Copy failed'), t('Select the ID and copy it manually.')); }
  };
  return (
    <button className={`copy${done ? ' done' : ''}`} onClick={copy} aria-label={`Copy complaint ID ${code}`}>
      {code}{done ? <Check aria-hidden /> : <Copy aria-hidden />}
      <span className="sr-only" aria-live="polite">{done ? 'Copied' : ''}</span>
    </button>
  );
}

/* ---------- Modal: focus trap, Escape, restore focus, animated ---------- */
export function Modal({ open, onClose, title, description, children, footer, wide }) {
  const ref = useRef(null);
  const titleId = useId();
  useEffect(() => {
    if (!open) return undefined;
    const prev = document.activeElement;
    const el = ref.current;
    const focusables = () => [...el.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter((n) => !n.disabled);
    (el.querySelector('[data-autofocus]') || focusables()[1] || el).focus();
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
      if (e.key === 'Tab') {
        const f = focusables();
        if (!f.length) return;
        if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
      }
    };
    document.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = overflow; prev?.focus?.(); };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!open) return null;
  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} className={`modal${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <div className="modal-head">
          <div style={{ flex: 1 }}>
            <h2 id={titleId}>{title}</h2>
            {description && <p>{description}</p>}
          </div>
          <Button variant="ghost" size="sm" icon={X} onClick={onClose} aria-label={t('Close dialog')} />
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

export function Confirm({ open, onClose, onConfirm, title, children, confirmLabel = 'Confirm', danger, loading }) {
  return (
    <Modal open={open} onClose={onClose} title={title} footer={<>
      <Button onClick={onClose}>{t('Cancel')}</Button>
      <Button variant={danger ? 'accent' : 'primary'} loading={loading} onClick={onConfirm} data-autofocus>{confirmLabel}</Button>
    </>}>
      <p className="muted">{children}</p>
    </Modal>
  );
}

/* ---------- Toasts ---------- */
const ToastCtx = createContext(null);
export function ToastProvider({ children }) {
  const [items, setItems] = useState([]);
  const push = useCallback((kind, title, body) => {
    const id = Math.random().toString(36).slice(2);
    setItems((l) => [...l.slice(-3), { id, kind, title, body }]);
    setTimeout(() => setItems((l) => l.filter((it) => it.id !== id)), 4200);
  }, []);
  const api = useRef({ success: (title, b) => push('success', title, b), error: (title, b) => push('error', title, b) }).current;
  return (
    <ToastCtx.Provider value={api}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {items.map((it) => (
          <div key={it.id} className={`toast ${it.kind}`}>
            {it.kind === 'success' ? <CheckCircle2 aria-hidden /> : <AlertCircle aria-hidden />}
            <div><b>{it.title}</b>{it.body && <span>{it.body}</span>}</div>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);
