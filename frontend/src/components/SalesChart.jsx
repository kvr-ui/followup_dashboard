import { axisTicks } from '../salesStats';
import { formatDay, formatRupeesShort, formatRupeesWhole, monthLabel } from '../format';

const sales = (n) => `${n} sale${n === 1 ? '' : 's'}`;

/** "₹2.5L", "₹50K": axis steps are round, so no spare decimals. */
function tick(v) {
  if (v >= 1e7) return `₹${+(v / 1e7).toFixed(2)}Cr`;
  if (v >= 1e5) return `₹${+(v / 1e5).toFixed(2)}L`;
  if (v >= 1e3) return `₹${+(v / 1e3).toFixed(2)}K`;
  return `₹${v}`;
}

/**
 * Sale value over time: a column per day or month, stacked by rep. Hover or focus
 * a column for its figures; click it to open that day or month.
 *
 * @param columns  chartColumns() from salesStats
 * @param reps     [{ key, name, color }] in their fixed order
 */
export function SalesColumns({ columns, unit, reps, showReps, onPick }) {
  const ticks = axisTicks(Math.max(0, ...columns.map((c) => c.value)));
  const top = ticks[ticks.length - 1] || 1;
  const best = columns.reduce((a, c) => (c.value > a.value ? c : a), columns[0]);
  const labelAll = columns.length <= 12;
  const long = (key) => (unit === 'day' ? formatDay(key) : monthLabel(key));
  const inUse = reps.filter((r) => columns.some((c) => c.reps.get(r.key)?.value > 0));

  return (
    <div>
      {showReps && inUse.length > 1 && (
        <div className="sc-legend">
          {inUse.map((r) => (
            <span key={r.key}>
              <i style={{ background: r.color }} />
              {r.name}
            </span>
          ))}
        </div>
      )}
      <div className="sc-scroll">
        <div className="sc-plot" style={{ minWidth: 60 + columns.length * (unit === 'day' ? 20 : 44) }}>
          {ticks.map((t) => (
            <div key={t} className="sc-grid" style={{ '--y': t / top }}>
              <span>{tick(t)}</span>
            </div>
          ))}
          <div className="sc-cols">
            {columns.map((c, i) => {
              const parts = reps.filter((r) => c.reps.has(r.key));
              const text = `${long(c.key)}: ${formatRupeesWhole(c.value)}, ${sales(c.count)}`;
              return (
                <button key={c.key} type="button" className="sc-col" disabled={!c.count} aria-label={text} onClick={() => onPick(c.key)}>
                  <span className="sc-stack" style={{ height: `${(c.value / top) * 100}%` }}>
                    {c.value > 0 && (labelAll || c === best) && <b className="sc-cap">{formatRupeesShort(c.value)}</b>}
                    {parts
                      .filter((r) => c.reps.get(r.key).value > 0)
                      .map((r) => (
                        <i key={r.key} style={{ flexGrow: c.reps.get(r.key).value, background: r.color }} />
                      ))}
                  </span>
                  <span className="sc-x">{unit === 'day' ? Number(c.key.slice(8)) : monthLabel(c.key).replace(/ \d\d(\d\d)$/, " '$1")}</span>
                  {c.count > 0 && (
                    <span className={`sc-tip${i >= columns.length / 2 ? ' left' : ''}`} aria-hidden="true">
                      <span className="sc-tip-head">{long(c.key)}</span>
                      <strong>{formatRupeesWhole(c.value)}</strong> {sales(c.count)}
                      {showReps &&
                        parts.map((r) => (
                          <span key={r.key} className="sc-tip-row">
                            <i style={{ background: r.color }} />
                            <strong>{formatRupeesWhole(c.reps.get(r.key).value)}</strong> {r.name}
                          </span>
                        ))}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Each rep's sale value in the period, highest first. Click a rep to filter the page. */
export function RepBars({ reps, total, selected, onPick }) {
  const max = Math.max(1, ...reps.map((r) => r.value));
  return (
    <div className="sr-list">
      {reps.map((r) => {
        const on = selected === r.key;
        return (
          <button
            key={r.key}
            type="button"
            className={`sr-row${selected && !on ? ' dim' : ''}`}
            aria-pressed={on}
            title={on ? 'Show every rep' : `Only ${r.name}`}
            onClick={() => onPick(on ? '' : r.key)}
          >
            <span className="sr-name">{r.name}</span>
            <strong className="sr-value">{formatRupeesWhole(r.value)}</strong>
            <span className="sr-track">
              <i style={{ width: `${(r.value / max) * 100}%`, background: r.color }} />
            </span>
            <span className="sr-meta">
              {sales(r.count)}
              {total > 0 && ` · ${Math.round((r.value / total) * 100)}%`}
            </span>
          </button>
        );
      })}
    </div>
  );
}
