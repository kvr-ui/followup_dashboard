// Covers a view's old figures while a new filter is loading. Its direct children
// are blurred (hidden if the load failed), except the filters, tabs and errors (see .load-scope in
// components.css), so a filter can still be changed mid-load. Adds no box of its
// own to the layout.
export default function LoadScope({ busy, failed = false, children }) {
  return (
    <div className={failed ? 'load-scope load-failed' : 'load-scope'} aria-busy={busy}>
      {children}
    </div>
  );
}
