import Section from '../ui/Section';
import { formatCount, formatRupees, formatDay } from '../../adStats';

// "Where do Meta's leads go?" — the Marketing tab's answer to the question
// everyone asks when Meta's lead count, Bigin's contact count and the cost per
// lead don't agree. Two cards, each answering one question in plain words:
//
//   1. Meta lead -> Bigin: Meta's figure, the people behind it, how many are in
//      Bigin, and what each costs.
//   2. Bigin contacts this period: the figure Bigin's own list shows, split by
//      where it came from, and a row-by-row table of why it differs from (1).
//
// Every number comes from /api/ads/summary's `leadReach` block; nothing is
// recomputed here except bar widths.

const pct = (part, whole) => (whole > 0 ? Math.max(0, Math.min(100, (part / whole) * 100)) : 0);

function Step({ value, label, children, width, accent }) {
  return (
    <div className="lj-step">
      <div className={`lj-value ${accent ? 'lj-accent' : ''}`}>{formatCount(value)}</div>
      <div className="lj-label">{label}</div>
      <div className="lj-meter" aria-hidden="true">
        <span style={{ width: `${width}%` }} className={accent ? 'lj-accent-bg' : ''} />
      </div>
      <div className="lj-explain">{children}</div>
    </div>
  );
}

export default function LeadJourney({ reach, spend, cplMeta, range }) {
  if (!reach) return null;
  const { reported, people, bigin, biginContacts: bc, reconcile: r, google } = reach;
  const googleTag = google && google.biginTags && google.biginTags[0];
  const top = reported.total || 1;
  const repeats = Math.max(0, reported.total - people.total);
  const endDay = formatDay(range.to);
  const startDay = formatDay(range.from);

  return (
    <>
      <Section
        title="Where do Meta's leads go?"
        meta="Meta's lead count, the real people behind it, and how many reached Bigin"
      >
        <div className="lj-flow">
          <Step value={reported.total} label="Leads Meta reports" width={100}>
            {formatCount(reported.form)} form fills + {formatCount(reported.website)} website
            events. A website event fires on every submit, so one person can count more than once.
          </Step>
          <div className="lj-arrow" aria-hidden="true">→</div>
          <Step value={people.total} label="Unique people" width={pct(people.total, top)}>
            Counted once per phone number. {formatCount(repeats)} of Meta&apos;s leads were repeats
            or website events with no form behind them.
          </Step>
          <div className="lj-arrow" aria-hidden="true">→</div>
          <Step value={bigin.total} label="Found in Bigin" width={pct(bigin.total, top)} accent>
            Matched to a Bigin contact by phone. {formatCount(bigin.missing)} never reached
            Bigin.
          </Step>
        </div>

        <div className="lj-costs">
          <div className="lj-cost">
            <div className="lj-cost-value">{formatRupees(cplMeta)}</div>
            <div className="lj-cost-label">Cost per Meta lead</div>
            <div className="lj-explain">
              {formatRupees(spend)} ÷ {formatCount(reported.total)} leads. What Ads Manager shows.
            </div>
          </div>
          <div className="lj-cost lj-cost-main">
            <div className="lj-cost-value lj-accent">{formatRupees(reach.cplBigin)}</div>
            <div className="lj-cost-label">Cost per person in Bigin</div>
            <div className="lj-explain">
              {formatRupees(spend)} ÷ {formatCount(bigin.total)} people. What a lead really costs.
            </div>
          </div>
        </div>
      </Section>

      {google && (
        <Section title="Google Ads leads" meta="People who filled a landing-page form after clicking a Google ad">
          <div className="lj-google-row">
            <div className="lj-step">
              <div className="lj-value">{formatCount(google.people)}</div>
              <div className="lj-label">Unique people</div>
              <div className="lj-explain">Counted once per phone number.</div>
            </div>
            <div className="lj-arrow" aria-hidden="true">→</div>
            <div className="lj-step">
              <div className="lj-value lj-google">{formatCount(google.inBigin)}</div>
              <div className="lj-label">Found in Bigin</div>
              <div className="lj-explain">
                {google.missing > 0
                  ? `${formatCount(google.missing)} never reached Bigin.`
                  : 'All of them reached Bigin.'}
              </div>
            </div>
            <div className="lj-cost">
              <div className="lj-cost-value lj-muted">—</div>
              <div className="lj-cost-label">Cost per Google lead</div>
              <div className="lj-explain">
                {google.spendConnected
                  ? 'Google spend is on the Budget & Spend tab.'
                  : 'Google Ads spend is not connected yet, so there is no cost to show.'}
              </div>
            </div>
          </div>
        </Section>
      )}

      <Section
        title="Bigin contacts created in this period"
        meta={`${startDay} – ${endDay}, by Created Time. Bigin's list filters on Referral date, so it can differ by a few.`}
      >
        <div className="lj-total">
          <span className="lj-value">{formatCount(bc.total)}</span>
          <span className="lj-label">contacts, all sources</span>
        </div>
        <div
          className="lj-split"
          role="img"
          aria-label={`${bc.fromMeta} from Meta ads, ${bc.fromGoogle} from Google Ads, ${bc.other} from other sources`}
        >
          <span className="lj-meta-bg" style={{ flexGrow: bc.fromMeta }} title={`Meta ads: ${bc.fromMeta}`} />
          <span className="lj-google-bg" style={{ flexGrow: bc.fromGoogle }} title={`Google Ads: ${bc.fromGoogle}`} />
          <span className="lj-other-bg" style={{ flexGrow: bc.other }} title={`Other sources: ${bc.other}`} />
        </div>
        <div className="lj-legend">
          <span>
            <i className="lj-meta-bg" /> Meta ads <b>{formatCount(bc.fromMeta)}</b>
          </span>
          <span>
            <i className="lj-google-bg" /> Google Ads <b>{formatCount(bc.fromGoogle)}</b>
          </span>
          <span>
            <i className="lj-other-bg" /> Other: WhatsApp, walk-ins, calls, referrals{' '}
            <b>{formatCount(bc.other)}</b>
          </span>
        </div>
        {googleTag && (
          <p className="lj-explain lj-tag-note">
            Bigin doesn&apos;t tag Google Ads leads as Google: {formatCount(googleTag.count)} of the{' '}
            {formatCount(bc.fromGoogle)} have Lead Source &ldquo;{googleTag.source}&rdquo;. They are
            found by the Google click on their landing-page form.
          </p>
        )}

        <h4 className="lj-why-title">
          Why {formatCount(bc.total)} here but {formatCount(bigin.total)} &ldquo;Found in Bigin&rdquo; above?
        </h4>
        <table className="lj-why">
          <thead>
            <tr>
              <th />
              <th className="num">Bigin contacts</th>
              <th className="num">Found in Bigin</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Meta-ad people whose contact was created in this period</td>
              <td className="num">{formatCount(r.both)}</td>
              <td className="num">{formatCount(r.both)}</td>
            </tr>
            <tr>
              <td>Contacts from Google Ads</td>
              <td className="num">+{formatCount(r.googleContacts)}</td>
              <td className="num lj-dash">—</td>
            </tr>
            <tr>
              <td>Contacts from other sources (WhatsApp, walk-ins, calls…)</td>
              <td className="num">+{formatCount(r.otherSources)}</td>
              <td className="num lj-dash">—</td>
            </tr>
            {r.duplicateContacts > 0 && (
              <tr>
                <td>Same person entered twice in Bigin</td>
                <td className="num">+{formatCount(r.duplicateContacts)}</td>
                <td className="num lj-dash">—</td>
              </tr>
            )}
            <tr>
              <td>Came back through a Meta ad, but their contact was created before {startDay}</td>
              <td className="num lj-dash">—</td>
              <td className="num">+{formatCount(r.alreadyInBigin)}</td>
            </tr>
            <tr>
              <td>Meta lead in this period, but contact created after {endDay}</td>
              <td className="num lj-dash">—</td>
              <td className="num">+{formatCount(r.createdAfter)}</td>
            </tr>
          </tbody>
          <tfoot>
            <tr>
              <td>Total</td>
              <td className="num">{formatCount(bc.total)}</td>
              <td className="num">{formatCount(bigin.total)}</td>
            </tr>
          </tfoot>
        </table>
      </Section>
    </>
  );
}
