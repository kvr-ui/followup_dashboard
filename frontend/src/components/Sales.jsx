import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { useLoad } from '../useLoad';
import { rowPhoneKey } from '../route';
import { formatDay, formatRupeesWhole, monthLabel } from '../format';
import { NO_DATE, chartColumns, periodSlice, repOrder, saleRep, salesGrid, salesTotal } from '../salesStats';
import { localIso } from '../pitchStats';
import { RepBars, SalesColumns } from './SalesChart';
import LoadScope from './ui/LoadScope';
import LeadLink from './LeadLink';
import CopyButton from './CopyButton';
import FilterBar from './ui/FilterBar';
import DataTable from './ui/DataTable';
import Section from './ui/Section';
import StatCard, { StatGrid } from './ui/StatCard';
import EmptyState from './ui/EmptyState';
import '../styles/views/deals.css';

const monthName = (key) => (key === NO_DATE ? 'No closing date' : monthLabel(key));

const VIEWS = [
  { id: 'day', label: 'Day' },
  { id: 'month', label: 'Month' },
  { id: '6m', label: '6 months' },
  { id: '1y', label: '1 year' },
  { id: 'all', label: 'All time' },
];

// One colour per rep, in this order (checked for colour-blind readers). Past
// eight reps the rest share grey; their names are still in the tooltip and list.
const COLORS = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
const OTHER_COLOR = '#858c9b';

const sales = (n) => `${n} sale${n === 1 ? '' : 's'}`;

/** One amount in the month table; click it to list the sales behind it. */
function Cell({ cell, on, label, onPick }) {
  if (!cell.count) return <td className="num subtle">—</td>;
  return (
    <td className="num">
      <button type="button" className={`sales-cell${on ? ' on' : ''}`} aria-pressed={on} title={`List ${label}`} onClick={onPick}>
        {formatRupeesWhole(cell.value)}
        <span className="sales-count">{sales(cell.count)}</span>
      </button>
    </td>
  );
}

/**
 * Closed with Sale, month by month and rep by rep, with the deals behind each
 * total. The month is the deal's Closing Date and the value its Amount, both from
 * Bigin. One period and one rep filter drive the cards, the chart and the deal
 * list; the month table always shows every month. Reps see their own sales only (scoped by the server).
 */
export default function Sales({ isAdmin }) {
  const [res, setRes] = useState(null);
  const [view, setView] = useState('month');
  const [month, setMonth] = useState(null); // null = not chosen yet: the newest month with a sale
  const [day, setDay] = useState(() => localIso(new Date()));
  const [rep, setRep] = useState('');
  const [loading, run, failed] = useLoad();
  const [error, setError] = useState('');
  const list = useRef(null);

  const load = useCallback(() => run(() => api('/api/sales'), setRes, setError), [run]);
  useEffect(() => {
    load();
  }, [load]);

  const rows = useMemo(() => res?.data || [], [res]);
  const grid = useMemo(() => salesGrid(rows), [rows]);
  const picked = month ?? grid.months[0]?.key ?? '';

  const slice = useMemo(() => periodSlice({ view, month: picked, day }, rows), [view, picked, day, rows]);
  const inPeriod = useMemo(() => rows.filter(slice.has), [rows, slice]);
  const shown = useMemo(() => inPeriod.filter((r) => !rep || saleRep(r) === rep), [inPeriod, rep]);
  const total = salesTotal(shown);

  // Colours come from every sale ever, so no filter can change a rep's colour.
  const colorOf = useMemo(() => new Map(repOrder(rows).map((k, i) => [k, COLORS[i] || OTHER_COLOR])), [rows]);
  const chartReps = [...colorOf].map(([key, color]) => ({ key, color, name: grid.reps.find((r) => r.key === key).name }));
  const columns = useMemo(() => chartColumns(shown, slice), [shown, slice]);
  const period = useMemo(() => salesGrid(inPeriod), [inPeriod]);
  const periodReps = period.reps.map((r) => ({ ...r, color: colorOf.get(r.key) }));
  const undated = view === 'all' ? shown.length - columns.reduce((n, c) => n + c.count, 0) : 0;
  const hasColumns = slice.columns.length > 0;

  const openMonth = (m) => {
    setView(m ? 'month' : 'all');
    if (m) setMonth(m);
  };
  const openDay = (d) => {
    setView('day');
    setDay(d);
  };
  const pick = (m, r) => {
    openMonth(m);
    setRep(r);
    // The list is below the month table, usually off screen.
    requestAnimationFrame(() => list.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };
  const isOn = (m, r) => rep === r && (m ? view === 'month' && picked === m : view === 'all');

  const repName = grid.reps.find((r) => r.key === rep)?.name;
  const span = hasColumns ? `${monthName(slice.columns[0])} – ${monthName(slice.columns[slice.columns.length - 1])}` : '';
  const periodName = { day: formatDay(day), month: monthName(picked), all: 'All time' }[view] || span;
  const title = `${periodName}${repName ? ` · ${repName}` : ''}`;

  return (
    <LoadScope busy={loading} failed={failed}>
      <FilterBar>
        <div className="tabs sales-periods" role="group" aria-label="Period">
          {VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              className={view === v.id ? 'tab active' : 'tab'}
              aria-pressed={view === v.id}
              onClick={() => setView(v.id)}
            >
              {v.label}
            </button>
          ))}
        </div>
        {view === 'day' && (
          <label>
            Date
            <input type="date" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} />
          </label>
        )}
        {view === 'month' && (
          <label>
            Month
            <select value={picked} onChange={(e) => setMonth(e.target.value)}>
              {grid.months.map((m) => (
                <option key={m.key} value={m.key}>
                  {monthName(m.key)}
                </option>
              ))}
            </select>
          </label>
        )}
        {isAdmin && (
          <label>
            Salesperson
            <select value={rep} onChange={(e) => setRep(e.target.value)}>
              <option value="">All</option>
              {grid.reps.map((r) => (
                <option key={r.key} value={r.key}>
                  {r.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </FilterBar>

      {error && <div className="error">{error}</div>}

      <StatGrid>
        <StatCard label="Total sale value" value={formatRupeesWhole(total.value)} hint={title} tone="green" />
        <StatCard label="Closed with Sale" value={total.count} hint={title} />
        {total.missing > 0 && (
          <StatCard label="Sales with no amount" value={total.missing} hint="Fill in Amount in Bigin" tone="red" />
        )}
      </StatGrid>

      {rows.length === 0 ? (
        !loading && (
          <EmptyState title="No sales yet">A deal appears here once its stage is Closed with Sale in Bigin.</EmptyState>
        )
      ) : (
        <>
          {(hasColumns || (isAdmin && periodReps.length > 0)) && (
            <div className={`sales-charts${hasColumns && isAdmin ? '' : ' single'}`}>
              {hasColumns && (
                <Section
                  title={`Sale value by ${slice.unit}`}
                  meta={`${title} · click a column to open that ${slice.unit}${
                    undated ? ` · ${sales(undated)} with no closing date not on the chart` : ''
                  }`}
                >
                  {total.value > 0 ? (
                    <SalesColumns
                      columns={columns}
                      unit={slice.unit}
                      reps={chartReps}
                      showReps={isAdmin}
                      onPick={slice.unit === 'day' ? openDay : openMonth}
                    />
                  ) : (
                    <EmptyState title="No sale value in this period" />
                  )}
                </Section>
              )}
              {isAdmin && (
                <Section title="Sale value by rep" meta={periodName}>
                  {periodReps.length > 0 ? (
                    <RepBars reps={periodReps} total={period.total.value} selected={rep} onPick={setRep} />
                  ) : (
                    <EmptyState title="No sales in this period" />
                  )}
                </Section>
              )}
            </div>
          )}

          <Section title="Sales by month" meta="Click an amount to list its deals below" flush className="sales-section">
            <DataTable>
              <thead>
                <tr>
                  <th>Month</th>
                  {isAdmin && grid.reps.map((r) => <th key={r.key} className="num">{r.name}</th>)}
                  <th className="num">Total</th>
                </tr>
              </thead>
              <tbody>
                {grid.months.map((m) => (
                  <tr key={m.key}>
                    <td className="deals-lead deals-nowrap">{monthName(m.key)}</td>
                    {isAdmin &&
                      m.cells.map((c, i) => (
                        <Cell
                          key={grid.reps[i].key}
                          cell={c}
                          on={isOn(m.key, grid.reps[i].key)}
                          label={`${grid.reps[i].name}, ${monthName(m.key)}`}
                          onPick={() => pick(m.key, grid.reps[i].key)}
                        />
                      ))}
                    <Cell cell={m} on={isOn(m.key, '')} label={monthName(m.key)} onPick={() => pick(m.key, '')} />
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td>All months</td>
                  {isAdmin &&
                    grid.reps.map((r) => (
                      <Cell key={r.key} cell={r} on={isOn('', r.key)} label={`${r.name}, all months`} onPick={() => pick('', r.key)} />
                    ))}
                  <Cell cell={grid.total} on={isOn('', '')} label="all sales" onPick={() => pick('', '')} />
                </tr>
              </tfoot>
            </DataTable>
          </Section>

          <div ref={list} className="sales-list">
            <Section title={title} meta={`${sales(total.count)} · ${formatRupeesWhole(total.value)}`} flush className="sales-section">
              {shown.length === 0 ? (
                <EmptyState title="No sales in this period" />
              ) : (
                <DataTable>
                  <thead>
                    <tr>
                      <th>Closed</th>
                      <th>Lead</th>
                      <th>Phone</th>
                      <th>Course</th>
                      {isAdmin && <th>Salesperson</th>}
                      <th className="num">Sale value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((r) => (
                      <tr key={r.id}>
                        <td className="deals-nowrap">{formatDay(r.closingDate)}</td>
                        <td className="deals-lead">
                          <LeadLink phoneKey={rowPhoneKey(r, r.contactPhone)}>{r.contactName || r.dealName || '—'}</LeadLink>
                        </td>
                        <td>
                          {r.contactPhone || r.phoneKey ? (
                            <span className="deals-phone">
                              {r.contactPhone || r.phoneKey}
                              <CopyButton text={r.contactPhone || r.phoneKey} />
                            </span>
                          ) : (
                            <span className="subtle">—</span>
                          )}
                        </td>
                        <td className="subtle">{r.products.join(', ') || r.dealName || '—'}</td>
                        {isAdmin && <td>{r.ownerName || r.ownerEmail || 'Unassigned'}</td>}
                        <td className="num">
                          {r.amount ? formatRupeesWhole(r.amount) : <span className="deals-due">No amount</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td colSpan={isAdmin ? 5 : 4}>Total</td>
                      <td className="num">{formatRupeesWhole(total.value)}</td>
                    </tr>
                  </tfoot>
                </DataTable>
              )}
            </Section>
          </div>
        </>
      )}

      <p className="subtle deals-note">
        A sale counts in the month of its <strong>Closing Date</strong>, at its full <strong>Amount</strong> in Bigin,
        including any instalments still to be paid.
      </p>
    </LoadScope>
  );
}
