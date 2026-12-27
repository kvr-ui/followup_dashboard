import { memo, useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { useLoad } from '../useLoad';
import LoadScope from './ui/LoadScope';
import DateRangeBar from './DateRangeBar';
import PageHeader from './ui/PageHeader';
import FilterBar from './ui/FilterBar';
import DataTable from './ui/DataTable';
import StatCard, { StatGrid } from './ui/StatCard';
import EmptyState from './ui/EmptyState';
import Icon from './ui/Icon';
import { openLead, rowPhoneKey } from '../route';
import {
  LEAD_STATES,
  LEAD_STATUS,
  RESOLVED_BY,
  defaultRange,
  formatCount,
  isTriagedNoCampaign,
  matchHint,
  needsTriage,
  statusState,
} from '../adStats';
import { statusClass } from '../utils';
import { formatDateTime } from '../format';
import { ListLoader } from './ui/Spinner';

// The Ad Leads tab — every captured web and Meta lead in one list, carrying the
// three facts the tab exists to answer: which campaign it came from, whether
// anybody is following it up, and whether it ended in a sale.
//
// Both worklist filters are worklists, not curiosities. "Unlinked" is the leads
// nobody is working. "Needs triage" is the ad URLs that are tagged wrong.
//
// WHY THE FILTERING IS CLIENT-SIDE
// --------------------------------
// The endpoint can serve each of these directly — `unlinked`, `unresolved` and
// `unmapped` are all real params, and `unresolved` correctly excludes leads an
// admin already triaged. We fetch the range once, unfiltered, and filter here
// anyway, for two reasons the server cannot give us: the four counts in the
// header are then exact rather than one request each, and switching a filter is
// instant instead of a round trip. The endpoint caps a page at 1,000; past that
// the header says so rather than quietly under-counting.
const PAGE_LIMIT = 1000;

const LINK_FILTERS = {
  all: () => true,
  unlinked: (l) => !l.linked,
  linked: (l) => l.linked,
};

const RESOLUTION_FILTERS = {
  all: () => true,
  resolved: (l) => Boolean(l.campaignId),
  untriaged: needsTriage,
  triaged: isTriagedNoCampaign,
};

// The endpoint takes `?status=` too, but this tab filters the fetched range in
// the browser for the reason given above — so the funnel counts in the header
// stay exact and switching between them costs nothing.
const STATUS_FILTERS = {
  all: () => true,
  ...Object.fromEntries(LEAD_STATES.map((s) => [s, (l) => statusState(l) === s])),
};

// The `source` tag each website form sends, via focas-lead-server or the
// site's own trackLead copy. Listed up front so a form shows in the filter even
// before its first lead lands; any other tag is listed under its raw value.
const FORM_LABELS = {
  'counseling-form': 'Student Registration',
  'workout-batch': 'Workout Batch',
  'foundation-school': 'Foundation School',
  counselling: 'Counselling',
  'manual-class': 'Manual Class',
  rti: 'RTI',
  'audit-crash': 'Audit Crash',
};

const formLabel = (form) => FORM_LABELS[form] || form;

const dash = (value) => (value == null || value === '' ? '—' : value);

export default function AdLeads() {
  const [range, setRange] = useState(defaultRange);
  const [leads, setLeads] = useState(null);
  const [meta, setMeta] = useState(null);
  const [error, setError] = useState('');
  const [loading, run, failed] = useLoad();

  const [source, setSource] = useState('all');
  const [form, setForm] = useState('all');
  const [link, setLink] = useState('all');
  const [resolution, setResolution] = useState('all');
  const [status, setStatus] = useState('all');

  const load = useCallback(
    (r) =>
      run(
        () => api(`/api/ads/leads?from=${r.from}&to=${r.to}&limit=${PAGE_LIMIT}`),
        (json) => {
          setLeads(json.data || []);
          setMeta({ totals: json.totals, truncated: json.truncated });
        },
        setError
      ),
    [run]
  );

  useEffect(() => {
    load(range);
  }, [load, range]);

  const counts = useMemo(() => {
    const all = leads || [];
    const byState = (s) => all.filter((l) => statusState(l) === s).length;
    return {
      all: all.length,
      web: all.filter((l) => l.source === 'web').length,
      meta: all.filter((l) => l.source === 'meta').length,
      unlinked: all.filter((l) => !l.linked).length,
      untriaged: all.filter(needsTriage).length,
      triaged: all.filter(isTriagedNoCampaign).length,
      won: byState('won'),
      lost: byState('lost'),
      pipeline: byState('pipeline'),
      followup: byState('followup'),
      none: byState('none'),
      forms: all.reduce(
        (acc, l) => {
          if (l.source === 'web' && l.form) acc[l.form] = (acc[l.form] || 0) + 1;
          return acc;
        },
        Object.fromEntries(Object.keys(FORM_LABELS).map((f) => [f, 0])),
      ),
    };
  }, [leads]);

  // The rows follow the filters a moment later, behind a spinner (see ListLoader).
  const filters = useMemo(() => ({ source, form, link, resolution, status }), [source, form, link, resolution, status]);
  const listFilters = useDeferredValue(filters);
  const rows = useMemo(() => {
    const { source, form, link, resolution, status } = listFilters;
    let out = leads || [];
    if (source !== 'all') out = out.filter((l) => l.source === source);
    if (form !== 'all') out = out.filter((l) => l.source === 'web' && l.form === form);
    out = out.filter(LINK_FILTERS[link]);
    out = out.filter(RESOLUTION_FILTERS[resolution]);
    out = out.filter(STATUS_FILTERS[status]);
    return out;
  }, [leads, listFilters]);

  // Every card is a shortcut into one combination of the three filters, so it
  // sets all of them — clicking "Closed with sale" while "Not linked" is still
  // selected would otherwise hand back an empty table.
  function focus(nextLink, nextResolution, nextStatus = 'all') {
    setSource('all');
    setForm('all');
    setLink(nextLink);
    setResolution(nextResolution);
    setStatus(nextStatus);
  }

  // A card reads as selected when the filters are exactly the combination it sets.
  const isFocus = (l, r, st = 'all') =>
    source === 'all' && form === 'all' && link === l && resolution === r && status === st;

  return (
    <LoadScope busy={loading} failed={failed}>
      <PageHeader
        actions={
          <DateRangeBar range={range} onChange={setRange}>
            <button onClick={() => load(range)} disabled={loading}>
              <Icon name="refresh" size={14} />
              {loading ? 'Loading…' : 'Refresh'}
            </button>
          </DateRangeBar>
        }
      />

      {error && <div className="error">{error}</div>}

      {leads && (
        <>
          <StatGrid>
            <StatCard
              label="Captured leads"
              value={formatCount(counts.all)}
              active={isFocus('all', 'all')}
              onClick={() => focus('all', 'all')}
            />
            <StatCard
              label="Not linked to a follow-up"
              value={formatCount(counts.unlinked)}
              active={isFocus('unlinked', 'all')}
              onClick={() => focus('unlinked', 'all')}
            />
            <StatCard
              label="Closed with sale"
              value={formatCount(counts.won)}
              active={isFocus('all', 'all', 'won')}
              onClick={() => focus('all', 'all', 'won')}
            />
            <StatCard
              label="Closed without sale"
              value={formatCount(counts.lost)}
              active={isFocus('all', 'all', 'lost')}
              onClick={() => focus('all', 'all', 'lost')}
            />
            <StatCard
              label="UTM resolved to nothing"
              value={formatCount(counts.untriaged)}
              active={isFocus('all', 'untriaged')}
              onClick={() => focus('all', 'untriaged')}
            />
            <StatCard
              label="Triaged: no Meta campaign"
              value={formatCount(counts.triaged)}
              active={isFocus('all', 'triaged')}
              onClick={() => focus('all', 'triaged')}
            />
          </StatGrid>

          <FilterBar>
            <label>
              Source
              <select value={source} onChange={(e) => setSource(e.target.value)}>
                <option value="all">All ({counts.all})</option>
                <option value="web">Web form ({counts.web})</option>
                <option value="meta">Meta instant form ({counts.meta})</option>
              </select>
            </label>
            <label>
              Form
              <select value={form} onChange={(e) => setForm(e.target.value)}>
                <option value="all">All</option>
                {Object.entries(counts.forms).map(([f, n]) => (
                  <option key={f} value={f}>
                    {formLabel(f)} ({n})
                  </option>
                ))}
              </select>
            </label>
            <label>
              Follow-up
              <select value={link} onChange={(e) => setLink(e.target.value)}>
                <option value="all">All</option>
                <option value="unlinked">Not linked</option>
                <option value="linked">Linked</option>
              </select>
            </label>
            <label>
              Campaign
              <select value={resolution} onChange={(e) => setResolution(e.target.value)}>
                <option value="all">All</option>
                <option value="resolved">Resolved to a campaign</option>
                <option value="untriaged">UTM resolved to nothing</option>
                <option value="triaged">Triaged: no Meta campaign</option>
              </select>
            </label>
            <label>
              Status
              <select value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="all">All</option>
                {LEAD_STATES.map((s) => (
                  <option key={s} value={s}>
                    {LEAD_STATUS[s].label} ({counts[s]})
                  </option>
                ))}
              </select>
            </label>
          </FilterBar>

          <PageHeader
            meta={
              <span id="status">
                {listFilters === filters ? `Showing ${formatCount(rows.length)} of ${formatCount(counts.all)} lead(s)` : 'Loading…'} ·{' '}
                {formatCount(counts.web)} web, {formatCount(counts.meta)} Meta
              </span>
            }
          />

          {meta && meta.truncated && (
            <p className="hint">
              This range holds more than {formatCount(PAGE_LIMIT)} leads
              {meta.totals ? ` (${formatCount(meta.totals.all)} in total)` : ''}. Only the newest{' '}
              {formatCount(PAGE_LIMIT)} are shown — narrow the date range for a complete count.
            </p>
          )}

          <ListLoader busy={listFilters !== filters}>
            {rows.length === 0 ? (
              <EmptyState title="No leads match the current filters" />
            ) : (
              <DataTable className="mkt-wide">
                <thead>
                  <tr>
                    <th>Contact</th>
                    <th>Captured</th>
                    <th>Source</th>
                    <th>UTM</th>
                    <th>Campaign</th>
                    <th>Status</th>
                    <th>Follow-up</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((lead) => (
                    <LeadRow key={`${lead.source}-${lead.id}`} lead={lead} />
                  ))}
                </tbody>
              </DataTable>
            )}
          </ListLoader>
        </>
      )}
    </LoadScope>
  );
}

const LeadRow = memo(function LeadRow({ lead }) {
  const utm = lead.utm;
  // The row opens the lead page. A lead with no usable phone has nowhere to go.
  const leadKey = rowPhoneKey(lead, lead.phone);
  const open = (e) => {
    e.stopPropagation();
    openLead(leadKey);
  };
  const how = lead.resolvedBy ? RESOLVED_BY[lead.resolvedBy] : null;
  // A web lead can arrive with the UTM object present but every field empty —
  // somebody reached the form from an untagged link. That is a different problem
  // from a tag that failed to match a campaign, so it does not render as five
  // dashes pretending tags were read.
  const tagged = Boolean(utm) && Object.values(utm).some((v) => v != null && v !== '');

  return (
    <tr className={leadKey ? 'clickable-row' : undefined} onClick={leadKey ? open : undefined}>
      <td>
        <div className="contact-name">{dash(lead.name)}</div>
        <div className="subtle">{dash(lead.phone)}</div>
        <div className="subtle">{dash(lead.email)}</div>
      </td>
      <td className="subtle">{formatDateTime(lead.capturedAt)}</td>
      <td>
        <span className="badge badge-normal">{lead.source}</span>
        <div className="subtle">{dash(lead.source === 'web' ? formLabel(lead.form) : lead.form)}</div>
      </td>
      <td>
        {utm && !tagged ? (
          <span className="subtle">no UTM tags on the link</span>
        ) : utm ? (
          <div className="mkt-utm">
            <div>
              <b>source</b> {dash(utm.source)}
            </div>
            <div>
              <b>medium</b> {dash(utm.medium)}
            </div>
            <div>
              <b>campaign</b> {dash(utm.campaign)}
            </div>
            {utm.content && (
              <div>
                <b>content</b> {utm.content}
              </div>
            )}
            {utm.term && (
              <div>
                <b>term</b> {utm.term}
              </div>
            )}
          </div>
        ) : (
          // A Meta instant-form lead never passed through a landing page, so
          // there is no UTM to show and its absence is not a tagging fault.
          <span className="subtle">no landing page</span>
        )}
      </td>
      <td>
        {lead.campaignId ? (
          <>
            <div>{lead.campaignName || lead.campaignId}</div>
            {how && (
              <span className="mkt-how" title={how.hint}>
                {how.label}
              </span>
            )}
          </>
        ) : lead.resolvedBy === 'unmapped' ? (
          <span className="mkt-how" title={RESOLVED_BY.unmapped.hint}>
            {RESOLVED_BY.unmapped.label}
          </span>
        ) : (
          <span className="badge badge-high">unresolved</span>
        )}
      </td>
      <td>
        <LeadStatus lead={lead} />
      </td>
      <td>
        {lead.linked && lead.task && leadKey ? (
          <button className="mkt-open" onClick={open}>
            Open follow-up
          </button>
        ) : lead.linked && lead.task ? (
          <span className="subtle">no phone</span>
        ) : (
          <span className="subtle">not linked</span>
        )}
      </td>
    </tr>
  );
});

// The badge says what happened; the line under it says on what evidence. A won or
// lost badge is backed by the Bigin deal STAGE verbatim rather than our label for
// it, so a stage renamed in Bigin shows up here as itself instead of being
// silently folded into "closed". With no deal, the follow-up task's own Status
// stands in — that is all we know.
function LeadStatus({ lead }) {
  const state = statusState(lead);
  const status = lead.status || {};
  const detail = status.stage || status.taskStatus || null;
  const hint = matchHint(lead);

  return (
    <>
      <span className={statusClass(state)} title={hint || LEAD_STATUS[state].hint}>
        {LEAD_STATUS[state].label}
      </span>
      {detail && <div className="subtle">{detail}</div>}
      {hint && status.matchedBy === 'phone' && <div className="subtle">by phone</div>}
    </>
  );
}
