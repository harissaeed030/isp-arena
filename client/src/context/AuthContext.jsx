import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { api, setToken } from '../lib/api';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  const loadMe = useCallback(async () => {
    try {
      const { user } = await api.get('/auth/me');
      setUser(user);
      setToken(null); // drop any legacy localStorage token now that cookies work
    } catch {
      setUser(null);
      setToken(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadMe(); }, [loadMe]);

  const login = async (email, password) => {
    // The server sets HttpOnly session + readable CSRF cookies; the token in the
    // body is not persisted by the browser client.
    const data = await api.post('/auth/login', { email, password });
    setToken(null);
    if (data.mfaRequired) {
      // Password verified, second factor still required: nothing is signed in yet.
      return { mfaRequired: true, mfaToken: data.mfaToken };
    }
    setUser(data.user);
    return data.user;
  };

  const verifyMfa = async (mfaToken, code) => {
    const data = await api.post('/auth/mfa/verify', { mfaToken, code });
    setUser(data.user);
    return data.user;
  };

  const logout = async () => {
    try { await api.post('/auth/logout', {}); } catch { /* already signed out */ }
    setToken(null);
    setUser(null);
  };

  return (
    <AuthContext.Provider value={{ user, loading, login, verifyMfa, logout, refresh: loadMe }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
