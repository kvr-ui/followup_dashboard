import { useCallback, useEffect, useState } from 'react';
import Login from './components/Login';
import Dashboard from './components/Dashboard';
import { api, getToken, setToken } from './api';
import Toaster from './components/ui/Toaster';
import Spinner from './components/ui/Spinner';

export default function App() {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [unreachable, setUnreachable] = useState(false);

  // Restore the session if a token is present. api() drops the token itself on a
  // 401; any other failure (server restarting, no network) keeps it, so the user
  // can retry instead of logging in again.
  const restore = useCallback(async () => {
    setLoading(true);
    setUnreachable(false);
    if (getToken()) {
      try {
        const { user } = await api('/api/auth/me');
        setUser(user);
      } catch {
        setUnreachable(Boolean(getToken()));
      }
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    restore();
  }, [restore]);

  function handleLogout() {
    setToken(null);
    setUser(null);
  }

  if (loading) return <Spinner />;
  if (unreachable) {
    return (
      <div className="login-wrap">
        <div className="login-card">
          <div className="error">Can’t reach the server right now. You are still logged in.</div>
          <button onClick={restore}>Try again</button>
        </div>
      </div>
    );
  }
  return (
    <>
      {user ? <Dashboard user={user} onLogout={handleLogout} /> : <Login onLogin={setUser} />}
      <Toaster />
    </>
  );
}
