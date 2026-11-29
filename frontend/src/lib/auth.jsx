import { createContext, useContext, useEffect, useState } from 'react';
import { api } from './api.js';

const AuthCtx = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(undefined); // undefined = loading
  const [meta, setMeta] = useState(null);

  useEffect(() => { api.get('/auth/me').then((r) => setUser(r.user)).catch(() => setUser(null)); }, []);
  useEffect(() => {
    if (user) api.get('/meta').then(setMeta).catch(() => {});
    else setMeta(null);
  }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const value = {
    user, meta,
    reloadMeta: () => api.get('/meta').then(setMeta),
    setUser,
    async login(email, password, workId, as) { const r = await api.post('/auth/login', { ...(workId ? { work_id: workId } : { email }), password, ...(as ? { as } : {}) }); setUser(r.user); return r.user; },
    async register(body) { const r = await api.post('/auth/register', body); setUser(r.user); return r.user; },
    async logout() { await api.post('/auth/logout'); setUser(null); },
  };
  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>;
}

export const useAuth = () => useContext(AuthCtx);
