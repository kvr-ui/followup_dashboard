import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { useSyncReload } from '../useLoad';
import PageHeader from './ui/PageHeader';
import Section from './ui/Section';
import DataTable from './ui/DataTable';
import StatCard, { StatGrid } from './ui/StatCard';
import EmptyState from './ui/EmptyState';
import { formatPaise, formatRupees, formatDay, monthLabel } from '../format';
import Spinner from './ui/Spinner';

// Marketing → Budget & Spend (admin only — the /api/ads router is admin-gated).
//
// What is running on Meta and Google Ads right now and what it is set to spend
// per day, and what each ad account spent month by month. Budgets are PAISE
// (formatPaise); spend is RUPEES (formatRupees) — the same split as the rest of
// the ads API. The only arithmetic here is adding Google's figures to Meta's.
//
// Google comes from its own endpoint and never blocks the page: when it is not
// set up or fails, `google` is { configured:false } / { error } and only a note
// is shown.

const MONTHS = 6;

export default function BudgetSpend() {
  const [running, setRunning] = useState(null);
  const [monthly, setMonthly] = useState(null);
  const [google, setGoogle] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [r, m, g] = await Promise.all([
        api('/api/ads/running-campaigns'),
        api(`/api/ads/monthly-spend?months=${MONTHS}`),
        api(`/api/ads/google-spend?months=${MONTHS}`).then(
          (res) => res.data,
          (err) => ({ configured: true, error: err.message })
        ),
      ]);
      setRunning(r.data);
      setMonthly(m.data);
      setGoogle(g);
      setError('');
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);
  useSyncReload(load);

  return (
    <div className="budget-spend">
      <PageHeader
        title="Budget & Spend"
        meta="Running Meta and Google Ads campaigns, their daily budgets, and ad spend per month across all ad accounts"
        actions={
          <button onClick={load} disabled={loading}>
            {loading ? 'Loading…' : 'Refresh'}
          </button>
        }
      />

      {error && <div className="error">{error}</div>}
      {!running && !error && <Spinner />}

      {running && monthly && <BudgetSpendView running={running} monthly={monthly} google={google} />}
    </div>
  );
}

/** Everything below the header, from the API payloads. Exported for tests. */
export function BudgetSpendView({ running, monthly, google }) {
  const g = google && google.configured && !google.error ? google : null;
  const last = monthly.lastMonth;
  const current = monthly.months[0];
  const gMonth = (m) => (g && m ? g.monthly[m] || 0 : 0);
  const gRun = g ? g.running.totals : null;

  const count = running.totals.count + (gRun ? gRun.count : 0);
  const delivering = running.totals.delivering + (gRun ? gRun.delivering : 0);
  const daily = running.totals.dailyBudget + (gRun ? gRun.dailyBudget : 0);
  const thisMonth = (current ? current.total : 0) + gMonth(monthly.thisMonth);
  const lastMonth = last ? last.total + gMonth(last.month) : null;
  const split = (metaV, googleV, fmt) => (g ? `Meta ${fmt(metaV)} · Google ${fmt(googleV)}` : undefined);

  return (
    <>
      <GoogleNotice google={google} />
      <StatGrid>
        <StatCard
          label="Running campaigns"
          value={count}
          hint={g ? `Meta ${running.totals.count} · Google ${gRun.count}` : undefined}
        />
        <StatCard
          label="Total daily budget"
          value={formatPaise(daily)}
          title="Sum of the daily budgets of every running campaign that is actually delivering (Meta ad-set budgets included; a shared Google budget counted once)"
          hint={
            delivering < count
              ? `${count - delivering} not delivering, left out`
              : split(running.totals.dailyBudget, gRun && gRun.dailyBudget, formatPaise)
          }
        />
        <StatCard
          label={`Spent this month (${monthLabel(monthly.thisMonth)})`}
          value={formatRupees(thisMonth)}
          hint={g ? split(current ? current.total : 0, gMonth(monthly.thisMonth), formatRupees) : 'to date'}
        />
        <StatCard
          label={last ? `Spent last month (${monthLabel(last.month)})` : 'Spent last month'}
          value={formatRupees(lastMonth)}
          hint={last ? split(last.total, gMonth(last.month), formatRupees) : undefined}
          tone="accent"
        />
      </StatGrid>

      <RunningCampaigns running={running} />
      {g && <GoogleRunning google={g} />}
      <MonthlySpend monthly={monthly} google={g} />
    </>
  );
}

function GoogleNotice({ google }) {
  if (!google) return null;
  if (!google.configured) {
    return (
      <p className="subtle bs-google-note">
        Google Ads is not connected yet, so only Meta is counted
        {google.missing && google.missing.length ? ` (missing: ${google.missing.join(', ')})` : ''}.
      </p>
    );
  }
  if (google.error) {
    return (
      <div className="error bs-google-note">
        Google Ads spend could not be loaded, so only Meta is counted below: {google.error}
      </div>
    );
  }
  return null;
}

function RunningCampaigns({ running }) {
  const rows = running.campaigns;
  return (
    <Section
      title="Running campaigns"
      meta={`${rows.length} active on Meta · spend as of ${formatDay(running.asOf)} · stopped campaigns are not listed, so the month’s total below can be higher`}
      flush={rows.length > 0}
    >
      {rows.length === 0 ? (
        <EmptyState title="No campaigns are running">Nothing is ACTIVE on any ad account.</EmptyState>
      ) : (
        <DataTable>
          <thead>
            <tr>
              <th>Campaign</th>
              <th>Ad account</th>
              <th className="num">Budget / day</th>
              <th className="num">Spend, last 7 days</th>
              <th className="num">Spend, this month</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.campaignId}>
                <td>
                  <div>{c.name}</div>
                  {c.objective && <div className="subtle">{prettyObjective(c.objective)}</div>}
                  {c.delivering === false && (
                    <span
                      className="badge badge-high"
                      title="The campaign is on, but every ad set under it is paused or finished, so it is not spending. Its budget is left out of the total."
                    >
                      No active ad set
                    </span>
                  )}
                </td>
                <td>{c.accountName || '—'}</td>
                <td className="num">
                  {c.dailyBudget != null ? (
                    <>
                      {formatPaise(c.dailyBudget)}
                      {c.budgetLevel === 'adset' && (
                        <div className="subtle" title="This campaign's budget is set on its ad sets">
                          ad set budget
                        </div>
                      )}
                    </>
                  ) : c.lifetimeBudget != null ? (
                    <>
                      {formatPaise(c.lifetimeBudget)}
                      <div className="subtle">lifetime</div>
                    </>
                  ) : (
                    '—'
                  )}
                </td>
                <td className="num">{formatRupees(c.spendLast7Days)}</td>
                <td className="num">{formatRupees(c.spendThisMonth)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td>Total</td>
              <td />
              <td className="num">{formatPaise(running.totals.dailyBudget)}</td>
              <td className="num">{formatRupees(running.totals.spendLast7Days)}</td>
              <td className="num">{formatRupees(running.totals.spendThisMonth)}</td>
            </tr>
          </tfoot>
        </DataTable>
      )}
    </Section>
  );
}

function MonthlySpend({ monthly, google }) {
  const { months, accounts } = monthly;
  return (
    <Section
      title="Ad spend by month"
      meta={`${google ? 'Meta and Google Ads account totals' : "Meta's own account totals"} · last ${months.length} months${
        monthly.dataFrom ? ` · data held from ${formatDay(monthly.dataFrom)}` : ''
      }`}
      flush
    >
      <DataTable>
        <thead>
          <tr>
            <th>Month</th>
            {accounts.map((a) => (
              <th key={a.id} className="num">
                {a.name}
              </th>
            ))}
            {google && <th className="num">{google.account.name} (Google)</th>}
            <th className="num">Total</th>
          </tr>
        </thead>
        <tbody>
          {months.map((m, i) => {
            const dataMonth = monthly.dataFrom ? monthly.dataFrom.slice(0, 7) : null;
            // The month the data starts in, if not from its 1st, is partial;
            // months before it are simply not held.
            const incomplete = dataMonth === m.month && monthly.dataFrom > `${m.month}-01`;
            const beforeData = dataMonth != null && m.month < dataMonth;
            return (
              <tr key={m.month} className={i === 1 ? 'bs-last-month' : undefined}>
                <td>
                  {monthLabel(m.month)}
                  {i === 0 && <span className="subtle"> · to date</span>}
                  {i === 1 && <span className="subtle"> · last month</span>}
                  {incomplete && <div className="subtle">partial — data starts {formatDay(monthly.dataFrom)}</div>}
                  {beforeData && (
                    <div className="subtle">
                      {google ? 'Meta: before the data the dashboard holds' : 'before the data the dashboard holds'}
                    </div>
                  )}
                </td>
                {accounts.map((a) => (
                  <td key={a.id} className="num">
                    {m.byAccount[a.id] != null ? formatRupees(m.byAccount[a.id]) : '—'}
                  </td>
                ))}
                {google && <td className="num">{formatRupees(google.monthly[m.month] || 0)}</td>}
                <td className="num">
                  <strong>{formatRupees(m.total + (google ? google.monthly[m.month] || 0 : 0))}</strong>
                </td>
              </tr>
            );
          })}
        </tbody>
      </DataTable>
    </Section>
  );
}

function GoogleRunning({ google }) {
  const { campaigns: rows, totals } = google.running;
  return (
    <Section
      title="Running Google Ads campaigns"
      meta={`${rows.length} enabled on ${google.account.name} · live from Google as of ${formatDay(google.asOf)}`}
      flush={rows.length > 0}
    >
      {rows.length === 0 ? (
        <EmptyState title="No Google Ads campaigns are enabled" />
      ) : (
        <DataTable>
          <thead>
            <tr>
              <th>Campaign</th>
              <th>Type</th>
              <th className="num">Budget / day</th>
              <th className="num">Spend, last 7 days</th>
              <th className="num">Spend, this month</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.campaignId}>
                <td>
                  <div>{c.name}</div>
                  {!c.delivering && (
                    <span
                      className="badge badge-high"
                      title={`Google's status: ${prettyStatus(c.status)}${
                        c.statusReasons.length ? ` (${c.statusReasons.map(prettyStatus).join(', ')})` : ''
                      }. Its budget is left out of the total.`}
                    >
                      Not serving{c.statusReasons.length ? ` · ${prettyStatus(c.statusReasons[0])}` : ''}
                    </span>
                  )}
                </td>
                <td>{c.channel || '—'}</td>
                <td className="num">
                  {c.dailyBudget != null ? (
                    <>
                      {formatPaise(c.dailyBudget)}
                      {c.sharedBudget && <div className="subtle">shared budget</div>}
                    </>
                  ) : c.lifetimeBudget != null ? (
                    <>
                      {formatPaise(c.lifetimeBudget)}
                      <div className="subtle">total</div>
                    </>
                  ) : (
                    '—'
                  )}
                </td>
                <td className="num">{formatRupees(c.spendLast7Days)}</td>
                <td className="num">{formatRupees(c.spendThisMonth)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td>Total</td>
              <td />
              <td className="num">{formatPaise(totals.dailyBudget)}</td>
              <td className="num">{formatRupees(totals.spendLast7Days)}</td>
              <td className="num">{formatRupees(totals.spendThisMonth)}</td>
            </tr>
          </tfoot>
        </DataTable>
      )}
    </Section>
  );
}

/** 'BUDGET_CONSTRAINED' → 'Budget constrained'. */
function prettyStatus(v) {
  if (!v) return 'unknown';
  const s = String(v).replace(/_/g, ' ').toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** 'OUTCOME_LEADS' → 'Leads'. */
function prettyObjective(o) {
  const s = String(o).replace(/^OUTCOME_/, '').replace(/_/g, ' ').toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}
