import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard, ListChecks, PlusCircle, Map, Bell, UserRound, LogOut, Copy as CopyIcon, Settings2, Menu, ChevronRight, Trophy, BookOpen, Flame, ShieldAlert, ChartNoAxesCombined,
} from 'lucide-react';
import { useAuth } from '../lib/auth.jsx';
import { useApi } from '../lib/hooks.js';
import { ROLE, initials } from '../lib/format.js';
import { Button } from './ui.jsx';

import { t, LanguageSwitcher } from '../lib/i18n.jsx';
import { TextSize } from './TextSize.jsx';
export function Brand({ to = '/' }) {
  return (
    <Link to={to} className="brand" aria-label={t('JAN SUVIDHA home')}>
      <span className="brand-mark" aria-hidden><i /></span>
      <span><span className="brand-name">JAN SUVIDHA</span><br /><span className="brand-sub">{t('Civic grievance redressal')}</span></span>
    </Link>
  );
}

function navFor(role, dupCount) {
  if (role === 'admin') return [
    { group: 'Operations', items: [
      { to: '/app', label: 'Overview', icon: LayoutDashboard, end: true },
      { to: '/app/complaints', label: 'Complaints', icon: ListChecks },
      { to: '/app/map', label: 'Map', icon: Map },
      { to: '/app/duplicates', label: 'Duplicate review', icon: CopyIcon, count: dupCount },
      { to: '/app/image-reviews', label: 'Image review', icon: ShieldAlert },
      { to: '/app/heatmap', label: 'Karnataka heatmap', icon: Flame },
      { to: '/app/rankings', label: 'District rankings', icon: Trophy },
      { to: '/app/districts', label: 'District analytics', icon: ChartNoAxesCombined },
    ] },
    { group: 'Configuration', items: [{ to: '/app/settings', label: 'Departments & SLA', icon: Settings2 }, { to: '/app/knowledge', label: 'Knowledge base & AI', icon: BookOpen }] },
  ];
  if (role === 'worker') return [
    { group: 'Field work', items: [
      { to: '/app', label: 'My assignments', icon: LayoutDashboard, end: true },
      { to: '/app/map', label: 'Map', icon: Map },
    ] },
  ];
  if (role === 'staff') return [
    { group: 'Department', items: [
      { to: '/app', label: 'Dashboard', icon: LayoutDashboard, end: true },
      { to: '/app/complaints', label: 'Assigned complaints', icon: ListChecks },
      { to: '/app/map', label: 'Map', icon: Map },
      { to: '/app/heatmap', label: 'Karnataka heatmap', icon: Flame },
      { to: '/app/rankings', label: 'District rankings', icon: Trophy },
    ] },
  ];
  return [
    { group: 'My civic reports', items: [
      { to: '/app', label: 'Dashboard', icon: LayoutDashboard, end: true },
      { to: '/app/complaints/new', label: 'Report an issue', icon: PlusCircle },
      { to: '/app/complaints', label: 'My complaints', icon: ListChecks, end: true },
      { to: '/app/map', label: 'Map', icon: Map },
      { to: '/app/heatmap', label: 'Road issue heatmap', icon: Flame },
      { to: '/app/rankings', label: 'District rankings', icon: Trophy },
    ] },
  ];
}

const CRUMBS = { complaints: 'Complaints', new: 'Report an issue', map: 'Map', heatmap: 'Karnataka heatmap', knowledge: 'Knowledge base & AI', duplicates: 'Duplicate review', districts: 'District analytics', rankings: 'District rankings', district: 'District', 'image-reviews': 'Image review', settings: 'Departments & SLA', notifications: 'Notifications', profile: 'Profile' };

export default function Shell() {
  const { user, logout } = useAuth();
  const nav = useNavigate();
  const loc = useLocation();
  const [open, setOpen] = useState(false);
  const notes = useApi('/notifications?limit=1', { interval: 20000 });
  const dup = useApi(user.role === 'admin' ? '/admin/duplicates' : null, { interval: 60000 });
  useEffect(() => { setOpen(false); notes.reload(true); }, [loc.pathname]); // eslint-disable-line react-hooks/exhaustive-deps
  const unread = notes.data?.unread || 0;
  const parts = loc.pathname.split('/').filter(Boolean).slice(1);

  return (
    <div className="shell">
      <aside className={`sidebar${open ? ' open' : ''}`} aria-label={t('Main navigation')}>
        <Brand to="/app" />
        <nav className="nav">
          {navFor(user.role === 'staff' && user.staff_role === 'worker' ? 'worker' : user.role, dup.data?.length).map((g) => (
            <div key={g.group}>
              <div className="nav-label">{t(g.group)}</div>
              {g.items.map((i) => (
                <NavLink key={i.to} to={i.to} end={i.end} viewTransition>
                  <i.icon aria-hidden />{t(i.label)}{i.count ? <span className="count">{i.count}</span> : null}
                </NavLink>
              ))}
            </div>
          ))}
          <div className="nav-label">{t('Account')}</div>
          <NavLink to="/app/notifications" viewTransition><Bell aria-hidden />{t('Notifications')}{unread ? <span className="count">{unread}</span> : null}</NavLink>
          <NavLink to="/app/profile" viewTransition><UserRound aria-hidden />{t('Profile')}</NavLink>
        </nav>
        <div className="sidebar-foot">
          <span className="avatar" aria-hidden>{user.avatar_url ? <img src={user.avatar_url} alt="" /> : initials(user.name)}</span>
          <span className="who"><b>{user.name}</b><span>{user.role === 'staff' ? `${user.staff_role === 'worker' ? `${t('Field worker')} ${user.work_id} · ` : ''}${user.department_name}` : t(ROLE[user.role])}</span></span>
          <Button variant="ghost" size="sm" icon={LogOut} aria-label={t('Sign out')} onClick={async () => { await logout(); nav('/login'); }} />
        </div>
      </aside>
      <div className={`scrim${open ? ' open' : ''}`} onClick={() => setOpen(false)} aria-hidden />
      <div className="main">
        <header className="topbar">
          <Button variant="ghost" className="mobile-nav-btn" icon={Menu} aria-label={t('Open navigation')} onClick={() => setOpen(true)} />
          <nav className="crumbs" aria-label={t('Breadcrumb')}>
            <Link to="/app">{user.staff_role === 'worker' ? t('Field worker') : t(ROLE[user.role])}</Link>
            {parts.map((p, i) => (
              <span key={p} className="row" style={{ gap: 8, minWidth: 0 }}>
                <ChevronRight size={14} aria-hidden />
                {i === parts.length - 1 ? <b>{t(CRUMBS[p] || p)}</b> : <Link to={`/app/${parts.slice(0, i + 1).join('/')}`}>{t(CRUMBS[p] || p)}</Link>}
              </span>
            ))}
          </nav>
          <span className="spacer" />
          {user.role === 'citizen' && <Link to="/app/complaints/new" className="btn btn-accent btn-sm report-cta"><PlusCircle aria-hidden /><span>{t('Report issue')}</span></Link>}
          <TextSize />
          <LanguageSwitcher compact />
          <Link to="/app/notifications" className="btn btn-ghost btn-icon bell" aria-label={`Notifications, ${unread} unread`}>
            <Bell aria-hidden />{unread > 0 && <span className="pip">{unread > 9 ? '9+' : unread}</span>}
          </Link>
        </header>
        <main className="content" key={loc.pathname}>
          <div className="page-enter"><Outlet /></div>
        </main>
      </div>
    </div>
  );
}
