import Section from '../ui/Section';
import { shortDateTime } from './format';

// Every campaign a returning lead came in through, newest first. Shown only for
// 2+ campaigns — with one, the Acquisition panel below already says it all.
export default function LeadCampaigns({ campaigns }) {
  if (!Array.isArray(campaigns) || campaigns.length < 2) return null;
  return (
    <Section title={`Campaigns (${campaigns.length})`}>
      <ul className="lp-campaigns">
        {campaigns.map((c, i) => (
          <li key={c.id || c.name || i} className="lp-campaign">
            <div className="lp-campaign-name">
              {c.name || c.id}
              {i === 0 && <span className="badge badge-returning lp-campaign-latest">Latest</span>}
            </div>
            <div className="subtle">
              {c.source === 'meta' ? 'Meta form' : 'Web form'}
              {c.forms > 1 ? ` · ${c.forms} forms` : ''}
              {c.lastAt ? ` · ${shortDateTime(c.lastAt)}` : ''}
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}
