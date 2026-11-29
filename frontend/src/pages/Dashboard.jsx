import { Link } from 'react-router-dom';
import {
  Inbox, Eye, Wrench, CheckCircle2, TimerOff, Gauge, Layers, PlusCircle, Copy, ArrowRight, Activity, ListChecks, Users,
} from 'lucide-react';
import { useAuth } from '../lib/auth.jsx';
import { useApi } from '../lib/hooks.js';
import { ago, hours, dueText } from '../lib/format.js';
import { Metric, Skeleton, Empty, StatusBadge, SlaTag, Priority, DemoBadge } from '../components/ui.jsx';
import { BarList, StatusStack, TrendChart } from '../components/Charts.jsx';
import { ComplaintMap } from '../components/MapView.jsx';
import { HeatPanel, HeatLegend, useHeat } from '../components/Heat.jsx';
import { WorkerQueue } from '../components/FieldWork.jsx';

import { t } from '../lib/i18n.jsx';
import { CategoryIcon } from '../components/CategoryIcon.jsx';
function ActivityFeed({ items }) {
  if (!items?.length) return <Empty icon={Activity} title={t('No activity yet')}>{t('Updates on complaints will appear here.')}</Empty>;
  return items.map((a) => (
    <Link key={a.id} to={`/app/complaints/${a.code}`} className="list-row">
      <div style={{ minWidth: 0, flex: 1 }}>
        <div className="small" style={{ fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{a.message || a.title}</div>
        <div className="small muted"><span className="code-pill">{a.code}</span> · {a.actor_name || 'System'} · {ago(a.created_at)}</div>
      </div>
      {a.to_status && a.type === 'status' && <StatusBadge status={a.to_status} />}
    </Link>
  ));
}

function Head({ title, sub, action }) {
  return <div className="page-head"><div><h1>{title}</h1>{sub && <p>{sub}</p>}</div><span className="spacer" />{action}</div>;
}

function Card({ title, action, children, pad = true }) {
  return (
    <section className="card">
      <div className="card-head"><h3>{title}</h3><span className="spacer" />{action}</div>
      <div className={pad ? 'card-body' : ''}>{children}</div>
    </section>
  );
}

function Citizen({ s, user }) {
  const recent = useApi('/complaints?pageSize=5');
  const tot = s?.totals;
  return (
    <>
      <Head title={`Hello, ${user.name.split(' ')[0]}`} sub="Track the civic issues you have reported and every action taken on them."
        action={<Link className="btn btn-accent" to="/app/complaints/new"><PlusCircle aria-hidden />{t('Report an issue')}</Link>} />
      <div className="metrics stagger" style={{ marginBottom: 16 }}>
        <Metric icon={Inbox} label={t('Total submitted')} value={tot?.total} loading={!s} />
        <Metric icon={Eye} label={t('Submitted or under review')} value={tot?.pending_review} loading={!s} foot={t('{n} under review', { n: tot?.under_review ?? 0 })} to="/app/complaints?status=submitted,under_review" />
        <Metric icon={Wrench} label={t('In progress')} value={tot?.active} loading={!s} foot="Assigned or being fixed" />
        <Metric icon={CheckCircle2} label={t('Resolved')} value={tot?.resolved} loading={!s} />
      </div>
      <div className="grid g-2-1 stagger" style={{ alignItems: 'start' }}>
        <Card title={t('Recent complaints')} pad={false} action={<Link to="/app/complaints" className="btn btn-sm btn-ghost">{t('View all')} <ArrowRight className="nudge" aria-hidden /></Link>}>
          {!recent.data && <div className="card-body stack-sm"><Skeleton h={40} /><Skeleton h={40} /><Skeleton h={40} /></div>}
          {recent.data && !recent.data.items.length && (
            <Empty icon={Inbox} title={t('You haven\'t reported anything yet')} action={<Link className="btn btn-primary" to="/app/complaints/new">{t('Report your first issue')}</Link>}>
              Spotted a pothole, overflowing drain or a dark streetlight? Report it and track it here.
            </Empty>
          )}
          {recent.data?.items.map((c) => (
            <Link key={c.id} to={`/app/complaints/${c.code}`} className="list-row">
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="row" style={{ gap: 8 }}><span className="code-pill">{c.code}</span>{c.is_demo ? <DemoBadge /> : null}</div>
                <div style={{ fontWeight: 600, marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{c.title}</div>
                <div className="small muted cat-line"><CategoryIcon slug={c.category_slug} size={13} />{c.category_name} · {c.department_name || t('Awaiting assignment')} · {ago(c.updated_at)}</div>
              </div>
              <StatusBadge status={c.status} />
            </Link>
          ))}
        </Card>
        <Card title={t('Latest updates')} pad={false}><ActivityFeed items={s?.activity} /></Card>
      </div>
    </>
  );
}

function DeptTable({ rows }) {
  return (
    <div className="table-wrap">
      <table className="table">
        <thead><tr><th>{t('Department')}</th><th>{t('Total')}</th><th>{t('Open')}</th><th>{t('Overdue')}</th><th>{t('Resolved')}</th><th>{t('SLA met')}</th><th>{t('Avg. resolution')}</th></tr></thead>
        <tbody>
          {rows.map((d) => (
            <tr key={d.key} style={{ cursor: 'default' }}>
              <td style={{ fontWeight: 600 }}>{d.id ? <Link to={`/app/complaints?department=${d.id}`} style={{ textDecoration: 'none' }}>{d.key}</Link> : <Link to="/app/complaints?department=none" style={{ textDecoration: 'none' }}>{d.key}</Link>}</td>
              <td>{d.n}</td><td>{d.open}</td>
              <td style={{ color: d.overdue ? 'var(--critical)' : undefined, fontWeight: d.overdue ? 600 : undefined }}>{d.overdue}</td>
              <td>{d.resolved}</td>
              <td>{d.resolved ? `${Math.round((d.met / d.resolved) * 100)}%` : '—'}</td>
              <td>{hours(d.avg_hours)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SlaBreakdown({ sla }) {
  const order = ['on_track', 'at_risk', 'overdue', 'met', 'breached'];
  return (
    <div className="stack-sm">
      {order.map((k) => (
        <Link key={k} to={`/app/complaints?sla=${k}`} className="row" style={{ textDecoration: 'none', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid var(--line)' }}>
          <SlaTag state={k} /><b style={{ fontVariantNumeric: 'tabular-nums' }}>{sla?.[k] || 0}</b>
        </Link>
      ))}
    </div>
  );
}

function Hotspots() {
  const heat = useHeat({ measure: 'open', cell_m: '1000' });
  const { meta } = useAuth();
  return (
    <Card title={t('Issue hotspots')} action={<Link to="/app/map" className="btn btn-sm btn-ghost">{t('Open map')} <ArrowRight className="nudge" aria-hidden /></Link>}>
      <div className="stack-sm">
        <HeatPanel heat={heat} categories={meta?.categories || []} />
        <ComplaintMap mode="heat" cells={heat.data?.cells || []} onCell={heat.setCell} height={300} />
        {heat.cell && <div className="small"><b>{heat.cell.n}</b> in this area: {heat.cell.items?.map((x) => <Link key={x.code} to={`/app/complaints/${x.code}`} className="code-pill" style={{ marginRight: 8 }}>{x.code}</Link>)}</div>}
        <HeatLegend data={heat.data} />
      </div>
    </Card>
  );
}

function Admin({ s }) {
  const tot = s?.totals;
  return (
    <>
      <Head title={t('Civic operations overview')} sub="All figures are computed live from the complaint record." action={<Link className="btn btn-primary" to="/app/complaints?status=submitted,under_review"><ListChecks aria-hidden />{t('Review queue')}</Link>} />
      <div className="metrics stagger" style={{ marginBottom: 16 }}>
        <Metric icon={Layers} label={t('Total complaints')} value={tot?.total} loading={!s} />
        <Metric icon={Inbox} label={t('New (submitted)')} value={tot?.submitted} loading={!s} tone={tot?.submitted ? 'accent' : ''} foot={t('Not yet reviewed')} to="/app/complaints?status=submitted" />
        <Metric icon={Eye} label={t('Under review')} value={tot?.under_review} loading={!s} foot={t('Being reviewed by the administration')} to="/app/complaints?status=under_review" />
        <Metric icon={Wrench} label={t('Active')} value={tot?.active} loading={!s} foot="Assigned or in progress" />
        <Metric icon={CheckCircle2} label={t('Resolved')} value={tot?.resolved} loading={!s} />
        <Metric icon={TimerOff} label={t('Overdue')} value={s?.overdue} loading={!s} tone={s?.overdue ? 'alert' : ''} foot="Past SLA deadline, still open" />
        <Metric icon={Gauge} label={t('Avg. resolution')} value={s?.avgResolutionHours === null ? '—' : hours(s?.avgResolutionHours)} loading={!s} foot={s ? `Across ${s.resolvedCount} resolved` : ''} />
      </div>
      {s?.pendingDuplicates > 0 && (
        <Link to="/app/duplicates" className="card hover row" style={{ padding: '14px 20px', marginBottom: 16, textDecoration: 'none' }}>
          <Copy size={18} aria-hidden style={{ color: 'var(--accent)' }} />
          <span><b>{s.pendingDuplicates} possible duplicate{s.pendingDuplicates > 1 ? 's' : ''}</b> <span className="muted">{t('awaiting human review')}</span></span>
          <span className="spacer" /><ArrowRight size={16} aria-hidden />
        </Link>
      )}
      <div className="grid g-2-1 stagger" style={{ marginBottom: 16 }}>
        <Card title={t('Complaint trend · last 30 days')}>{s ? <TrendChart data={s.trend} /> : <Skeleton h={220} />}</Card>
        <Card title={t('SLA condition')}>{s ? <SlaBreakdown sla={s.sla} /> : <Skeleton h={180} />}</Card>
      </div>
      <div className="grid g-2-1 stagger" style={{ marginBottom: 16, alignItems: 'start' }}>
        <Hotspots />
        <Card title={t('Most confirmed “still broken”')} pad={false}>
          {!s?.topConfirmed?.length ? <Empty icon={Users} title={t('No confirmations yet')}>{t('When citizens confirm an open problem is still unresolved, the most-confirmed complaints appear here.')}</Empty>
            : s.topConfirmed.map((x) => (
              <Link key={x.code} to={`/app/complaints/${x.code}`} className="list-row">
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="small" style={{ fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{x.title}</div>
                  <div className="small muted"><span className="code-pill">{x.code}</span> · {x.department_name || 'Unassigned'} · last {ago(x.last_confirmed_at)}</div>
                </div>
                <span className="chip"><Users aria-hidden />{x.confirmations}</span>
              </Link>
            ))}
        </Card>
      </div>
      <div className="grid g-1-1 stagger" style={{ marginBottom: 16 }}>
        <Card title={t('Complaints by category')}>{s ? <BarList rows={s.byCategory} /> : <Skeleton h={200} />}</Card>
        <Card title={t('Complaints by status')}>{s ? <StatusStack rows={s.byStatus} /> : <Skeleton h={40} />}
          <hr className="divider" />
          <div className="eyebrow" style={{ marginBottom: 12 }}>{t('By department')}</div>
          {s ? <BarList rows={s.byDepartment} /> : <Skeleton h={160} />}
        </Card>
      </div>
      <div className="grid g-2-1 stagger" style={{ alignItems: 'start' }}>
        <Card title={t('Department performance')} pad={false}>{s ? <DeptTable rows={s.byDepartment} /> : <div className="card-body"><Skeleton h={160} /></div>}</Card>
        <Card title={t('Recent activity')} pad={false}><ActivityFeed items={s?.activity} /></Card>
      </div>
    </>
  );
}

function Staff({ s, user }) {
  const tot = s?.totals;
  const queue = useApi('/complaints?status=open&sort=due_at&order=asc&pageSize=6');
  return (
    <>
      <Head title={user.department_name || 'Department'} sub="Complaints assigned to your department, ordered by deadline." action={<Link className="btn btn-primary" to="/app/complaints?status=assigned"><ListChecks aria-hidden />{t('Start new work')}</Link>} />
      <div className="metrics stagger" style={{ marginBottom: 16 }}>
        <Metric icon={Inbox} label={t('Awaiting action')} value={tot?.assigned} loading={!s} tone={tot?.assigned ? 'accent' : ''} foot="Assigned, not started" />
        <Metric icon={Wrench} label={t('In progress')} value={tot?.in_progress} loading={!s} />
        <Metric icon={TimerOff} label={t('Overdue')} value={s?.overdue} loading={!s} tone={s?.overdue ? 'alert' : ''} />
        <Metric icon={CheckCircle2} label={t('Resolved')} value={tot?.resolved} loading={!s} />
        <Metric icon={Gauge} label={t('Avg. resolution')} value={s?.avgResolutionHours === null ? '—' : hours(s?.avgResolutionHours)} loading={!s} />
      </div>
      <div className="grid g-2-1 stagger" style={{ alignItems: 'start' }}>
        <Card title={t('Work queue · by deadline')} pad={false} action={<Link to="/app/complaints" className="btn btn-sm btn-ghost">{t('All assigned')} <ArrowRight className="nudge" aria-hidden /></Link>}>
          {!queue.data && <div className="card-body stack-sm"><Skeleton h={40} /><Skeleton h={40} /></div>}
          {queue.data && !queue.data.items.length && <Empty icon={CheckCircle2} title={t('Queue is clear')}>{t('No open complaints are assigned to your department.')}</Empty>}
          {queue.data?.items.map((c) => (
            <Link key={c.id} to={`/app/complaints/${c.code}`} className="list-row">
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="row" style={{ gap: 8 }}><span className="code-pill">{c.code}</span><Priority value={c.priority} /></div>
                <div style={{ fontWeight: 600, marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{c.title}</div>
                <div className="small muted">{c.address} · {dueText(c)}</div>
              </div>
              <div className="stack-sm" style={{ justifyItems: 'end' }}><StatusBadge status={c.status} /><SlaTag state={c.sla_state} short /></div>
            </Link>
          ))}
        </Card>
        <div className="stack">
          <Card title={t('Status mix')}>{s ? <StatusStack rows={s.byStatus} /> : <Skeleton h={40} />}</Card>
          <Card title={t('Recent activity')} pad={false}><ActivityFeed items={s?.activity?.slice(0, 6)} /></Card>
        </div>
      </div>
    </>
  );
}

function Worker({ user }) {
  return (
    <>
      <Head title={`Hello, ${user.name.split(' ')[0]}`} sub={`${user.department_name || 'Field team'} · Work ID ${user.work_id}. Complaints assigned to you by your manager.`} />
      <WorkerQueue />
    </>
  );
}

export default function Dashboard() {
  const { user } = useAuth();
  if (user.role === 'staff' && user.staff_role === 'worker') return <Worker user={user} />;
  const { data: s } = useApi('/stats', { interval: 30000 });
  if (user.role === 'admin') return <Admin s={s} />;
  if (user.role === 'staff') return <Staff s={s} user={user} />;
  return <Citizen s={s} user={user} />;
}
