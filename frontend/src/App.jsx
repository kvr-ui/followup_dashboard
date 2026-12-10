import { useEffect, useState } from 'react';
import Login from './components/Login';
import Dashboard from './components/Dashboard';
import { api, getToken, setToken } from './api';
import Toaster from './components/ui/Toaster';

export default function App() {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  // Restore the session on load if a token is present.
  useEffect(() => {
    (async () => {
      if (getToken()) {
        try {
          const { user } = await api('/api/auth/me');
          setUser(user);
        } catch {
          setToken(null);
        }
      }
      setLoading(false);
    })();
  }, []);

  function handleLogout() {
    setToken(null);
    setUser(null);
  }

  if (loading) return null;
  return (
    <>
      {user ? <Dashboard user={user} onLogout={handleLogout} /> : <Login onLogin={setUser} />}
      <Toaster />
    </>
  );
}
