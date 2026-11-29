import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Check, LocateFixed, ArrowRight, Info, MapPin, Sparkles, PencilLine, RefreshCw, Users, AlertTriangle, ListChecks, Building2, Crosshair, X, ScanSearch, Navigation,
  CircleCheck, CircleDashed, BrainCircuit, CircleAlert, Loader2, MinusCircle,
} from 'lucide-react';
import { resizeImage } from '../lib/image.js';
import { useAuth } from '../lib/auth.jsx';
import { api } from '../lib/api.js';
import { useCurrentPosition } from '../lib/device.js';
import { Button, Field, CopyId, useToast, Priority, StatusBadge, Modal } from '../components/ui.jsx';
import { FileDrop, appendFiles } from '../components/Complaints.jsx';
import { LocationPicker } from '../components/MapView.jsx';
import { VoiceInput } from '../components/Capture.jsx';
import { AiAnalysis } from '../components/AiAnalysis.jsx';

import { t } from '../lib/i18n.jsx';
const EMPTY = { title: '', description: '', category_id: '', address: '', district_id: '' };
const EMPTY_LOC = { locality: '', town: '', taluk: '', state: '', pincode: '', landmark: '' };
const SEVERITY = [['low', 'Low — small, road still easy to use'], ['moderate', 'Moderate — vehicles slow down'], ['high', 'High — vehicles swerve or stop'], ['not_assessable', 'Not sure']];
const QUALITY_LABEL = { blurry: 'blurry', too_dark: 'too dark', too_far: 'taken from too far', obstructed: 'damage hidden or blocked', low_resolution: 'low resolution', not_a_road: 'does not show a road' };
const fmtCoord = (p) => `${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}`;

/** Appends a recognised phrase to text; removes discarded phrases from the end on cancel. */
const appendPhrase = (text, phrase) => (text.trim() ? `${text.trimEnd()} ${phrase}` : phrase);
const removePhrases = (text, phrases) => phrases.reduceRight((acc, p) => { const i = acc.lastIndexOf(p); return i < 0 ? acc : (acc.slice(0, i) + acc.slice(i + p.length)).replace(/\s+$/, ''); }, text);

/** A field the AI filled (or could not fill). Missing values are highlighted instead of guessed. */
function AiField({ label, filled, missingText = 'Not found — please add if you know it', children, htmlFor }) {
  return (
    <div className={`ai-field${filled ? '' : ' needs-check'}`}>
      <div className="row" style={{ gap: 6 }}>
        <label className="label" htmlFor={htmlFor} style={{ margin: 0 }}>{label}</label>
        {filled ? <span className="badge badge-outline ai-tag">{t('AI-filled · check')}</span> : <span className="badge badge-warn ai-tag">{missingText}</span>}
      </div>
      {children}
    </div>
  );
}

function LocationSection({ address, setAddress, addressError, pin, setPin, loc, setLoc, districtId, setDistrictId, districts }) {
  const gps = useCurrentPosition();
  const toast = useToast();
  const [geo, setGeo] = useState({ status: 'idle' }); // reverse-geocoding state
  const [wantDetect, setWantDetect] = useState(false);
  const lookup = async (p) => {
    setGeo({ status: 'loading' });
    try {
      const r = await api.post('/complaints/geocode', { lat: p.lat, lng: p.lng });
      setGeo({ status: 'ok', ...r });
      // Only fields the geocoder actually returned are filled; nothing is invented. Everything stays editable.
      setLoc((l) => ({ ...l, locality: r.locality || l.locality, town: r.town || l.town, taluk: r.taluk || l.taluk, state: r.state || l.state, pincode: r.postcode && /^\d{6}$/.test(r.postcode) ? r.postcode : l.pincode }));
      if (r.district_id) setDistrictId(String(r.district_id));
      if (!address.trim()) setAddress([r.road, r.locality || r.town].filter(Boolean).join(', ') || r.label || '');
    } catch (x) { setGeo({ status: 'error', error: x.message }); toast.error(t('Could not look up the place'), x.message); }
  };
  const detect = () => {
    const p = pin || gps.position;
    if (p) lookup(p); else { setWantDetect(true); gps.request(); }
  };
  useEffect(() => { if (wantDetect && gps.position) { setWantDetect(false); lookup(gps.position); } }, [wantDetect, gps.position]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (wantDetect && gps.status === 'error') setWantDetect(false); }, [wantDetect, gps.status]);
  // GPS becomes the default complaint location, unless the citizen has placed the pin manually.
  useEffect(() => {
    if (gps.position && (!pin || pin.source === 'gps')) setPin({ ...gps.position, source: 'gps' });
  }, [gps.position]); // eslint-disable-line react-hooks/exhaustive-deps
  const districtName = districts?.find((d) => String(d.id) === String(districtId))?.name;
  const summary = [loc.locality || loc.town, districtName, loc.state].filter(Boolean).join(', ');
  const set = (k) => ({ id: `loc-${k}`, value: loc[k], onChange: (e) => setLoc({ ...loc, [k]: e.target.value }) });
  return (
    <section className="card card-pad stack">
      <div className="row wrap">
        <div className="eyebrow">{t('Where is it?')}</div><span className="spacer" />
        <Button variant="primary" icon={Navigation} loading={geo.status === 'loading' || (wantDetect && gps.status === 'locating')} onClick={detect} disabled={!gps.supported && !pin}>{t('Detect my location')}</Button>
      </div>
      {summary && <div className="loc-summary"><MapPin size={16} aria-hidden /><b>{summary}</b>{geo.status === 'ok' && <span className="small muted">{t('· detected via OpenStreetMap, please check')}</span>}</div>}
      {geo.status === 'ok' && !geo.district_id && <div className="notice info"><Info aria-hidden /><span>{t('The district could not be determined from this location. Please choose it below.')}</span></div>}
      {geo.status === 'error' && <div className="notice"><AlertTriangle aria-hidden /><span>{geo.error} <Button size="sm" variant="ghost" icon={RefreshCw} onClick={detect}>{t('Try again')}</Button></span></div>}
      <div className="geo-status" role="status">
        <Crosshair size={16} aria-hidden />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="small" style={{ fontWeight: 600 }}>{t('Your current location (GPS)')}</div>
          {gps.status === 'ok' && <div className="small mono">{fmtCoord(gps.position)} <span className="muted">· ±{gps.position.accuracy} m</span></div>}
          {gps.status === 'ok' && gps.position.accuracy > 100 && <div className="small" style={{ color: 'var(--warn)' }}>GPS accuracy is low (±{gps.position.accuracy} m). Move the pin on the map to the exact spot.</div>}
          {gps.status === 'locating' && <div className="small muted">{t('Locating… your browser may ask for permission.')}</div>}
          {gps.status === 'error' && <div className="small" style={{ color: 'var(--critical)' }}>{gps.error} You can place the pin on the map and type the address instead.</div>}
          {gps.status === 'idle' && <div className="small muted">{gps.supported ? 'Allow location access to use your current position as the complaint location. Nothing is tracked.' : 'Location is unavailable here (needs HTTPS or localhost). Place the pin on the map.'}</div>}
        </div>
        {gps.supported && <Button size="sm" icon={gps.status === 'ok' ? RefreshCw : LocateFixed} loading={gps.status === 'locating'} onClick={gps.request}>{gps.status === 'ok' ? 'Refresh GPS' : 'Use my current location'}</Button>}
      </div>
      <LocationPicker value={pin} onChange={setPin} gps={gps.position} />
      <div className="row wrap small">
        <MapPin size={14} aria-hidden style={{ color: 'var(--accent)' }} />
        {pin ? <span><b>{t('Complaint location:')}</b> <span className="mono">{fmtCoord(pin)}</span> · {pin.source === 'gps' ? 'from your current GPS position' : 'set manually on the map'}</span>
          : <span className="muted">{t('No complaint pin yet. Click the map to place one (optional, but it helps routing and duplicate detection).')}</span>}
        <span className="spacer" />
        {pin?.source === 'manual' && gps.position && <Button size="sm" variant="ghost" icon={LocateFixed} onClick={() => setPin({ ...gps.position, source: 'gps' })}>{t('Move pin to my GPS')}</Button>}
        {pin && <Button size="sm" variant="ghost" icon={X} onClick={() => setPin(null)}>{t('Clear pin')}</Button>}
      </div>
      <Field label={t('Street / exact location')} htmlFor="address" error={addressError}>
        <input id="address" className="input" placeholder={t('e.g. 1st Main Road, in front of the bus stand')} maxLength={240} value={address} onChange={(e) => setAddress(e.target.value)} />
      </Field>
      <div className="loc-grid">
        <Field label={t('Landmark')} htmlFor="loc-landmark"><input className="input" maxLength={160} placeholder={t('e.g. opposite the temple')} {...set('landmark')} /></Field>
        <Field label={t('Locality / area')} htmlFor="loc-locality"><input className="input" maxLength={120} {...set('locality')} /></Field>
        <Field label={t('Village / town / city')} htmlFor="loc-town"><input className="input" maxLength={120} {...set('town')} /></Field>
        <Field label={t('Taluk')} htmlFor="loc-taluk"><input className="input" maxLength={120} {...set('taluk')} /></Field>
        <Field label={t('District')} htmlFor="loc-district">
          <select id="loc-district" className="select" value={districtId} onChange={(e) => setDistrictId(e.target.value)}>
            <option value="">{t('Not sure')}</option>
            {districts?.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        </Field>
        <Field label={t('State')} htmlFor="loc-state"><input className="input" maxLength={80} {...set('state')} /></Field>
        <Field label={t('PIN code')} htmlFor="loc-pincode" error={loc.pincode && !/^\d{6}$/.test(loc.pincode) ? 'PIN code has 6 digits' : undefined}><input className="input" inputMode="numeric" maxLength={6} {...set('pincode')} /></Field>
      </div>
    </section>
  );
}

function PhotoAnalysis({ files, meta, analysis, run, damage, setDamage }) {
  const photo = files.find((f) => f.type.startsWith('image/'));
  const r = analysis.result;
  return (
    <div className="analysis stack-sm">
      <div className="row wrap">
        <b className="small"><ScanSearch size={14} aria-hidden style={{ verticalAlign: -2 }} /> {t('Photo check')}</b>
        <span className="spacer" />
        {meta?.image_analysis
          ? <Button size="sm" icon={ScanSearch} loading={analysis.status === 'loading'} disabled={!photo} onClick={() => run(photo)}>{analysis.status === 'ok' ? 'Check again' : 'Check photo with AI'}</Button>
          : <span className="small muted">{t('Automatic photo checking is not available right now; choose the damage type yourself.')}</span>}
      </div>
      {!photo && meta?.image_analysis && <span className="small muted">{t('Attach or take a photo. A close-up of the damaged spot works best.')}</span>}
      {analysis.status === 'loading' && <div className="small muted" role="status"><Loader2 size={14} className="spin" aria-hidden /> {t('Looking at your photo…')}</div>}
      {analysis.status === 'error' && <div className="notice"><AlertTriangle aria-hidden /><span>{analysis.error} <Button size="sm" variant="ghost" icon={RefreshCw} onClick={() => run(photo)}>{t('Retry')}</Button></span></div>}
      {analysis.status === 'ok' && r.needs_better_photo && (
        <div className="notice"><AlertTriangle aria-hidden /><div>
          <b>{r.low_confidence ? 'The AI is not sure about this photo.' : 'This photo is hard to analyse.'}</b>
          {r.quality_issues?.length > 0 && <div className="small">Problem: {r.quality_issues.map((q) => QUALITY_LABEL[q] || q).join(', ')}.</div>}
          <div className="small">{t('Please take a clearer, closer photo of the damaged spot: remove this photo above, add another, then press “Check again”. You can also choose the damage type yourself.')}</div>
        </div></div>
      )}
      {analysis.status === 'ok' && (
        <div className="analysis-result">
          <div className="row wrap"><span className="small muted">{t('AI suggestion:')}</span><b>{r.label}</b>
            <span className="spacer" /><span className="badge badge-outline">{analysis.engine === 'claude' ? 'Claude (backup)' : 'Gemini'}{analysis.cached ? ' · same photo as before' : ''}</span></div>
          <div className="conf-row small"><span>{t('How sure:')}</span><span className="conf-bar" aria-hidden><i style={{ width: `${Math.round(r.confidence * 100)}%` }} /></span><span>{r.confidence >= 0.75 ? 'fairly sure' : r.confidence >= 0.5 ? 'somewhat sure' : 'not sure'} ({Math.round(r.confidence * 100)}%)</span></div>
          <p className="small">{r.explanation}</p>
          <dl className="kv small" style={{ margin: 0 }}>
            <dt>{t('Visible severity')}</dt><dd>{r.severity === 'not_assessable' ? 'Cannot tell from this photo' : r.severity}{r.severity_basis ? <span className="muted"> — {r.severity_basis}</span> : null}</dd>
            {r.safety_risk && <><dt>{t('Safety risk')}</dt><dd>{r.safety_risk === 'not_assessable' ? 'Cannot tell from this photo' : r.safety_risk}{r.safety_risk_reason ? <span className="muted"> — {r.safety_risk_reason}</span> : null}</dd></>}
          </dl>
          {['normal_road', 'unknown'].includes(r.damage_category) && <div className="notice info"><Info aria-hidden /><span>{t('No road damage was recognised in this photo. If you can see damage, choose the type below.')}</span></div>}
          <p className="small muted">{t('An AI estimate from one photo, not an engineering inspection. It cannot measure size, and does not prove the location, road ownership or cause.')}</p>
          {analysis.references?.length > 0 && (
            <div className="stack-sm">
              <span className="small"><b>{t('Similar labelled examples')}</b> <span className="badge badge-demo">{t('Demo · RDD2022')}</span></span>
              <div className="ref-strip">{analysis.references.map((x) => (
                <figure key={x.id}>{x.has_image && <img src={`/api/dataset/examples/${x.id}/image`} alt="" loading="lazy" />}<figcaption>{x.text.split('.')[0]}</figcaption></figure>
              ))}</div>
            </div>
          )}
        </div>
      )}
      <label className="small row">Damage type:
        <select className="select select-sm" style={{ width: 'auto' }} value={damage} onChange={(e) => setDamage(e.target.value)} aria-label={t('Damage type')}>
          <option value="">{t('Not a road problem / skip')}</option>
          {meta?.damage_categories.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}
        </select>
        {analysis.status === 'ok' && damage && damage !== r.damage_category && <span className="muted">{t('(you changed the AI answer)')}</span>}
      </label>
    </div>
  );
}

function SimilarReports({ items, onConfirmed }) {
  const toast = useToast();
  const [busy, setBusy] = useState(null);
  if (!items?.length) return null;
  const confirm = async (c) => {
    setBusy(c.code);
    try { const r = await api.post(`/complaints/${c.code}/confirm`, {}); onConfirmed(c.code, r.confirmations); toast.success(t('Thank you'), `You confirmed ${c.code} is still unresolved.`); }
    catch (x) { toast.error(t('Could not confirm'), x.message); } finally { setBusy(null); }
  };
  return (
    <section className="card card-pad stack-sm">
      <div className="row"><Users size={16} aria-hidden /><b>{t('Similar open reports nearby')}</b></div>
      <p className="small muted">{t('If one of these is the same problem, confirming it adds pressure on the existing complaint. You can still submit your own report.')}</p>
      {items.map((c) => (
        <div key={c.code} className="dup">
          <div className="row wrap"><span className="code-pill">{c.code}</span><StatusBadge status={c.status} /><span className="spacer" /><span className="small muted">{Math.round(c.score * 100)}% match</span></div>
          <div className="small" style={{ fontWeight: 600 }}>{c.title}</div>
          <div className="small muted">{c.reasons.join(' · ')}</div>
          <div className="row">
            <span className="small muted">{c.confirmations} citizen{c.confirmations === 1 ? '' : 's'} confirmed</span>
            <span className="spacer" />
            {c.mine ? <span className="small muted">{t('Your own report')}</span>
              : c.confirmed_by_me ? <span className="small" style={{ color: 'var(--good)' }}>{t('You confirmed this')}</span>
                : <Button size="sm" icon={Users} loading={busy === c.code} onClick={() => confirm(c)}>{t('Still broken')}</Button>}
          </div>
        </div>
      ))}
    </section>
  );
}

const STEP_ICON = { pending: CircleDashed, working: Loader2, done: CircleCheck, warn: CircleAlert, skip: MinusCircle, error: CircleAlert };
/** Plain-language progress: each step shows what actually happened, never a simulated stage. */
function Steps({ steps }) {
  return (
    <ol className="ai-steps" aria-live="polite">
      {steps.map((s) => { const I = STEP_ICON[s.state]; return <li key={s.key} className={`st-${s.state}`}><I size={16} aria-hidden className={s.state === 'working' ? 'spin' : ''} /><div><b>{s.label}</b>{s.detail && <div className="small muted">{s.detail}</div>}</div></li>; })}
    </ol>
  );
}

function stepsFrom({ analysis, photo, drafting, ai }) {
  const photoStep = !photo ? { state: 'skip', detail: 'No photo attached' }
    : analysis.status === 'loading' ? { state: 'working', detail: 'Looking at your photo…' }
      : analysis.status === 'ok' ? { state: analysis.result.needs_better_photo ? 'warn' : 'done', detail: analysis.result.needs_better_photo ? 'Photo is unclear — a better photo would help' : `Looks like: ${analysis.result.label}` }
        : analysis.status === 'error' ? { state: 'error', detail: 'Could not check the photo — you can still continue' } : { state: 'pending', detail: 'Will check your photo' };
  const a = ai?.analysis;
  const working = drafting ? { state: 'working' } : null;
  const understand = working ? { ...working, detail: 'Reading your description…' } : !a ? { state: 'pending' }
    : { state: a.engine === 'local' ? 'warn' : 'done', detail: a.engine === 'gemini' ? 'Understood by the AI assistant' : a.engine === 'claude' ? 'Understood by the backup AI assistant' : 'AI unavailable — basic rules were used; please check every field' };
  const guide = working ? { ...working, detail: 'Searching road-maintenance guidelines…' } : !a ? { state: 'pending' }
    : a.guidance?.status === 'GROUNDED' ? { state: 'done', detail: `Found guidance in ${[...new Set(a.guidance.sources.map((x) => x.document_title.split(' - ')[0]))].join(', ')}` }
      : a.rag?.retrieval_status === 'UNAVAILABLE' ? { state: 'warn', detail: 'Guidelines are not available right now' } : { state: 'skip', detail: 'No matching guidance in the documents' };
  const dept = working ? { ...working, detail: 'Applying department rules…' } : !a ? { state: 'pending' }
    : a.rules.jurisdiction.department_name ? { state: 'done', detail: `Suggested: ${a.rules.jurisdiction.department_name}` } : { state: 'warn', detail: 'Needs your help: who maintains this road?' };
  return [
    { key: 'photo', label: 'Photo check', ...photoStep },
    { key: 'understand', label: 'Understanding your complaint', ...understand },
    { key: 'guide', label: 'Road-maintenance guidance', ...guide },
    { key: 'dept', label: 'Department recommendation', ...dept },
  ];
}

export default function NewComplaint() {
  const { user, meta } = useAuth();
  const toast = useToast();
  const [mode, setMode] = useState('assist');
  const [lang, setLang] = useState(user.preferred_language || 'en');
  const [text, setText] = useState('');
  const [form, setForm] = useState(EMPTY);
  const [loc, setLoc] = useState(EMPTY_LOC);
  const [pin, setPin] = useState(null);
  const [files, setFiles] = useState([]);
  const [errs, setErrs] = useState({});
  const [busy, setBusy] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [draftError, setDraftError] = useState(null);
  const [progress, setProgress] = useState(0);
  const [done, setDone] = useState(null);
  const [ai, setAi] = useState(null); // { engine, notice, draft, analysis, draft_id }
  const [edit, setEdit] = useState(null); // citizen-editable copy of the AI draft
  const [refine, setRefine] = useState('');
  const [similar, setSimilar] = useState([]);
  const [analysis, setAnalysis] = useState({ status: 'idle' });
  const [damage, setDamage] = useState('');
  const [severity, setSeverity] = useState('');
  const [safety, setSafety] = useState('');
  const [deptId, setDeptId] = useState('');
  const [deptState, setDeptState] = useState('confirm'); // 'confirm' | 'wrong'
  const [deptNote, setDeptNote] = useState('');
  const [roadType, setRoadType] = useState('unknown');
  const [rulesBusy, setRulesBusy] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const language = meta?.languages.find((l) => l.code === lang) || { code: 'en', label: 'English', native: 'English', speech: 'en-IN' };
  const photo = files.find((f) => f.type.startsWith('image/'));

  const loadSimilar = (d) => api.post('/complaints/similar', { title: d.title, description: d.description, category_id: d.category_id, lat: pin?.lat, lng: pin?.lng })
    .then(setSimilar).catch(() => setSimilar([]));

  /** Photo analysis; returns the result so "Understand" can chain it. Same photo is answered from the server cache. */
  const analysePhoto = async (p) => {
    if (!p) return null;
    setAnalysis({ status: 'loading' });
    try {
      const { file, width, height } = await resizeImage(p);
      const fd = new FormData();
      fd.append('image', file); fd.append('width', width); fd.append('height', height);
      const r = await api.upload('/complaints/analyze-image', fd);
      const next = { status: 'ok', ...r };
      setAnalysis(next);
      if (!['normal_road', 'unknown'].includes(r.result.damage_category)) setDamage(r.result.damage_category);
      if (r.result.severity) setSeverity(r.result.severity);
      if (r.result.safety_risk && !['none', 'not_assessable'].includes(r.result.safety_risk)) setSafety((s) => s || `${r.result.safety_risk} — ${r.result.safety_risk_reason}`);
      return next;
    } catch (x) { setAnalysis({ status: 'error', error: x.message }); return null; }
  };

  const understand = async (feedback) => {
    if (text.trim().length < 10) { setErrs({ text: 'Describe the problem in at least 10 characters' }); return; }
    setErrs({}); setBusy(true); setDraftError(null);
    try {
      // The photo is checked first (once) so its findings feed the description analysis.
      let a = analysis;
      if (photo && analysis.status === 'idle' && meta?.image_analysis) a = (await analysePhoto(photo)) || { status: 'error' };
      setDrafting(true);
      const aiDamage = a.status === 'ok' ? a.result.damage_category : null;
      const r = await api.post('/complaints/draft', { text: text.trim(), language: lang, address: form.address.trim() || undefined, hasPin: !!pin, road_type: roadType,
        analysis_id: a.status === 'ok' ? a.analysis_id : undefined, photo_attached: !!photo,
        // only a damage type the citizen picked themselves; the AI's own photo verdict is read server-side by analysis_id
        image: damage && damage !== aiDamage ? { damage_category: damage } : undefined, ...(feedback ? { previous: ai.draft, feedback } : {}) });
      setAi(r); setRefine('');
      setEdit({ title: r.draft.title, description: r.draft.description, category_id: String(r.draft.category_id) });
      setDeptId(r.draft.department_id ? String(r.draft.department_id) : 'admin'); setDeptState('confirm'); setDeptNote('');
      if (!damage && r.draft.damage_category) setDamage(r.draft.damage_category);
      const rs = r.analysis?.rules?.safety_risk;
      if (rs?.reported_by_citizen?.length) setSafety((s) => s || `Reported: ${rs.reported_by_citizen.join(', ')}`);
      setForm((f) => ({ ...f, address: f.address || r.draft.location_text || '', district_id: f.district_id || (r.draft.district_id ? String(r.draft.district_id) : '') }));
      loadSimilar(r.draft);
    } catch (x) { setDraftError(x.message); }
    finally { setBusy(false); setDrafting(false); }
  };

  /** Road type / damage type changed in review: re-run only the department rules (no new AI call). */
  const recheckRules = async (next) => {
    if (!ai?.draft_id) return;
    setRulesBusy(true);
    try {
      const r = await api.post(`/complaints/draft/${ai.draft_id}/rules`, { road_type: next.roadType ?? roadType, damage_category: (next.damage ?? damage) || null });
      setAi((cur) => ({ ...cur, analysis: r.analysis, draft: { ...cur.draft, ...r.draft } }));
      setDeptId(r.draft.department_id ? String(r.draft.department_id) : 'admin'); setDeptState('confirm');
      setEdit((e) => ({ ...e, category_id: String(r.draft.category_id) }));
    } catch (x) { toast.error(t('Could not update the recommendation'), x.message); }
    finally { setRulesBusy(false); }
  };

  const send = async (fields, extra) => {
    const fd = new FormData();
    const all = { ...fields, ...extra, ...loc, district_id: form.district_id, severity: severity || undefined, safety_risk: safety || undefined };
    for (const [k, v] of Object.entries(all)) if (v !== undefined && v !== null && v !== '') fd.append(k, typeof v === 'string' ? v.trim() : v);
    if (pin) { fd.append('lat', pin.lat); fd.append('lng', pin.lng); }
    appendFiles(fd, files);
    setBusy(true); setProgress(0);
    try {
      setDone(await api.upload('/complaints', fd, setProgress));
      setConfirmOpen(false);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (x) {
      setConfirmOpen(false);
      if (x.details?.field) setErrs({ [x.details.field]: x.message });
      toast.error(t('Submission failed'), `${x.message}${x.status === 0 || x.status >= 500 ? ' Your details and photos are kept — press submit again.' : ''}`);
    } finally { setBusy(false); }
  };

  const validateAssist = () => {
    const e = {};
    if (!edit || edit.title.trim().length < 8) e.title = 'Give a short, specific title (at least 8 characters)';
    if (!edit || edit.description.trim().length < 20) e.description = 'Describe the issue in at least 20 characters';
    if (form.address.trim().length < 3) e.address = 'Add a street, landmark or area';
    if (loc.pincode && !/^\d{6}$/.test(loc.pincode)) e.pincode = 'PIN code has 6 digits';
    if (deptState === 'wrong' && deptNote.trim().length < 3) e.dept = 'Tell us briefly why the department looks wrong (or choose another one)';
    setErrs(e);
    return !Object.keys(e).length;
  };

  const confirmAndSubmit = () => {
    const d = ai.draft;
    const disputed = deptState === 'wrong';
    send({ title: edit.title, description: edit.description, category_id: edit.category_id, address: form.address }, {
      ai_assisted: 'true', original_text: text.trim(), input_language: lang, suggested_priority: d.priority,
      suggested_department_id: deptId !== 'admin' ? deptId : undefined, damage_category: damage || undefined,
      place: loc.locality || loc.town || undefined, road_type: roadType, draft_id: ai.draft_id,
      department_feedback: disputed ? `Suggested "${d.department_name || 'none'}" looks wrong${deptId !== 'admin' ? `; citizen suggests ${deptName(deptId)}` : ''}: ${deptNote.trim()}` : undefined,
    });
  };

  const toManualForm = () => {
    setForm((f) => ({ ...f, title: edit.title, description: edit.description, category_id: edit.category_id }));
    setMode('form');
  };

  const submitForm = (ev) => {
    ev.preventDefault();
    const e = {};
    if (form.title.trim().length < 8) e.title = 'Give a short, specific title (at least 8 characters)';
    if (form.description.trim().length < 20) e.description = 'Describe the issue in at least 20 characters';
    if (!form.category_id) e.category_id = 'Choose the category that fits best';
    if (form.address.trim().length < 3) e.address = 'Enter a street, landmark or area';
    if (loc.pincode && !/^\d{6}$/.test(loc.pincode)) e.pincode = 'PIN code has 6 digits';
    setErrs(e);
    if (Object.keys(e).length) { document.getElementById(Object.keys(e)[0])?.focus(); return; }
    const extra = { damage_category: damage || undefined, place: loc.locality || loc.town || undefined, road_type: roadType };
    send({ ...form, ...extra }, ai ? { ai_assisted: 'true', original_text: text.trim(), input_language: lang, suggested_priority: ai.draft.priority, draft_id: ai.draft_id } : { input_language: lang });
  };

  const reset = () => {
    setDone(null); setForm(EMPTY); setLoc(EMPTY_LOC); setRoadType('unknown'); setFiles([]); setPin(null); setText(''); setAi(null); setEdit(null); setSimilar([]);
    setMode('assist'); setAnalysis({ status: 'idle' }); setDamage(''); setSeverity(''); setSafety(''); setDeptState('confirm'); setDeptNote(''); setDraftError(null);
  };

  if (done) {
    return (
      <div className="card card-pad" style={{ maxWidth: 620, margin: '24px auto', textAlign: 'center' }}>
        <div className="stack" style={{ justifyItems: 'center' }}>
          <div className="success-mark"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M5 12.5l4.5 4.5L19 7.5" /></svg></div>
          <div className="eyebrow">{t('Complaint received')}</div>
          <h1 className="display" style={{ fontSize: '2.375rem' }}>{t('Thank you. Your report is on record.')}</h1>
          <p className="muted">{t('Keep this reference. You will be notified at each step.')}</p>
          <div className="big-code">{done.code}</div>
          <CopyId code={done.code} />
          {done.duplicates > 0 && <div className="notice info"><Info aria-hidden /><span>{t('A similar complaint may already exist nearby. An administrator will review it; your report stays open either way.')}</span></div>}
          <div className="row wrap" style={{ justifyContent: 'center', marginTop: 8 }}>
            <Link to={`/app/complaints/${done.code}`} className="btn btn-primary">{t('Track this complaint')} <ArrowRight className="nudge" aria-hidden /></Link>
            <Button onClick={reset}>{t('Report another')}</Button>
          </div>
        </div>
      </div>
    );
  }

  const bind = (k) => ({ id: k, value: form[k], onChange: (e) => { setForm({ ...form, [k]: e.target.value }); if (errs[k]) setErrs({ ...errs, [k]: undefined }); } });
  const selectedCat = meta?.categories.find((c) => String(c.id) === form.category_id);
  const d = ai?.draft;
  const deptName = (id) => meta?.departments.find((x) => String(x.id) === String(id))?.name;

  const roadPicker = (onChange) => (
    <label className="row wrap small" style={{ gap: 8 }}>
      <select className="select select-sm" style={{ width: 'auto' }} value={roadType} onChange={(e) => { setRoadType(e.target.value); onChange?.(e.target.value); }} aria-label={t('Type of road')}>
        {meta?.road_types?.map((x) => <option key={x.key} value={x.key}>{x.key === 'unknown' ? 'Not sure' : x.label}</option>)}
      </select>
      <span className="muted">{t('Decides which department maintains it. “Not sure” is fine: an official will confirm.')}</span>
    </label>
  );
  const severityPicker = (
    <select id="severity" className="select select-sm" style={{ width: 'auto' }} value={severity} onChange={(e) => setSeverity(e.target.value)}>
      <option value="">{t('Not specified')}</option>
      {SEVERITY.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
    </select>
  );
  const languagePicker = (
    <div className="seg" role="radiogroup" aria-label={t('Complaint language')}>
      {meta?.languages.map((l) => <button key={l.code} type="button" role="radio" aria-checked={lang === l.code} onClick={() => setLang(l.code)}>{l.native}</button>)}
    </div>
  );
  const showSteps = mode === 'assist' && (busy || ai || draftError);

  return (
    <div>
      <div className="page-head">
        <div><h1>{t('Report a road or civic issue')}</h1><p>{t('Let the assistant fill the form from your words and photo, or fill it yourself.')}</p></div>
        <span className="spacer" />
        <div className="seg" role="tablist" aria-label={t('Reporting mode')}>
          <button type="button" role="tab" aria-selected={mode === 'assist'} onClick={() => setMode('assist')}><BrainCircuit size={14} aria-hidden /> {t('AI-assisted')}</button>
          <button type="button" role="tab" aria-selected={mode === 'form'} onClick={() => setMode('form')}><PencilLine size={14} aria-hidden /> {t('Manual form')}</button>
        </div>
      </div>
      <div className="detail-grid">
        <div className="stack">
          {mode === 'assist' && !d && (
            <section className="card card-pad stack">
              <div className="row wrap"><div className="eyebrow">{t('1 · Describe the problem in your words')}</div><span className="spacer" />{languagePicker}</div>
              <Field label={`Your description (${language.label})`} htmlFor="text" error={errs.text} hint={t('What is wrong, where, since when, and who is affected. You can type or speak.')}>
                <textarea id="text" className="textarea" rows={6} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)}
                  placeholder={lang === 'kn' ? 'ಉದಾ: ನಮ್ಮ ರಸ್ತೆಯಲ್ಲಿ ದೊಡ್ಡ ಗುಂಡಿ ಇದೆ…' : lang === 'hi' ? 'उदा: हमारी सड़क पर बड़ा गड्ढा है…' : 'e.g. There is a big pothole on 1st Main near the bus stop since last week…'} />
              </Field>
              <VoiceInput lang={language.speech} langLabel={language.label} onText={(p) => setText((cur) => appendPhrase(cur, p))} onDiscard={(ps) => setText((cur) => removePhrases(cur, ps))} />
              <div className="stack-sm"><span className="label">{t('Type of road (if you know)')}</span>{roadPicker()}</div>
              <p className="small muted">{t('Add a photo and your location below, then press “Fill the form for me”. The assistant only suggests; you can change everything before you submit.')}</p>
            </section>
          )}

          {showSteps && (
            <section className="card card-pad stack-sm">
              <div className="eyebrow">{t('AI progress')}</div>
              <Steps steps={stepsFrom({ analysis, photo, drafting, ai })} />
              {draftError && <div className="notice"><AlertTriangle aria-hidden /><span>{draftError} <Button size="sm" variant="ghost" icon={RefreshCw} onClick={() => understand()}>{t('Try again')}</Button> {t('or')} <Button size="sm" variant="ghost" icon={PencilLine} onClick={() => setMode('form')}>{t('use the manual form')}</Button></span></div>}
            </section>
          )}

          {mode === 'assist' && d && edit && (
            <section className="card card-pad stack review">
              <div className="row wrap">
                <h2 style={{ fontSize: '1.3438rem' }}>{t('2 · Check the details the assistant filled in')}</h2>
                <span className="spacer" />
                <span className="badge badge-outline">{ai.engine === 'gemini' ? 'AI assistant' : ai.engine === 'claude' ? 'Backup AI assistant' : 'Basic rules (AI unavailable)'}</span>
              </div>
              {ai.notice && <div className="notice"><AlertTriangle aria-hidden /><span>{ai.notice}</span></div>}
              <p className="small muted">{t('Fields marked')} <span className="badge badge-warn ai-tag">{t('Not found')}</span> {t('could not be worked out — the assistant leaves them empty instead of guessing.')}</p>
              <div className="ai-form">
                <AiField label={t('Complaint title')} filled htmlFor="title">
                  <input id="title" className="input" maxLength={120} value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} />
                  {errs.title && <span className="small" role="alert" style={{ color: 'var(--critical)' }}>{errs.title}</span>}
                </AiField>
                <AiField label={t('Description')} filled htmlFor="description">
                  <textarea id="description" className="textarea" rows={4} maxLength={4000} value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} />
                  {errs.description && <span className="small" role="alert" style={{ color: 'var(--critical)' }}>{errs.description}</span>}
                  {d.user_language_summary && <div className="small muted">In {language.label}: <b>{d.user_language_summary.title}</b> — {d.user_language_summary.description}</div>}
                </AiField>
                <AiField label={t('Category')} filled htmlFor="category_id">
                  <select id="category_id" className="select" value={edit.category_id} onChange={(e) => setEdit({ ...edit, category_id: e.target.value })}>
                    {meta?.categories.filter((c) => c.active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </AiField>
                <AiField label={t('Road damage type')} filled={!!damage} htmlFor="damage">
                  <select id="damage" className="select select-sm" style={{ width: 'auto' }} value={damage} onChange={(e) => { setDamage(e.target.value); recheckRules({ damage: e.target.value }); }}>
                    <option value="">{t('Not specified')}</option>
                    {meta?.damage_categories.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
                  </select>
                </AiField>
                <AiField label={t('Severity')} filled={!!severity && severity !== 'not_assessable'} missingText={t('Not determined — choose if you can')} htmlFor="severity">{severityPicker}</AiField>
                <AiField label={t('Safety risk')} filled={!!safety} missingText={t('None found — add if there is a danger')} htmlFor="safety">
                  <input id="safety" className="input" maxLength={300} value={safety} onChange={(e) => setSafety(e.target.value)} placeholder={t('e.g. two-wheelers fall at night, children walk here')} />
                </AiField>
                <AiField label={t('Road type / owner')} filled={roadType !== 'unknown'} missingText={t('Not known — tell us if you can')}>
                  {roadPicker((v) => recheckRules({ roadType: v }))}
                </AiField>
                <AiField label={t('Location')} filled={form.address.trim().length >= 3} missingText={t('Missing — add it below')}>
                  <div className="small">{[form.address, loc.landmark, loc.locality || loc.town, meta?.districts.find((x) => String(x.id) === String(form.district_id))?.name, loc.state].filter(Boolean).join(', ') || <span className="muted">{t('Use “Detect my location” below')}</span>}{pin && <span className="mono muted"> · {fmtCoord(pin)}</span>}</div>
                </AiField>
                <AiField label={t('Evidence')} filled={files.length > 0} missingText={t('No photo — a photo helps')}>
                  <div className="small">{files.length ? `${files.length} file${files.length > 1 ? 's' : ''} attached` : 'Add a photo in the Evidence section'}</div>
                </AiField>
                <div className="ai-field">
                  <span className="label">{t('Suggested priority')}</span>
                  <div><Priority value={d.priority} /> <span className="small muted">({d.sla_hours ? `${d.sla_hours} h target, demo setting; ` : ''}the department sets the final priority)</span></div>
                  {ai.analysis?.rules?.priority_basis?.length > 0 && <div className="small muted">Why: {ai.analysis.rules.priority_basis.join('; ')}</div>}
                </div>
              </div>

              {(d.missing_information?.length > 0 || d.clarifying_questions?.length > 0) && (
                <div className="notice"><ListChecks aria-hidden /><div>
                  <b>{t('Please clarify if you can')}</b>
                  <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{[...d.missing_information, ...d.clarifying_questions].map((x) => <li key={x}>{x}</li>)}</ul>
                  <div className="small">{t('Edit the fields above, or tell the assistant below and press “Update”.')}</div>
                </div></div>
              )}
              <details><summary className="small muted">{t('Your original words')}</summary><p className="small" style={{ whiteSpace: 'pre-wrap', marginTop: 6 }}>{text}</p></details>

              <fieldset className={`dept-confirm${errs.dept ? ' invalid' : ''}`}>
                <legend className="label"><Building2 size={14} aria-hidden /> Recommended department {rulesBusy && <Loader2 size={14} className="spin" aria-label={t('Updating')} />}</legend>
                {d.department_name
                  ? <p style={{ margin: 0 }}><b>{d.department_name}</b> <span className="small muted">{t('— chosen by the department rules from the damage type and road type.')}</span></p>
                  : <p style={{ margin: 0 }}><b>{t('Not decided yet.')}</b> <span className="small muted">{t('We could not tell who maintains this road. Choose the road type above if you know it; otherwise an official will decide.')}</span></p>}
                <div className="stack-sm">
                  <label className="check"><input type="radio" name="dept" checked={deptState === 'confirm'} onChange={() => setDeptState('confirm')} />{d.department_name ? 'This looks right' : 'Let an official decide'}</label>
                  <label className="check"><input type="radio" name="dept" checked={deptState === 'wrong'} onChange={() => setDeptState('wrong')} />{d.department_name ? 'This department looks incorrect' : 'I know which department it is'}</label>
                  {deptState === 'wrong' && (
                    <div className="row wrap">
                      <select className="select" style={{ maxWidth: 320 }} value={deptId} onChange={(e) => setDeptId(e.target.value)} aria-label={t('Department you think is right')}>
                        <option value="admin">{t('I am not sure')}</option>
                        {meta?.departments.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                      </select>
                      <input className="input" style={{ flex: 1, minWidth: 200 }} maxLength={200} value={deptNote} onChange={(e) => setDeptNote(e.target.value)} placeholder={t('Why? e.g. this is a National Highway')} aria-label={t('Why the department looks wrong')} />
                    </div>
                  )}
                </div>
                {errs.dept && <span className="small" role="alert" style={{ color: 'var(--critical)' }}>{errs.dept}</span>}
                <span className="small muted">{t('Your answer is recorded with the complaint. The administration makes the final assignment.')}</span>
              </fieldset>
              {ai.analysis && <details><summary className="label">{t('How this was worked out')}</summary><AiAnalysis a={ai.analysis} compact /></details>}

              <div className="stack-sm">
                <label className="label" htmlFor="refine">Something else wrong? Tell the assistant</label>
                <div className="row">
                  <input id="refine" className="input" value={refine} onChange={(e) => setRefine(e.target.value)} placeholder={t('e.g. It is a drainage problem, not a road problem')} />
                  <Button icon={RefreshCw} loading={busy} disabled={refine.trim().length < 2} onClick={() => understand(refine.trim())}>{t('Update')}</Button>
                </div>
              </div>
              {errs.address && <span className="small" role="alert" style={{ color: 'var(--critical)' }}>{errs.address} (in the location section)</span>}
              <div className="row wrap">
                <Button variant="accent" icon={Check} loading={busy} onClick={() => validateAssist() && setConfirmOpen(true)}>{t('Review and submit')}</Button>
                <Button icon={PencilLine} onClick={toManualForm}>{t('Switch to manual form')}</Button>
                <Button variant="ghost" icon={RefreshCw} onClick={() => { setAi(null); setEdit(null); setSimilar([]); }}>{t('Start over')}</Button>
              </div>
            </section>
          )}

          {mode === 'form' && (
            <form className="card card-pad stack" onSubmit={submitForm} noValidate id="complaint-form">
              <div className="row wrap"><div className="eyebrow">{t('What is the issue?')}</div><span className="spacer" />{languagePicker}</div>
              {ai && <div className="notice info"><Info aria-hidden /><span>{t('Prefilled from the assistant. Edit anything that is wrong.')}</span></div>}
              <Field label={t('Title')} htmlFor="title" error={errs.title} hint={`${form.title.length}/120`}>
                <input className="input" maxLength={120} placeholder={t('e.g. Deep pothole outside the bus stop on 11th Main')} {...bind('title')} />
              </Field>
              <Field label={t('Category')} htmlFor="category_id" error={errs.category_id} hint={selectedCat?.default_department_name ? `Usually handled by ${selectedCat.default_department_name}` : undefined}>
                <select className="select" {...bind('category_id')}>
                  <option value="">{t('Select a category')}</option>
                  {meta?.categories.filter((c) => c.active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </Field>
              <Field label={t('Description')} htmlFor="description" error={errs.description} hint={t('What did you see, since when, and who is affected?')}>
                <textarea className="textarea" maxLength={4000} rows={5} {...bind('description')} />
              </Field>
              <VoiceInput lang={language.speech} langLabel={language.label}
                onText={(p) => setForm((f) => ({ ...f, description: appendPhrase(f.description, p) }))}
                onDiscard={(ps) => setForm((f) => ({ ...f, description: removePhrases(f.description, ps) }))} />
              <div className="loc-grid">
                <Field label={t('Type of road')} htmlFor="road">{roadPicker()}</Field>
                <Field label={t('Severity')} htmlFor="severity">{severityPicker}</Field>
              </div>
              <Field label={t('Safety risk (optional)')} htmlFor="safety"><input id="safety" className="input" maxLength={300} value={safety} onChange={(e) => setSafety(e.target.value)} placeholder={t('e.g. two-wheelers fall at night')} /></Field>
            </form>
          )}

          <LocationSection address={form.address} setAddress={(v) => { setForm((f) => ({ ...f, address: v })); setErrs((e) => ({ ...e, address: undefined })); }} addressError={errs.address}
            pin={pin} setPin={setPin} loc={loc} setLoc={setLoc} districtId={form.district_id} setDistrictId={(v) => setForm((f) => ({ ...f, district_id: v }))} districts={meta?.districts} />
          <section className="card card-pad stack">
            <div className="eyebrow">{t('Evidence')}</div>
            <FileDrop files={files} onChange={(f) => { setFiles(f); if (!f.some((x) => x.type.startsWith('image/'))) setAnalysis({ status: 'idle' }); }} />
            <PhotoAnalysis files={files} meta={meta} analysis={analysis} run={analysePhoto} damage={damage} setDamage={setDamage} />
            {errs.files && <span className="small" role="alert" style={{ color: 'var(--critical)' }}>{errs.files}</span>}
          </section>
        </div>

        <aside className="stack" style={{ position: 'sticky', top: 80 }}>
          <SimilarReports items={similar} onConfirmed={(code, n) => setSimilar((l) => l.map((c) => (c.code === code ? { ...c, confirmations: n, confirmed_by_me: true } : c)))} />
          <section className="card card-pad stack">
            <h3>{t('Before you submit')}</h3>
            <ul className="small muted" style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 6 }}>
              <li>{t('You get a unique complaint ID immediately.')}</li>
              <li>{t('The department reviews it and sets the final priority and assignment.')}</li>
              <li>{t('Your name, description and photos are visible only to you and officials. The title, category, status and location may be shown to other citizens so they can confirm the problem.')}</li>
            </ul>
            {busy && files.length > 0 && !drafting && analysis.status !== 'loading' && <div className="progress" aria-label={t('Upload progress')}><i style={{ width: `${Math.round(progress * 100)}%` }} /></div>}
            {mode === 'assist' && !d && <Button variant="accent" size="lg" icon={BrainCircuit} loading={busy} onClick={() => understand()}>{t('Fill the form for me')}</Button>}
            {mode === 'form' && <Button type="submit" form="complaint-form" variant="accent" size="lg" loading={busy} icon={Check}>{t('Submit complaint')}</Button>}
            {mode === 'assist' && d && <p className="small muted">{t('Check the details on the left, then press “Review and submit”.')}</p>}
          </section>
        </aside>
      </div>

      <Modal open={confirmOpen} onClose={() => !busy && setConfirmOpen(false)} title={t('Confirm your complaint')} description={t('Please check once more. You cannot edit it after submitting, but you can add comments.')}
        footer={<><Button onClick={() => setConfirmOpen(false)} disabled={busy}>{t('Go back and edit')}</Button><Button variant="accent" icon={Check} loading={busy} onClick={confirmAndSubmit}>{t('Confirm and submit')}</Button></>}>
        {edit && d && (
          <dl className="kv small" style={{ margin: 0 }}>
            <dt>{t('Title')}</dt><dd>{edit.title}</dd>
            <dt>{t('Description')}</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{edit.description}</dd>
            <dt>{t('Category')}</dt><dd>{meta?.categories.find((c) => String(c.id) === edit.category_id)?.name}</dd>
            <dt>{t('Damage / severity')}</dt><dd>{meta?.damage_categories.find((x) => x.key === damage)?.label || 'Not specified'} · {SEVERITY.find(([k]) => k === severity)?.[1] || 'severity not specified'}</dd>
            {safety && <><dt>{t('Safety risk')}</dt><dd>{safety}</dd></>}
            <dt>{t('Road type')}</dt><dd>{meta?.road_types?.find((x) => x.key === roadType)?.label}</dd>
            <dt>{t('Location')}</dt><dd>{[form.address, loc.landmark, loc.locality || loc.town, loc.taluk, meta?.districts.find((x) => String(x.id) === String(form.district_id))?.name, loc.state, loc.pincode].filter(Boolean).join(', ')}{pin && <div className="mono muted">{fmtCoord(pin)}</div>}</dd>
            <dt>{t('Department')}</dt><dd>{deptState === 'wrong' ? <>You reported the suggestion looks incorrect{deptId !== 'admin' ? ` (you suggest ${deptName(deptId)})` : ''}</> : d.department_name || 'An official will decide'}</dd>
            <dt>{t('Evidence')}</dt><dd>{files.length ? `${files.length} file${files.length > 1 ? 's' : ''}` : 'No photo'}</dd>
          </dl>
        )}
      </Modal>
    </div>
  );
}
