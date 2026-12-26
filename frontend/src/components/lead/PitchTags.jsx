import { PITCH_COMPLETION, LEAD_TEMPERATURE } from '../../pitchReview';

// The AI pitch review's two verdicts as tags — shared by the lead page's pitch review
// and the Leads list, so both read the same. Styles: .pr-tag in styles/views/lead.css.
//   PITCH  how well the rep pitched (square, green → red)
//   LEAD   how close the lead is to paying (pill with a heat meter, blue → orange)
// Sizes: default (lead page), compact, and mini for tables — no caption (the column
// already says "Pitch"), badge height, the full meaning on hover.

const size = (compact, mini) => (mini ? ' pr-tag-mini' : compact ? ' pr-tag-compact' : '');

export function PitchResultTag({ value, compact = false, mini = false }) {
  const flag = PITCH_COMPLETION[value];
  if (!flag) return null;
  return (
    <span className={`pr-tag ${flag.tone}${size(compact, mini)}`} title={`Pitch result — ${flag.short}: ${flag.hint}`}>
      {!mini && <span className="pr-tag-k">Pitch</span>}
      <span className="pr-tag-v">{flag.short}</span>
    </span>
  );
}

// A closed deal has no lead temperature: this stands in its place.
const CLOSED = {
  won: { label: 'Closed with sale', cls: 'status-won' },
  lost: { label: 'Closed without sale', cls: 'status-lost' },
};

export function ClosedTag({ outcome }) {
  const closed = CLOSED[outcome];
  return closed ? <span className={`badge ${closed.cls}`}>{closed.label}</span> : null;
}

export function TemperatureTag({ value, reason, compact = false, mini = false }) {
  const temp = LEAD_TEMPERATURE[value];
  if (!temp) return null;
  return (
    <span
      className={`pr-tag pr-temp ${temp.cls}${size(compact, mini)}`}
      title={`Lead temperature — ${temp.label}: ${temp.hint}${reason ? ` ${reason}` : ''}`}
    >
      {!mini && <span className="pr-tag-k">Lead</span>}
      <span className="pr-tag-v">
        <span className="pr-temp-meter" aria-hidden="true">
          {[1, 2, 3, 4].map((i) => (
            <i key={i} className={i <= temp.level ? 'on' : ''} />
          ))}
        </span>
        {temp.label}
      </span>
    </span>
  );
}
