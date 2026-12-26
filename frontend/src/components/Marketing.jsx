import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { useLoad, useSyncReload } from '../useLoad';
import LoadScope from './ui/LoadScope';
import DateRangeBar from './DateRangeBar';
import PageHeader from './ui/PageHeader';
import Section from './ui/Section';
import DataTable from './ui/DataTable';
import StatCard, { StatGrid } from './ui/StatCard';
import EmptyState from './ui/EmptyState';
import Icon from './ui/Icon';
import LeadJourney from './marketing/LeadJourney';
import CampaignLeads from './CampaignLeads';
import '../styles/views/deals.css';
import {
  RESOLVED_BY,
  defaultRange,
  formatCount,
  formatDay,
  formatPaise,
  formatPct,
  formatRupees,
  relativeTime,
  rollUp,
  sortRows,
  utmBreakdown,
} from '../adStats';
import { formatDateTime } from '../format';
import { SYNC_STATUS_CLASS as STATUS_CLASS } from '../labels';

// The Marketing tab — what the retired CRM's dashboard showed, rebuilt on the
// admin ads API. Spend, campaign performance, where the leads came from,
// whether Meta's own totals agree with ours, and the sync controls.
//
// NO CHART. On purpose: the frontend depends on React and nothing else, and a
// spend time-series adds no fact the campaign table does not already carry.
//
// EVERY FIGURE COMES FROM THE SERVER'S OWN ROLL-UP
// ------------------------------------------------
// The KPI row renders /api/ads/summary verbatim and the campaign table renders
// /api/ads/campaigns verbatim — this file recomputes neither. That is what makes
// the tab reconcile with Meta: the backend's totals were verified against the
// Graph API's account-level figures, so anything recomputed here could only
// disagree with them. The one client-side sum is the table's totals footer,
// which uses the shared `rollUp` and must equal the KPI row.

// Sortable numeric columns of the campaign table. `render` decides the
// formatter, and that choice is the whole rupees/paise story: `spend`, `cpc`,
// `cpl` and `costPerPerson` are rupees; `dailyBudget` is paise and gets the other formatter.
//
// Grouped so nobody has to guess which count to trust: the people we can call
// come first, and Meta's own counts sit apart under their own heading.
const COLUMN_GROUPS = [
  {
    label: 'Money',
    columns: [
      { key: 'dailyBudget', label: 'Budget / day', render: (r) => formatPaise(r.dailyBudget) },
      { key: 'spend', label: 'Spend', render: (r) => formatRupees(r.spend) },
    ],
  },
  {
    label: 'Real leads',
    tone: 'real',
    columns: [
      {
        key: 'people',
        label: 'People',
        // Meta saw leads but none reached us with this campaign's tag: unknown, not 0.
        render: (r) => (!r.people && r.leads > 0 ? '—' : formatCount(r.people)),
      },
      { key: 'costPerPerson', label: 'Cost / person', render: (r) => formatRupees(r.costPerPerson) },
    ],
  },
  {
    label: "Meta's count",
    tone: 'meta',
    columns: [
      { key: 'leads', label: 'Leads', render: (r) => formatCount(r.leads) },
      { key: 'cpl', label: 'Cost / lead', render: (r) => formatRupees(r.cpl) },
      { key: 'purchases', label: 'Purchases', render: (r) => formatCount(r.purchases) },
    ],
  },
  {
    label: 'Ad traffic',
    columns: [
      { key: 'impressions', label: 'Impr.', render: (r) => formatCount(r.impressions) },
      { key: 'clicks', label: 'Clicks', render: (r) => formatCount(r.clicks) },
      { key: 'ctr', label: 'CTR', render: (r) => formatPct(r.ctr) },
      { key: 'cpc', label: 'CPC', render: (r) => formatRupees(r.cpc) },
    ],
  },
];
// Flat, each column knowing its group's tone and whether it opens the group.
const COLUMNS = COLUMN_GROUPS.flatMap((g) =>
  g.columns.map((c, i) => ({
    ...c,
    className: ['num', g.tone && `mkt-${g.tone}`, i === 0 && 'mkt-group-start'].filter(Boolean).join(' '),
  }))
);

const q = (range) => `from=${range.from}&to=${range.to}`;

export default function Marketing() {
  const [range, setRange] = useState(defaultRange);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, run, failed] = useLoad();

  const [sortKey, setSortKey] = useState('spend');
  const [sortDir, setSortDir] = useState('desc');

  const [history, setHistory] = useState(null);
  const [syncMsg, setSyncMsg] = useState('');
  const [syncErr, setSyncErr] = useState('');
  const [syncBusy, setSyncBusy] = useState(false);

  const load = useCallback((r) => {
    const fetchAll = async () => {
      const [summary, campaigns, reconciliation, leads] = await Promise.all([
        api(`/api/ads/summary?${q(r)}`),
        api(`/api/ads/campaigns?${q(r)}`),
        api(`/api/ads/reconciliation?${q(r)}`),
        // Leads only feed the UTM breakdown here; 1000 is the endpoint's cap.
        api(`/api/ads/leads?${q(r)}&limit=1000`),
      ]);
      return {
        summary: summary.data,
        campaigns: campaigns.data || [],
        campaignPeople: campaigns.totals || {},
        reconciliation: reconciliation.data,
        leads: leads.data || [],
        leadTotals: leads.totals,
        leadsTruncated: leads.truncated,
      };
    };
    return run(fetchAll, setData, setError);
  }, [run]);

  const loadHistory = useCallback(async () => {
    try {
      setHistory(await api('/api/ads/sync/history?limit=12'));
    } catch {
      // The sync panel failing must not blank out the numbers above it.
      setHistory(null);
    }
  }, []);

  useEffect(() => {
    load(range);
  }, [load, range]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);
  useSyncReload(loadHistory);

  // While a sync is in flight, poll the audit trail; when it stops running,
  // reload the figures once — a finished sync has just rewritten them.
  const wasRunning = useRef(false);
  useEffect(() => {
    const running = Boolean(history && history.running);
    if (running) {
      wasRunning.current = true;
      const timer = setInterval(loadHistory, 5000);
      return () => clearInterval(timer);
    }
    if (wasRunning.current) {
      wasRunning.current = false;
      setSyncBusy(false);
      setSyncMsg('Sync finished. Figures reloaded.');
      load(range);
    }
    return undefined;
  }, [history, loadHistory, load, range]);

  async function syncNow() {
    setSyncBusy(true);
    setSyncErr('');
    setSyncMsg('');
    try {
      const res = await api('/api/ads/sync', {
        method: 'POST',
        body: { from: range.from, to: range.to },
      });
      setSyncMsg(res.message || 'Sync started.');
      // 202 means STARTED, not finished — the history poll above takes over.
      await loadHistory();
    } catch (err) {
      setSyncErr(err.message);
      setSyncBusy(false);
    }
  }

  function toggleSort(key) {
    if (key === sortKey) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSortKey(key);
      setSortDir('desc');
    }
  }

  const campaignRows = useMemo(
    () => sortRows(data ? data.campaigns : [], sortKey, sortDir),
    [data, sortKey, sortDir]
  );
  // People come from the server: someone in two campaigns must count once here.
  const campaignTotals = useMemo(
    () => ({ ...rollUp(data ? data.campaigns : []), ...(data ? data.campaignPeople : {}) }),
    [data]
  );
  const breakdown = useMemo(
    () => utmBreakdown(data ? data.leads : [], data ? data.campaigns : []),
    [data]
  );

  const s = data && data.summary;
  const reach = s && s.leadReach;
  const rec = data && data.reconciliation;
  const runs = (history && history.data) || [];
  const lastRun = runs[0];
  const running = Boolean(history && history.running);

  const arrow = (key) => (sortKey === key ? (sortDir === 'asc' ? ' ▲' : ' ▼') : '');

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
      {!data && !error && <p className="subtle">Loading marketing data…</p>}

      {data && (
        <>
          <div className="mkt-group-label">Meta Ads, as Meta reports them</div>
          <div className="mkt-kpis">
            <StatGrid>
              <StatCard label="Spend" value={formatRupees(s.spend)} />
              <StatCard
                label="Leads (Meta)"
                value={formatCount(s.leads)}
                hint={
                  reach &&
                  `${formatCount(reach.reported.form)} form · ${formatCount(reach.reported.website)} website`
                }
              />
              <StatCard label="Cost per Meta lead" value={formatRupees(s.cpl)} />
              <StatCard label="Click-through rate" value={formatPct(s.ctr)} />
              <StatCard label="Impressions" value={formatCount(s.impressions)} />
              <StatCard label="Clicks" value={formatCount(s.clicks)} />
            </StatGrid>
          </div>

          <LeadJourney reach={reach} spend={s.spend} cplMeta={s.cpl} range={range} />

          {/* ---------------- Campaign performance ---------------- */}
          <Section
            title="Campaign performance"
            meta={`${campaignRows.length} campaign(s) with spend in range`}
            flush={campaignRows.length > 0}
          >
            {campaignRows.length === 0 ? (
              <EmptyState title="No campaign spend in this range">
                Try a wider window, or sync.
              </EmptyState>
            ) : (
              <>
              <dl className="mkt-legend">
                <div className="mkt-legend-real">
                  <dt>People</dt>
                  <dd>
                    Real people who gave us their phone number, each counted once.{' '}
                    <b>Use this number.</b>
                  </dd>
                </div>
                <div>
                  <dt>Meta leads</dt>
                  <dd>Times Meta recorded a lead. One person can be counted more than once.</dd>
                </div>
                <div>
                  <dt>Meta purchases</dt>
                  <dd>
                    Times Meta recorded a purchase. For sales campaigns, this is the “Results”
                    number in Ads Manager.
                  </dd>
                </div>
              </dl>
              <DataTable className="mkt-wide mkt-campaigns">
                <thead>
                  <tr className="mkt-group-row">
                    <th colSpan={2} />
                    {COLUMN_GROUPS.map((g) => (
                      <th
                        key={g.label}
                        colSpan={g.columns.length}
                        scope="colgroup"
                        className={`mkt-group-start${g.tone ? ` mkt-${g.tone}` : ''}`}
                      >
                        {g.label}
                      </th>
                    ))}
                  </tr>
                  <tr>
                    <th
                      className="mkt-sortable"
                      onClick={() => toggleSort('name')}
                      title="Sort by campaign name"
                    >
                      Campaign{arrow('name')}
                    </th>
                    <th>Status</th>
                    {COLUMNS.map((c) => (
                      <th
                        key={c.key}
                        className={`mkt-sortable ${c.className}`}
                        onClick={() => toggleSort(c.key)}
                        title={`Sort by ${c.label}`}
                      >
                        {c.label}
                        {arrow(c.key)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {campaignRows.map((r) => (
                    <tr key={r.campaignId}>
                      <td>
                        <div className="who">{r.name || r.campaignId}</div>
                        <div className="subtle">
                          {r.known ? r.objective || '—' : 'not in the mirror — archived at Meta'}
                        </div>
                      </td>
                      <td>
                        <span className="badge badge-normal">
                          {r.effectiveStatus || r.status || '—'}
                        </span>
                      </td>
                      {COLUMNS.map((c) => (
                        <td key={c.key} className={c.className}>
                          {c.render(r)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={2}>
                      <b>All campaigns</b>
                    </td>
                    {COLUMNS.map((c) => (
                      <td key={c.key} className={c.className}>
                        {/* Budgets do not add up to anything meaningful across
                            campaigns on different schedules, so the footer
                            leaves that column blank rather than inventing a sum. */}
                        {c.key === 'dailyBudget' ? '' : c.render(campaignTotals)}
                      </td>
                    ))}
                  </tr>
                </tfoot>
              </DataTable>
              </>
            )}
            {campaignRows.length > 0 && (
              <p className="subtle mkt-note">
                “—” under People means Meta reported leads, but none reached us with this
                campaign&apos;s name. The total counts a person once, even if they came through two
                campaigns.
              </p>
            )}
          </Section>

          {/* ---------------- Campaign leads (Bigin) ---------------- */}
          <CampaignLeads range={range} />

          {/* ---------------- UTM breakdown ---------------- */}
          <Section
            title="Where the leads came from"
            meta={`${formatCount(breakdown.total)} lead(s) captured in range${
              data.leadsTruncated ? ' (list capped at 1,000)' : ''
            }`}
          >
            {breakdown.total === 0 ? (
              <EmptyState title="No leads captured in this range" />
            ) : (
              <div className="mkt-split">
                <div>
                  <h4 className="mkt-subhead">By source / medium</h4>
                  <DataTable>
                    <thead>
                      <tr>
                        <th>Source / medium</th>
                        <th className="num">Leads</th>
                      </tr>
                    </thead>
                    <tbody>
                      {breakdown.bySource.map((r) => (
                        <tr key={r.label}>
                          <td>{r.label}</td>
                          <td className="num">{formatCount(r.leads)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </DataTable>
                </div>

                <div>
                  <h4 className="mkt-subhead">By campaign · spend and cost per captured lead</h4>
                  <DataTable>
                    <thead>
                      <tr>
                        <th>Campaign</th>
                        <th className="num">Leads</th>
                        <th className="num">Spend</th>
                        <th className="num">CPL</th>
                      </tr>
                    </thead>
                    <tbody>
                      {breakdown.byCampaign.map((r) => (
                        <tr key={r.key}>
                          <td>
                            {r.name}
                            {/* Only a row that HAS a campaign needs to say how it
                                got one — the two bucket rows already name their
                                own state, and tagging them repeats it. */}
                            {(r.campaignId ? r.resolvedBy : []).map((how) => (
                              <span key={how} className="mkt-how" title={RESOLVED_BY[how]?.hint}>
                                {RESOLVED_BY[how]?.label || how}
                              </span>
                            ))}
                          </td>
                          <td className="num">{formatCount(r.leads)}</td>
                          <td className="num">{formatRupees(r.spend)}</td>
                          <td className="num">{formatRupees(r.cpl)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </DataTable>
                  <p className="subtle mkt-note">
                    This CPL is campaign spend over the leads WE captured, which is a different
                    question from the campaign table&apos;s CPL of spend over Meta&apos;s reported
                    lead results. Rows tagged <b>alias</b> were mapped to a campaign by an admin,
                    not by Meta&apos;s own data.
                  </p>
                </div>
              </div>
            )}
          </Section>

          {/* ---------------- Reconciliation ---------------- */}
          <Section
            title="Spend reconciliation"
            meta={`${formatCount(rec.accountRows)} account row(s) · ${formatCount(
              rec.campaignRows
            )} campaign row(s)`}
          >
            {!rec.comparable ? (
              <p className="hint">
                No account-level rows in this range, so there is nothing to compare against. Run a
                sync to pull Meta&apos;s own account total.
              </p>
            ) : (
              <dl className="mkt-recon">
                <div>
                  <dt>Meta account total</dt>
                  <dd>
                    <b>{formatRupees(rec.accountSpend)}</b>
                  </dd>
                </div>
                <div>
                  <dt>Sum of campaigns</dt>
                  <dd>{formatRupees(rec.campaignSpend)}</dd>
                </div>
                <div className={rec.difference === 0 ? '' : 'mkt-recon-gap'}>
                  <dt>Difference</dt>
                  <dd>
                    {rec.difference > 0 ? '+' : ''}
                    {formatRupees(rec.difference)}
                  </dd>
                </div>
              </dl>
            )}

            <p className="subtle mkt-note">
              Small gaps are normal — Meta&apos;s figures settle for ~24–48 hours, and spend not
              tied to a campaign only shows in the account total. A large or growing gap usually
              means a sync did not finish.
            </p>
          </Section>

          {/* ---------------- Sync ---------------- */}
          <Section
            title="Full sync"
            meta="Re-reads everything for the dates above, in a few minutes. Once every 30 minutes at most. For today’s figures, use Sync Meta at the top."
            actions={
              <button onClick={syncNow} disabled={syncBusy || running}>
                <Icon name="refresh" size={14} />
                {running ? 'Syncing…' : syncBusy ? 'Starting…' : 'Run full sync'}
              </button>
            }
          >
            {history && !history.configured && (
              <p className="hint">
                Meta is not configured on the server (META_ACCESS_TOKEN / META_AD_ACCOUNT_ID), so
                a sync will be refused.
              </p>
            )}
            {syncErr && <div className="error">{syncErr}</div>}
            {syncMsg && <div className="notice">{syncMsg}</div>}

            {lastRun && (
              <p className="subtle mkt-note mkt-last-run">
                Last run {relativeTime(lastRun.finishedAt || lastRun.startedAt)} · {lastRun.resource}{' '}
                · <span className={STATUS_CLASS[lastRun.status] || 'badge badge-normal'}>
                  {lastRun.status}
                </span>
              </p>
            )}

            {runs.length === 0 ? (
              <EmptyState title="No sync runs recorded yet" />
            ) : (
              <DataTable>
                <thead>
                  <tr>
                    <th>Resource</th>
                    <th>Status</th>
                    <th className="num">Records</th>
                    <th>Started</th>
                    <th>Finished</th>
                  </tr>
                </thead>
                <tbody>
                  {runs.map((r) => (
                    <tr key={r.id}>
                      <td>{r.resource}</td>
                      <td>
                        <span className={STATUS_CLASS[r.status] || 'badge badge-normal'}>
                          {r.status}
                        </span>
                        {r.error && <div className="subtle">{r.error}</div>}
                      </td>
                      <td className="num">{formatCount(r.recordsUpserted)}</td>
                      <td className="subtle">{formatDateTime(r.startedAt)}</td>
                      <td className="subtle">
                        {formatDateTime(r.finishedAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </DataTable>
            )}
          </Section>
        </>
      )}
    </LoadScope>
  );
}
