import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import './styles.css';
import { AuthProvider, useAuth } from './lib/auth.jsx';
import { ToastProvider } from './components/ui.jsx';
import Shell from './components/Shell.jsx';
import Landing from './pages/Landing.jsx';
import { Login, Register } from './pages/Auth.jsx';
import Dashboard from './pages/Dashboard.jsx';
import ComplaintsPage from './pages/ComplaintsPage.jsx';
import NewComplaint from './pages/NewComplaint.jsx';
import ComplaintDetail from './pages/ComplaintDetail.jsx';
import MapPage from './pages/MapPage.jsx';
import Duplicates from './pages/Duplicates.jsx';
import Settings from './pages/Settings.jsx';
import Districts from './pages/Districts.jsx';
import { Notifications, Profile } from './pages/Account.jsx';

function Protected({ roles, children }) {
  const { user } = useAuth();
  if (user === undefined) return <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center' }}><span className="muted">Loading…</span></div>;
  if (!user) return <Navigate to="/login" replace />;
  if (roles && !roles.includes(user.role)) return <Navigate to="/app" replace />;
  return children;
}

function GuestOnly({ children }) {
  const { user } = useAuth();
  if (user) return <Navigate to="/app" replace />;
  return children;
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <ToastProvider>
        <AuthProvider>
          <Routes>
            <Route path="/" element={<Landing />} />
            <Route path="/login" element={<GuestOnly><Login /></GuestOnly>} />
            <Route path="/register" element={<GuestOnly><Register /></GuestOnly>} />
            <Route path="/app" element={<Protected><Shell /></Protected>}>
              <Route index element={<Dashboard />} />
              <Route path="complaints" element={<ComplaintsPage />} />
              <Route path="complaints/new" element={<Protected roles={['citizen']}><NewComplaint /></Protected>} />
              <Route path="complaints/:code" element={<ComplaintDetail />} />
              <Route path="map" element={<MapPage />} />
              <Route path="duplicates" element={<Protected roles={['admin']}><Duplicates /></Protected>} />
              <Route path="settings" element={<Protected roles={['admin']}><Settings /></Protected>} />
              <Route path="districts" element={<Protected roles={['admin']}><Districts /></Protected>} />
              <Route path="notifications" element={<Notifications />} />
              <Route path="profile" element={<Profile />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </AuthProvider>
      </ToastProvider>
    </BrowserRouter>
  </StrictMode>,
);
