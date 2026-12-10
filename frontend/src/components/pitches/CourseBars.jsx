import { formatCount } from '../../format';

// Pitches per course category: ranked horizontal bars, largest first, one hue
// (the courses have no order, so colour carries nothing — length does). "No
// course" sits last in the neutral grey. Each row is a button: click to filter
// the whole page by that course; click again to clear.
//
// The figures sit beside the bar (count, share, won), so nothing is read off the
// bar alone, and the same numbers are in the CSV and the deals table.
export default function CourseBars({ courses, selected, onPick }) {
  const max = Math.max(1, ...courses.map((c) => c.pitches));
  return (
    <div className="cb-list" role="list">
      <div className="cb-head" aria-hidden="true">
        <span>Course category</span>
        <span />
        <span className="num">Pitches</span>
        <span className="num">Share</span>
        <span className="num">Won</span>
      </div>
      {courses.map((c) => {
        const key = c.course ?? '__none';
        const on = selected === key;
        const name = c.course ?? 'No course';
        return (
          <button
            key={key}
            type="button"
            role="listitem"
            className={`cb-row${on ? ' is-on' : ''}${c.course ? '' : ' is-none'}`}
            aria-pressed={on}
            title={on ? 'Show every course' : `Only ${name}`}
            aria-label={`${name}: ${c.pitches} pitches, ${c.share}% of all, ${c.won} won`}
            onClick={() => onPick(on ? '' : key)}
          >
            <span className="cb-name">{name}</span>
            <span className="cb-track" aria-hidden="true">
              <span className="cb-bar" style={{ width: `${(c.pitches / max) * 100}%` }} />
            </span>
            <span className="num cb-count">{formatCount(c.pitches)}</span>
            <span className="num subtle">{c.share == null ? '—' : `${c.share}%`}</span>
            <span className="num subtle">{formatCount(c.won)}</span>
          </button>
        );
      })}
    </div>
  );
}
