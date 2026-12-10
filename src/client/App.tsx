import { useCallback, useEffect, useState } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { Spinner } from '@primer/react';
import type { MeResponse, User } from '../shared/types';
import { Shell } from './components/Shell';
import { Login } from './components/Login';
import { Dashboard } from './pages/Dashboard';
import { MergePage } from './pages/MergePage';
import { ReviewSetFormPage } from './pages/ReviewSetFormPage';
import { ReviewSetPage } from './pages/ReviewSetPage';
import { SettingsPage } from './pages/SettingsPage';
import { api, basename, post } from './lib/api';
import { AppContext } from './lib/appContext';
import { applyUiTheme } from './lib/theme';
import { monoFontFamily } from '../shared/fonts';
import { useTitle } from './lib/useTitle';

function NotFound() {
  useTitle('Page not found');
  return <div className="empty-state">Page not found.</div>;
}

export function App() {
  const [me, setMe] = useState<MeResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(() => {
    api<MeResponse>('/me')
      .then(setMe)
      .catch(() => setMe(null))
      .finally(() => setLoading(false));
  }, []);

  useEffect(refresh, [refresh]);

  // The user's monospace font drives every code surface, including the
  // diffs library through --diffs-font-family.
  useEffect(() => {
    document.documentElement.style.setProperty('--font-mono', monoFontFamily(me?.user?.monoFont));
  }, [me]);

  // The signed-in user's theme is the source of truth; signed-out screens keep
  // the last one from localStorage.
  const theme = me?.user?.theme;
  useEffect(() => {
    if (theme) applyUiTheme(theme);
  }, [theme]);

  const updateUser = useCallback((patch: Partial<User>) => {
    setMe((current) => (current?.user ? { ...current, user: { ...current.user, ...patch } } : current));
  }, []);

  const signOut = useCallback(() => {
    post('/auth/logout', {}).catch(() => undefined);
    setMe((current) => (current ? { ...current, user: null, identities: [], connections: [] } : current));
  }, []);

  if (loading) {
    return (
      <div className="centered">
        <Spinner size="large" aria-label="Loading" />
      </div>
    );
  }

  if (!me?.user) return <Login providers={me?.providers ?? ['email']} onSignedIn={refresh} />;

  return (
    <AppContext.Provider value={{ githubOAuthAppUrl: me.githubOAuthAppUrl, user: me.user, updateUser }}>
      <BrowserRouter basename={basename}>
        <Shell user={me.user} onSignOut={signOut}>
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/review-sets/new" element={<ReviewSetFormPage />} />
            <Route path="/review-sets/:id" element={<ReviewSetPage />} />
            <Route path="/review-sets/:id/settings" element={<ReviewSetFormPage />} />
            <Route path="/review-sets/:id/merge" element={<MergePage />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Shell>
      </BrowserRouter>
    </AppContext.Provider>
  );
}
