import DataTable from '../ui/DataTable';
import { formatCount, formatDay } from '../../format';
import { topCourse } from '../../pitchStats';

const pct = (v) => (v == null ? '—' : `${v}%`);

// One row per rep. The pitch count carries a thin bar (one hue, shared scale) so
// the ranking reads at a glance; every other figure is a plain column. Admins
// click a rep to narrow the page to them.
export default function RepTable({ reps, owner, onPick, clickable }) {
  const max = Math.max(1, ...reps.map((r) => r.pitches));
  return (
    <DataTable className="rt-table">
      <thead>
        <tr>
          <th>Rep</th>
          <th className="rt-pitches">Pitches</th>
          <th className="num">Leads</th>
          <th className="num">Won</th>
          <th className="num">Won %</th>
          <th className="num">Open</th>
          <th className="num">Lost</th>
          <th>Last pitch</th>
          <th>Top course</th>
        </tr>
      </thead>
      <tbody>
        {reps.map((r) => {
          const key = r.ownerEmail || '__unassigned';
          const on = owner === key;
          const top = topCourse(r);
          return (
            <tr
              key={key}
              className={`${clickable ? 'clickable-row' : ''}${on ? ' selected' : ''}${r.pitches ? '' : ' rt-zero'}`}
              onClick={clickable ? () => onPick(on ? '' : key) : undefined}
              title={clickable ? (on ? 'Show every rep' : `Only ${r.ownerName}`) : undefined}
            >
              <td className="rt-name">{r.ownerEmail ? r.ownerName : <span className="badge badge-high">Unassigned</span>}</td>
              <td className="rt-pitches">
                <div className="rt-cell">
                  <span className="rt-count">{formatCount(r.pitches)}</span>
                  <span className="rt-track" aria-hidden="true">
                    {r.pitches > 0 && <span className="rt-bar" style={{ width: `${(r.pitches / max) * 100}%` }} />}
                  </span>
                </div>
              </td>
              <td className="num">{formatCount(r.leads)}</td>
              <td className="num">{formatCount(r.won)}</td>
              <td className="num">{pct(r.conversion)}</td>
              <td className="num">{formatCount(r.open)}</td>
              <td className="num">{formatCount(r.lost)}</td>
              <td className="subtle">{r.lastPitchedDate ? formatDay(r.lastPitchedDate) : '—'}</td>
              <td className="rt-top">
                {top ? (
                  <>
                    {top.name} <span className="subtle">· {formatCount(top.count)}</span>
                  </>
                ) : (
                  <span className="subtle">—</span>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </DataTable>
  );
}
