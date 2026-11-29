import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import './styles.css';
import { AuthProvider, useAuth } from './lib/auth.jsx';
import { I18nProvider, useI18n, t } from './lib/i18n.jsx';
import { ToastProvider } from './components/ui.jsx';
import Shell from './components/Shell.jsx';
import { applySavedTextSize } from './components/TextSize.jsx';
import Landing from './pages/Landing.jsx';
import { Login, Register } from './pages/Auth.jsx';
const Dashboard = lazy(() => import('./pages/Dashboard.jsx'));

// Heavier or role-specific pages are split into their own chunks and loaded on first visit.
const ComplaintsPage = lazy(() => import('./pages/ComplaintsPage.jsx'));
const NewComplaint = lazy(() => import('./pages/NewComplaint.jsx'));
const ComplaintDetail = lazy(() => import('./pages/ComplaintDetail.jsx'));
const MapPage = lazy(() => import('./pages/MapPage.jsx'));
const HeatmapPage = lazy(() => import('./pages/HeatmapPage.jsx'));
const Duplicates = lazy(() => import('./pages/Duplicates.jsx'));
const Settings = lazy(() => import('./pages/Settings.jsx'));
const Districts = lazy(() => import('./pages/Districts.jsx'));
const KnowledgeBase = lazy(() => import('./pages/KnowledgeBase.jsx'));
const ImageReviews = lazy(() => import('./pages/ImageReviews.jsx'));
const Rankings = lazy(() => import('./pages/Rankings.jsx'));
const RankingsInApp = lazy(() => import('./pages/Rankings.jsx').then((m) => ({ default: m.RankingsInApp })));
const DistrictDetailPublic = lazy(() => import('./pages/Rankings.jsx').then((m) => ({ default: m.DistrictDetailPublic })));
const DistrictDetailInApp = lazy(() => import('./pages/Rankings.jsx').then((m) => ({ default: m.DistrictDetailInApp })));
const Notifications = lazy(() => import('./pages/Account.jsx').then((m) => ({ default: m.Notifications })));
const Profile = lazy(() => import('./pages/Account.jsx').then((m) => ({ default: m.Profile })));

const Loading = () => <div className="page-loading" role="status"><span className="muted">{t('Loading…')}</span></div>;

function Protected({ roles, children }) {
  const { user } = useAuth();
  if (user === undefined) return <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center' }}><Loading /></div>;
  if (!user) return <Navigate to="/login" replace />;
  if (roles && !roles.includes(user.role)) return <Navigate to="/app" replace />;
  return children;
}

function GuestOnly({ children }) {
  const { user } = useAuth();
  if (user) return <Navigate to="/app" replace />;
  return children;
}

/** Page wrapper: a keyed container so each route change plays the entrance transition (CSS, reduced-motion aware). */
function Page({ children }) {
  const loc = useLocation();
  return <div className="route-enter" key={loc.pathname}><Suspense fallback={<Loading />}>{children}</Suspense></div>;
}

/** Subscribes to the interface language: a change re-renders the whole tree in place (state is kept). */
function App() {
  useI18n();
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/rankings" element={<Page><Rankings /></Page>} />
      <Route path="/rankings/district/:code" element={<Page><DistrictDetailPublic /></Page>} />
      <Route path="/login" element={<GuestOnly><Login /></GuestOnly>} />
      <Route path="/register" element={<GuestOnly><Register /></GuestOnly>} />
      <Route path="/app" element={<Protected><Shell /></Protected>}>
        <Route index element={<Page><Dashboard /></Page>} />
        <Route path="complaints" element={<Page><ComplaintsPage /></Page>} />
        <Route path="complaints/new" element={<Protected roles={['citizen']}><Page><NewComplaint /></Page></Protected>} />
        <Route path="complaints/:code" element={<Page><ComplaintDetail /></Page>} />
        <Route path="map" element={<Page><MapPage /></Page>} />
        <Route path="heatmap" element={<Page><HeatmapPage /></Page>} />
        <Route path="rankings" element={<Page><RankingsInApp /></Page>} />
        <Route path="rankings/district/:code" element={<Page><DistrictDetailInApp /></Page>} />
        <Route path="duplicates" element={<Protected roles={['admin']}><Page><Duplicates /></Page></Protected>} />
        <Route path="settings" element={<Protected roles={['admin']}><Page><Settings /></Page></Protected>} />
        <Route path="districts" element={<Protected roles={['admin']}><Page><Districts /></Page></Protected>} />
        <Route path="knowledge" element={<Protected roles={['admin']}><Page><KnowledgeBase /></Page></Protected>} />
        <Route path="image-reviews" element={<Protected roles={['admin']}><Page><ImageReviews /></Page></Protected>} />
        <Route path="notifications" element={<Page><Notifications /></Page>} />
        <Route path="profile" element={<Page><Profile /></Page>} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

applySavedTextSize();

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <I18nProvider>
        <ToastProvider>
          <AuthProvider>
            <App />
          </AuthProvider>
        </ToastProvider>
      </I18nProvider>
    </BrowserRouter>
  </StrictMode>,
);
