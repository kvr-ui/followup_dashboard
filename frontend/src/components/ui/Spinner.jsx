// The one loading spinner. `small` sits inside a panel or drawer; the default
// fills the space where a page's figures or list will appear.
export default function Spinner({ label = 'Loading…', small = false, className = '' }) {
  return (
    <div className={`spinner${small ? ' spinner-small' : ''}${className ? ` ${className}` : ''}`} role="status">
      <span className="spinner-ring" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

// A list filtered in the browser. While the rows for a new filter are being
// drawn, the old ones are hidden (not unmounted, which would itself be slow).
// Pair it with useDeferredValue on the filters and a memoised list.
export function ListLoader({ busy, children }) {
  return (
    <>
      {busy && <Spinner className="spinner-now" />}
      <div hidden={busy} aria-busy={busy}>
        {children}
      </div>
    </>
  );
}
