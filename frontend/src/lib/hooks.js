import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.js';

/** Fetches an API path; re-fetches when the path changes. Returns { data, error, loading, reload, setData }. */
export function useApi(path, { interval } = {}) {
  const [state, setState] = useState({ data: null, error: null, loading: !!path });
  const seq = useRef(0);
  const load = useCallback(async (quiet = false) => {
    if (!path) return;
    const id = ++seq.current;
    if (!quiet) setState((s) => ({ ...s, loading: true }));
    try {
      const data = await api.get(path);
      if (id === seq.current) setState({ data, error: null, loading: false });
    } catch (error) {
      if (id === seq.current) setState((s) => ({ ...s, error, loading: false }));
    }
  }, [path]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!interval) return undefined;
    const t = setInterval(() => document.visibilityState === 'visible' && load(true), interval);
    return () => clearInterval(t);
  }, [interval, load]);
  const setData = (data) => setState((s) => ({ ...s, data: typeof data === 'function' ? data(s.data) : data }));
  return { ...state, reload: load, setData };
}

export function useDebounced(value, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}
