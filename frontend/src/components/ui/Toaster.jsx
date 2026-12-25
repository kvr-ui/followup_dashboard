import { useEffect, useState } from 'react';
import { subscribeToasts, toast } from '../../toast';

// Renders the toasts raised through src/toast.js. Mounted once, in App.
// role=status / role=alert so screen readers announce them.
export default function Toaster() {
  const [items, setItems] = useState([]);
  useEffect(() => subscribeToasts(setItems), []);

  return (
    <div className="toaster" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`} role={t.kind === 'error' ? 'alert' : 'status'}>
          <span className="toast-icon" aria-hidden="true">
            {t.kind === 'success' ? '✓' : t.kind === 'error' ? '!' : t.kind === 'loading' ? '' : 'i'}
          </span>
          <span className="toast-msg">{t.message}</span>
          {t.kind !== 'loading' && (
            <button className="toast-close" aria-label="Dismiss" onClick={() => toast.dismiss(t.id)}>
              ×
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
