import { Link } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { ArrowRight, Camera, Route as RouteIcon, ShieldCheck, Copy, Timer, Map, BellRing, BarChart3, Lock, Trophy } from 'lucide-react';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { Brand } from '../components/Shell.jsx';
import { StatusBadge, Priority, SlaTag } from '../components/ui.jsx';
import { Progress, Timeline } from '../components/Complaints.jsx';

import { t, LanguageSwitcher } from '../lib/i18n.jsx';
// Illustrative composition built from the real product components (labelled as an example, not live data).
const now = Date.now();
const EXAMPLE_EVENTS = [
  { id: 1, type: 'status', to_status: 'submitted', message: 'Complaint submitted with 2 photos', created_at: new Date(now - 50 * 3600e3).toISOString(), actor_name: 'Citizen' },
  { id: 2, type: 'assignment', message: 'Assigned to Roads & Infrastructure', created_at: new Date(now - 46 * 3600e3).toISOString(), actor_name: 'Civic administration' },
  { id: 3, type: 'status', to_status: 'in_progress', message: 'Crew inspected the site; patching scheduled.', created_at: new Date(now - 30 * 3600e3).toISOString(), actor_name: 'Department official' },
];

export default function Landing() {
  const { user } = useAuth();
  const [stats, setStats] = useState(null);
  useEffect(() => { api.get('/public/stats').then(setStats).catch(() => {}); }, []);
  const go = user ? '/app' : '/register';

  return (
    <div className="land">
      <header className="land-nav">
        <Brand />
        <span className="spacer" />
        <a className="link" href="#how">{t('How it works')}</a>
        <a className="link" href="#accountability">{t('Accountability')}</a>
        <Link className="link" to="/rankings">{t('District rankings')}</Link>
        <LanguageSwitcher compact />
        {user ? <Link to="/app" className="btn btn-sm">{t('Open dashboard')}</Link> : <Link to="/login" className="btn btn-sm">{t('Sign in')}</Link>}
        <Link to={user ? '/app/complaints/new' : '/register'} className="btn btn-sm btn-accent">{t('Report an issue')}</Link>
      </header>

      <section className="hero">
        <div className="reveal">
          <div className="eyebrow" style={{ color: 'var(--accent)' }}>{t('Intelligent civic complaint management')}</div>
          <h1 style={{ marginTop: 18 }}>{t('Every civic issue deserves')} <em>{t('visibility.')}</em></h1>
          <p className="lede">{t('CIVITRACE connects citizens, administrators and municipal departments on one accountable workflow: report a pothole, a dark streetlight or a leaking main, and follow every action until there is proof it was fixed.')}</p>
          <div className="row wrap" style={{ marginTop: 32, gap: 12 }}>
            <Link to={go} className="btn btn-lg btn-accent">{t('Report a civic issue')} <ArrowRight className="nudge" aria-hidden /></Link>
            <Link to="/rankings" className="btn btn-lg"><Trophy aria-hidden />{t('District Performance Rankings')}</Link>
            <Link to="/login" className="btn btn-lg">{t('Official sign in')}</Link>
          </div>
          {stats && stats.total > 0 && (
            <div className="land-stats">
              <div><b>{stats.total}</b><span>{t('complaints recorded')}</span></div>
              <div><b>{stats.resolved || 0}</b><span>{t('resolved with proof')}</span></div>
              <div><b>{stats.departments}</b><span>{t('departments connected')}</span></div>
            </div>
          )}
          {stats?.demo > 0 && <p className="small" style={{ color: 'var(--ink-inv-2)', marginTop: 12 }}>Counts are live from this instance and include {stats.demo} seeded demo records.</p>}
        </div>

        <div className="hero-art" aria-hidden>
          <div className="hero-card">
            <div className="bar"><i /><i /><i /><span className="small muted" style={{ marginLeft: 8 }}>{t('Example complaint · illustrative')}</span></div>
            <div style={{ padding: 22 }} className="stack">
              <div className="row wrap" style={{ gap: 10 }}>
                <span className="code-pill">{t('CIV-2026-000148')}</span><StatusBadge status="in_progress" /><Priority value="high" />
              </div>
              <h3 style={{ fontSize: '1.3438rem' }}>{t('Deep pothole outside the bus stop')}</h3>
              <Progress status="in_progress" />
              <hr className="divider" style={{ margin: '4px 0' }} />
              <Timeline events={EXAMPLE_EVENTS} />
            </div>
          </div>
          <div className="hero-float">
            <div className="eyebrow">{t('SLA monitor')}</div>
            <div className="row" style={{ marginTop: 8, justifyContent: 'space-between' }}><span className="small">{t('Deadline')}</span><SlaTag state="at_risk" /></div>
            <div className="meter" style={{ marginTop: 10 }}><i style={{ width: '78%', background: 'var(--warn)' }} /></div>
            <div className="small muted" style={{ marginTop: 8 }}>{t('Due in 16h · high priority (72h window)')}</div>
          </div>
        </div>
      </section>

      <section className="section" id="how">
        <div className="eyebrow" style={{ color: 'var(--accent)' }}>{t('How it works')}</div>
        <h2 style={{ marginTop: 14 }}>{t('From a citizen\'s photo to a verified fix, in six visible steps.')}</h2>
        <div className="flow">
          {[['Report', 'Title, category, photos and a map pin'], ['Receive ID', 'A unique CIV-YYYY-NNNNNN reference'], ['Review', 'Administrators verify and check duplicates'], ['Assign', 'Routed to the responsible department'], ['Resolve', 'Officials update progress and attach proof'], ['Track', 'Every change lands on the public timeline']].map(([b, s]) => (
            <div key={b}><b>{b}</b><span>{s}</span></div>
          ))}
        </div>
      </section>

      <section className="section" id="accountability">
        <div className="eyebrow" style={{ color: 'var(--accent)' }}>{t('Accountability by design')}</div>
        <h2 style={{ marginTop: 14 }}>{t('Every complaint deserves accountability. Every resolution deserves proof.')}</h2>
        <div className="pillars">
          <div className="pillar"><span className="n">01</span><h3>{t('Citizens see the truth')}</h3><p>{t('A complaint can\'t quietly disappear. Each status change is timestamped, attributed to a role and visible to the person who reported it.')}</p><Camera aria-hidden /></div>
          <div className="pillar"><span className="n">02</span><h3>{t('Administrators see patterns')}</h3><p>{t('Live analytics by category, department and status, with duplicate detection that groups repeat reports of the same problem for human review.')}</p><RouteIcon aria-hidden /></div>
          <div className="pillar"><span className="n">03</span><h3>{t('Departments see deadlines')}</h3><p>{t('Priority-based SLA windows turn into clear on-track, at-risk and overdue signals, calculated from real timestamps.')}</p><ShieldCheck aria-hidden /></div>
        </div>
      </section>

      <div className="land-light">
        <section className="section">
          <div className="eyebrow">{t('Built for real operations')}</div>
          <h2 style={{ marginTop: 14 }}>{t('The platform, not a prototype.')}</h2>
          <div className="feature-grid">
            {[
              [Copy, 'Duplicate detection', 'TF-IDF text similarity, category match and distance between reports. Suggestions only; an administrator decides.'],
              [Timer, 'SLA monitoring', 'Configurable resolution windows per priority with overdue tracking per department.'],
              [Map, 'Location intelligence', 'Pin issues on OpenStreetMap and see every open complaint on a city map.'],
              [BellRing, 'Notifications', 'Citizens and officials are notified on submission, assignment, status change and clarification requests.'],
              [BarChart3, 'Live analytics', 'Trends, category volume and department performance computed directly from the record.'],
              [Lock, 'Role-based security', 'Server-side authorization: citizens see only their own reports; departments only their assignments.'],
              [Camera, 'Evidence handling', 'Photo and PDF evidence validated by file content and size, before and after resolution.'],
              [ShieldCheck, 'Audit timeline', 'Internal notes stay internal; public updates reach the citizen. Nothing is overwritten.'],
            ].map(([Icon, t, d]) => (
              <div className="card feature hover" key={t}><Icon aria-hidden /><h3>{t}</h3><p>{d}</p></div>
            ))}
          </div>
        </section>
      </div>

      <section className="cta">
        <h2 className="display" style={{ fontSize: 'clamp(32px, 4vw, 54px)', lineHeight: 1.05, maxWidth: 720 }}>{t('See something broken in your neighbourhood?')}</h2>
        <div className="row" style={{ justifyContent: 'center', marginTop: 28 }}>
          <Link to={go} className="btn btn-lg btn-accent">{t('Report it now')} <ArrowRight className="nudge" aria-hidden /></Link>
        </div>
      </section>
      <footer className="foot"><span>{t('CIVITRACE · FS-PS02 Intelligent Civic Complaint Management')}</span><span className="spacer" /><span>{t('Map data © OpenStreetMap contributors')}</span></footer>
    </div>
  );
}
