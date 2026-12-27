import { useState } from 'react';
import Spinner from './Spinner';

// Loading state for a view's figures. Its direct children are covered, except the
// filters, tabs and errors (see .load-scope in components.css), so a filter can
// still be changed mid-load. Adds no box of its own to the layout.
//
//   first load     nothing to show yet: hidden, with a spinner in their place
//   filter change  the old figures are blurred, with a spinner over them
//   failed         hidden
export default function LoadScope({ busy, failed = false, children }) {
  const [settled, setSettled] = useState(!busy);
  if (!busy && !settled) setSettled(true);

  const hidden = failed || (busy && !settled);
  return (
    <div className={hidden ? 'load-scope load-hidden' : 'load-scope'} aria-busy={busy}>
      {children}
      {busy && <Spinner className={hidden ? '' : 'spinner-over'} />}
    </div>
  );
}
