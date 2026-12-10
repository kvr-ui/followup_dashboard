import { formatCount } from '../../format';
import DataTable from '../ui/DataTable';
import { courseMatrix, heat } from '../../pitchStats';

// Rep × course category: one column per course, however many Bigin has.
//
// The grid scrolls sideways inside its card while the rep column stays pinned
// (and the Total column pinned on the right), so with 9 or 30 courses every
// number still sits next to whose it is. Cells are tinted by count so the busy
// rep/course pairs show at a glance; the figure is always printed too.
//
// Clicking a cell narrows the page to that rep AND course; a column header to
// that course; a rep name to that rep (admins).
// 8% … 50% of the accent over white: one hue, light → dark, and capped so the
// figure printed in ink stays readable on the darkest cell.
const heatPct = (h) => `${Math.round(8 + h * 42)}%`;

/** The scale key for the grid's shading: "Fewer ▢▢▢▢▢ More", with the busiest count. */
export function HeatLegend({ max }) {
  if (!max) return null;
  return (
    <div className="pm-legend" aria-label={`Shading: darker means more pitches, up to ${max}`}>
      <span>Fewer</span>
      {[0.2, 0.4, 0.6, 0.8, 1].map((h) => (
        <span key={h} className="pm-swatch" style={{ '--heat': heatPct(Math.sqrt(h)) }} />
      ))}
      <span>More</span>
      <span className="subtle">· max {formatCount(max)}</span>
    </div>
  );
}

export default function CourseMatrix({ res, isAdmin, owner, course, onPick }) {
  const m = courseMatrix(res);
  if (!m.columns.length) return null;

  const pick = (o, c) => onPick({ owner: o, course: c });

  return (
    <DataTable className="pitch-matrix">
      <thead>
        <tr>
          <th className="pm-rep">{isAdmin ? 'Rep' : 'You'}</th>
          {m.columns.map((c) => (
            <th
              key={c.key}
              className={`num pm-course${course === c.key ? ' pm-on' : ''}`}
              title={`${c.label}: ${c.total} pitch${c.total === 1 ? '' : 'es'} — click to filter`}
              onClick={() => pick(owner, course === c.key ? '' : c.key)}
            >
              <span>{c.label}</span>
            </th>
          ))}
          <th className="num pm-total">Total</th>
        </tr>
      </thead>
      <tbody>
        {m.rows.map((r) => (
          <tr key={r.key} className={owner === r.key ? 'selected' : undefined}>
            <th
              scope="row"
              className={`pm-rep${isAdmin ? ' pm-click' : ''}`}
              onClick={isAdmin ? () => pick(owner === r.key ? '' : r.key, course) : undefined}
            >
              {r.ownerEmail ? r.name : <span className="badge badge-high">Unassigned</span>}
            </th>
            {r.cells.map((n, i) => {
              const c = m.columns[i];
              const h = heat(n, m.max);
              return (
                <td
                  key={c.key}
                  className={`num pm-cell${n ? '' : ' subtle'}`}
                  style={h ? { '--heat': heatPct(h) } : undefined}
                  title={n ? `${r.name} · ${c.label}: ${n}` : undefined}
                  onClick={n ? () => pick(isAdmin ? r.key : owner, c.key) : undefined}
                  tabIndex={n ? 0 : undefined}
                  onKeyDown={
                    n
                      ? (e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            pick(isAdmin ? r.key : owner, c.key);
                          }
                        }
                      : undefined
                  }
                  aria-label={n ? `${r.name}, ${c.label}: ${n} pitches` : undefined}
                >
                  {n ? formatCount(n) : '·'}
                </td>
              );
            })}
            <td className="num pm-total">
              <b>{formatCount(r.total)}</b>
            </td>
          </tr>
        ))}
      </tbody>
      {m.rows.length > 1 && (
        <tfoot>
          <tr>
            <th scope="row" className="pm-rep">
              Total
            </th>
            {m.columns.map((c) => (
              <td key={c.key} className="num">
                <b>{formatCount(c.total)}</b>
              </td>
            ))}
            <td className="num pm-total">
              <b>{formatCount(m.grandTotal)}</b>
            </td>
          </tr>
        </tfoot>
      )}
    </DataTable>
  );
}
