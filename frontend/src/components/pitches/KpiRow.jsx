import Icon from '../ui/Icon';
import { formatCount } from '../../format';
import { kpiDelta } from '../../pitchStats';

// The headline numbers. Values in plain ink (colour is not decoration); each
// carries its change against the comparison period, coloured by whether that
// direction is GOOD for the metric — with an arrow and a sign, never colour alone.

function Delta({ current, previous, goodWhen, label }) {
  const d = kpiDelta(current, previous);
  if (!d) return null;
  const tone = d.dir === 'flat' || !goodWhen ? 'flat' : (d.dir === 'up') === (goodWhen === 'up') ? 'good' : 'bad';
  return (
    <div className={`pk-delta pk-${tone}`}>
      {d.dir !== 'flat' && <Icon name={d.dir === 'up' ? 'arrow-up' : 'arrow-down'} size={12} />}
      <span className="pk-delta-value">{d.text}</span>
      <span className="pk-delta-label">{label}</span>
    </div>
  );
}

function Kpi({ label, value, sub, hero, delta }) {
  return (
    <div className={`stat-card pk-tile${hero ? ' pk-hero' : ''}`}>
      <div className="stat-label pk-label">{label}</div>
      <div className="stat-value pk-value">{value}</div>
      {sub && <div className="stat-hint pk-sub">{sub}</div>}
      {delta}
    </div>
  );
}

export default function KpiRow({ totals, prev, compareLabel, rangeLabel, isAdmin }) {
  const t = totals;
  const p = prev || null;
  const v = (n) => (t ? formatCount(n) : '—');
  const d = (key, goodWhen) =>
    t && p ? <Delta current={t[key]} previous={p[key]} goodWhen={goodWhen} label={compareLabel} /> : null;

  return (
    <div className="pk-row">
      <Kpi hero label={`Pitches · ${rangeLabel}`} value={v(t?.pitches)} delta={d('pitches', 'up')} />
      <Kpi label="Leads pitched" value={v(t?.leads)} delta={d('leads', 'up')} />
      {isAdmin && <Kpi label="Reps pitching" value={v(t?.reps)} delta={d('reps', 'up')} />}
      <Kpi
        label="Won after pitch"
        value={v(t?.won)}
        sub={t ? `${t.conversion == null ? '—' : `${t.conversion}%`} of pitches` : null}
        delta={d('won', 'up')}
      />
      <Kpi label="Still open" value={v(t?.open)} delta={d('open', null)} />
      <Kpi label="Lost after pitch" value={v(t?.lost)} delta={d('lost', 'down')} />
    </div>
  );
}
