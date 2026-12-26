import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { useLoad } from '../useLoad';
import LoadScope from './ui/LoadScope';
import CopyButton from './CopyButton';
import PageHeader from './ui/PageHeader';
import FilterBar from './ui/FilterBar';
import DataTable from './ui/DataTable';
import StatCard, { StatGrid } from './ui/StatCard';
import EmptyState from './ui/EmptyState';
import Icon from './ui/Icon';
import SyncButton from './ui/SyncButton';
import { openLead } from '../route';
import { LEAD_STATES, LEAD_STATUS, formatCount, formatDay, relativeTime } from '../adStats';
import { parseDueDate, startOfToday } from '../taskStats';
import { statusClass } from '../utils';
import { formatDateTime } from '../format';
import { STAGE, STAGES } from '../labels';
import { ClosedTag, PitchResultTag, TemperatureTag } from './lead/PitchTags';
import { PITCH_COMPLETION, LEAD_TEMPERATURE } from '../pitchReview';
import '../styles/views/deals.css';

// The Leads tab — every person the dashboard knows about, one row each, whatever
// tab they first turned up in. A click opens the full lead page.
//
// Admins see everyone. A rep sees their own leads plus the ones nobody owns yet;
// the server pins that scope (GET /api/leads-list), this component only asks.
// Filtering, sorting and paging are server-side, so the list stays light however
// many leads there are.

const PAGE_SIZE = 50;

const EMPTY_FILTERS = {
  q: '',
  status: '',
  stage: '',
  source: '',
  owner: '', // email, or '__unassigned'
  from: '',
  to: '',
  pitched: '', // 'yes' | 'no'
  pitchedFrom: '',
  pitchedTo: '',
  course: '', // a Course Category, or '__none'
  pitchResult: '', // AI pitch result, or an unreviewed bucket: '__pending' (deal open) | '__won' | '__lost'
  temperature: '', // AI lead temperature, or '__none'
  sort: 'lastActivity',
};

// The pitch rolled up from the lead's deals, in two short lines so every row keeps
// the same height on any screen:
//   Pitched  Partial  ▂▄▆ Warm        ← status + the AI review's result and temperature
//                                       (closed deals: "Closed with / without sale" instead)
//   21 Dec 2026 · FS - 11             ← latest pitch day · course(s)
function Pitch({ row }) {
  if (!row.pitched && !row.courses?.length) return <span className="subtle">—</span>;
  const review = row.pitchReview;
  const details = [
    row.pitchedDate && `${formatDay(row.pitchedDate)}${row.pitchedDateAssumed ? ' (deal created)' : ''}`,
    row.courses?.length > 0 && row.courses.join(', '),
  ].filter(Boolean);
  return (
    <div className="lead-pitch">
      <div className="lead-pitch-line">
        {row.pitched ? <span className="badge status-not-started">Pitched</span> : <span className="subtle">Not pitched</span>}
        {review && <PitchResultTag value={review.result} mini />}
        {review && <TemperatureTag value={review.temperature} mini />}
        {!review?.temperature && <ClosedTag outcome={row.pitchedDealState} />}
      </div>
      {details.length > 0 && (
        <div
          className="subtle lead-pitch-details"
          title={row.pitchedDateAssumed ? 'No Pitched Date in Bigin — the day the deal was created' : undefined}
        >
          {details.join(' · ')}
        </div>
      )}
    </div>
  );
}

function FollowUp({ value }) {
  const due = parseDueDate(value);
  if (!due) return <span className="subtle">—</span>;
  const overdue = due < startOfToday();
  return (
    <span className={overdue ? 'deals-overdue' : undefined}>
      {formatDay(value)}
      {overdue && <div className="subtle">overdue</div>}
    </span>
  );
}

export default function Leads({ isAdmin }) {
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  // The search box is debounced into `filters.q`, so typing doesn't fire a
  // request per keystroke.
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [res, setRes] = useState(null);
  const [loading, run, failed] = useLoad();
  const [error, setError] = useState('');

  useEffect(() => {
    const t = setTimeout(() => {
      setFilters((f) => (f.q === search ? f : { ...f, q: search }));
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const set = (key) => (e) => {
    setFilters((f) => ({ ...f, [key]: e.target.value }));
    setPage(1);
  };

  const load = useCallback(() => {
    const params = new URLSearchParams({ page: String(page), limit: String(PAGE_SIZE) });
    for (const [k, v] of Object.entries(filters)) {
      if (!v) continue;
      if (k === 'owner' && v === '__unassigned') params.set('unassigned', '1');
      else params.set(k, v);
    }
    return run(() => api(`/api/leads-list?${params}`), setRes, setError);
  }, [run, filters, page]);

  useEffect(() => {
    load();
  }, [load]);

  const rows = res?.rows || [];
  const facets = res?.facets;
  const total = res?.total ?? 0;
  const pages = Math.max(Math.ceil(total / PAGE_SIZE), 1);

  // A summary card doubles as a status filter; clicking the active one clears it.
  const focusState = (state) => {
    setFilters((f) => ({ ...f, status: f.status === state ? '' : state }));
    setPage(1);
  };

  const focusStage = (stage) => {
    setFilters((f) => ({ ...f, stage: f.stage === stage ? '' : stage }));
    setPage(1);
  };

  return (
    <LoadScope busy={loading} failed={failed}>
      <StatGrid>
        <StatCard
          label={isAdmin ? 'All leads' : 'Your leads + unassigned'}
          value={facets ? formatCount(facets.total) : '—'}
          onClick={() => focusState('')}
        />
        {LEAD_STATES.map((s) => (
          <StatCard
            key={s}
            label={LEAD_STATUS[s].label}
            value={facets ? formatCount(facets.byState[s]) : '—'}
            title={LEAD_STATUS[s].hint}
            active={filters.status === s}
            onClick={() => focusState(s)}
          />
        ))}
      </StatGrid>

      <StatGrid>
        {STAGES.map((s) => (
          <StatCard
            key={s}
            label={STAGE[s].label}
            value={facets?.byStage ? formatCount(facets.byStage[s]) : '—'}
            title={STAGE[s].hint}
            active={filters.stage === s}
            onClick={() => focusStage(s)}
          />
        ))}
      </StatGrid>

      <FilterBar>
        <label>
          Search
          <input
            type="text"
            placeholder="Name or phone"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <label>
          Status
          <select value={filters.status} onChange={set('status')}>
            <option value="">All</option>
            {LEAD_STATES.map((s) => (
              <option key={s} value={s}>
                {LEAD_STATUS[s].label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Stage
          <select value={filters.stage} onChange={set('stage')}>
            <option value="">All</option>
            {STAGES.map((s) => (
              <option key={s} value={s}>
                {STAGE[s].label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Source
          <select value={filters.source} onChange={set('source')}>
            <option value="">All</option>
            {(facets?.sources || []).map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <label>
          Owner
          <select value={filters.owner} onChange={set('owner')}>
            <option value="">All</option>
            <option value="__unassigned">Unassigned ({facets?.unassigned ?? 0})</option>
            {isAdmin &&
              (facets?.owners || []).map((o) => (
                <option key={o.email} value={o.email}>
                  {o.name}
                </option>
              ))}
          </select>
        </label>
        <label>
          Created from
          <input type="date" value={filters.from} onChange={set('from')} />
        </label>
        <label>
          to
          <input type="date" value={filters.to} onChange={set('to')} />
        </label>
        <label>
          Pitched
          <select value={filters.pitched} onChange={set('pitched')}>
            <option value="">All</option>
            <option value="yes">Yes ({facets?.byPitched?.yes ?? 0})</option>
            <option value="no">No ({facets?.byPitched?.no ?? 0})</option>
          </select>
        </label>
        <label>
          Pitched from
          <input type="date" value={filters.pitchedFrom} onChange={set('pitchedFrom')} />
        </label>
        <label>
          to
          <input type="date" value={filters.pitchedTo} onChange={set('pitchedTo')} />
        </label>
        <label>
          Course category
          <select value={filters.course} onChange={set('course')}>
            <option value="">All</option>
            <option value="__none">No course ({facets?.noCourse ?? 0})</option>
            {/* The chosen course can vanish from the facets (its last deal deleted
                or changed) — keep it listed so the select doesn't read "All"
                while still filtering. */}
            {filters.course &&
              filters.course !== '__none' &&
              !(facets?.courses || []).some((c) => c.name === filters.course) && (
                <option value={filters.course}>{filters.course} (0)</option>
              )}
            {(facets?.courses || []).map((c) => (
              <option key={c.name} value={c.name}>
                {c.name} ({c.count})
              </option>
            ))}
          </select>
        </label>
        <label>
          Pitch result
          <select value={filters.pitchResult} onChange={set('pitchResult')}>
            <option value="">All</option>
            <optgroup label="AI review">
              {Object.entries(PITCH_COMPLETION).map(([k, v]) => (
                <option key={k} value={k}>
                  {v.short} ({facets?.byPitchResult?.[k] ?? 0})
                </option>
              ))}
            </optgroup>
            <optgroup label="Pitched, not reviewed">
              <option value="__pending">Deal open, review on the way ({facets?.byPitchResult?.__pending ?? 0})</option>
              <option value="__won">Closed with sale ({facets?.byPitchResult?.__won ?? 0})</option>
              <option value="__lost">Closed without sale ({facets?.byPitchResult?.__lost ?? 0})</option>
            </optgroup>
            {facets?.byPitchResult?.__unclear > 0 && (
              <option value="__unclear">Reviewed, too little to judge ({facets.byPitchResult.__unclear})</option>
            )}
          </select>
        </label>
        <label>
          Lead temperature
          <select value={filters.temperature} onChange={set('temperature')}>
            <option value="">All</option>
            <optgroup label="Deal open">
              {Object.entries(LEAD_TEMPERATURE).map(([k, v]) => (
                <option key={k} value={k} title={v.hint}>
                  {v.rank}. {v.label} ({facets?.byTemperature?.[k] ?? 0})
                </option>
              ))}
              <option value="__pending">Review on the way ({facets?.byTemperature?.__pending ?? 0})</option>
            </optgroup>
            <optgroup label="Pitched, deal closed">
              <option value="__won">Closed with sale ({facets?.byTemperature?.__won ?? 0})</option>
              <option value="__lost">Closed without sale ({facets?.byTemperature?.__lost ?? 0})</option>
            </optgroup>
            {facets?.byTemperature?.__unclear > 0 && (
              <option value="__unclear">Reviewed, too little to judge ({facets.byTemperature.__unclear})</option>
            )}
          </select>
        </label>
        <label>
          Sort
          <select value={filters.sort} onChange={set('sort')}>
            <option value="lastActivity">Last activity</option>
            <option value="created">Newest created</option>
            <option value="nextFollowUp">Next follow-up</option>
            <option value="name">Name</option>
          </select>
        </label>
        <button
          onClick={() => {
            setSearch('');
            setFilters(EMPTY_FILTERS);
            setPage(1);
          }}
        >
          Clear
        </button>
      </FilterBar>

      {error && <div className="error">{error}</div>}

      <PageHeader
        meta={
          <span id="status">
            {res ? `${formatCount(total)} lead${total === 1 ? '' : 's'} match` : 'Loading…'}
            {total > PAGE_SIZE && ` — page ${page} of ${pages}`}
          </span>
        }
        actions={
          <>
            {isAdmin && <SyncButton from="biginFull">Full Bigin sync</SyncButton>}
            <button onClick={load} disabled={loading}>
              <Icon name="refresh" size={14} />
              {loading ? 'Loading…' : 'Refresh'}
            </button>
          </>
        }
      />

      {res && !rows.length ? (
        <EmptyState title="No leads match the current filters" />
      ) : (
        <DataTable>
          <thead>
            <tr>
              <th>Lead</th>
              <th>Phone</th>
              <th>Status</th>
              <th>Stage</th>
              <th>Owner</th>
              <th>Source</th>
              <th>Pitch</th>
              <th>Next follow-up</th>
              <th>Created</th>
              <th>Last activity</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.phoneKey} className="clickable-row" onClick={() => openLead(r.phoneKey)}>
                <td className="deals-lead">
                  <a
                    href={`#/lead/${r.phoneKey}`}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      openLead(r.phoneKey);
                    }}
                  >
                    {r.name || '—'}
                  </a>
                </td>
                <td onClick={(e) => e.stopPropagation()}>
                  <span className="deals-phone">
                    {r.phone || r.phoneKey}
                    <CopyButton text={r.phone || r.phoneKey} />
                  </span>
                </td>
                <td>
                  <span className={statusClass(r.state)} title={LEAD_STATUS[r.state]?.hint}>
                    {LEAD_STATUS[r.state]?.label || r.state}
                  </span>
                </td>
                <td>
                  {STAGE[r.stage] ? (
                    <span className={`badge stage-${r.stage}`} title={STAGE[r.stage].hint}>
                      {STAGE[r.stage].label}
                    </span>
                  ) : (
                    <span className="subtle">—</span>
                  )}
                </td>
                <td>
                  {r.unassigned ? (
                    <span className="badge badge-high">Unassigned</span>
                  ) : (
                    r.ownerName || r.ownerEmail || <span className="subtle">—</span>
                  )}
                </td>
                <td>
                  {r.source || <span className="subtle">—</span>}
                  {r.campaign && <div className="subtle">{r.campaign}</div>}
                </td>
                <td>
                  <Pitch row={r} />
                </td>
                <td>
                  <FollowUp value={r.nextFollowUp} />
                </td>
                <td className="subtle">{formatDay(r.createdAt)}</td>
                <td className="subtle" title={r.lastActivity ? formatDateTime(r.lastActivity) : ''}>
                  {r.lastActivity ? relativeTime(r.lastActivity) : '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      )}

      {pages > 1 && (
        <div className="deals-pager">
          <button onClick={() => setPage((p) => p - 1)} disabled={page <= 1 || loading}>
            ← Prev
          </button>
          <span className="subtle">
            Page {page} of {pages}
          </span>
          <button onClick={() => setPage((p) => p + 1)} disabled={page >= pages || loading}>
            Next →
          </button>
        </div>
      )}
    </LoadScope>
  );
}
