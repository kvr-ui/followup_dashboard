import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api';
import { toast } from '../../toast';
import { formatDateTime, formatDay } from '../../format';
import { PITCH_COMPLETION, LEAD_TEMPERATURE, STAGE_STATUS } from '../../pitchReview';
import { ClosedTag, PitchResultTag, TemperatureTag } from './PitchTags';

// The AI review of one pitched deal: how far the pitch got against the winning
// script (the flag + score), what is putting the sale at risk, and the plan
// for the next call. Read-only towards Bigin — the review lives in the dashboard.
// On a closed deal it stays as history: the last review before the deal closed.
// It then shows how the deal closed in place of a lead temperature.
export default function PitchReview({ zohoId, outcome, closedOn }) {
  const closed = outcome === 'won' || outcome === 'lost';
  const [state, setState] = useState({ loading: true, error: null, data: null });
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await api(`/api/deals/${zohoId}/pitch-review`);
      setState({ loading: false, error: null, data });
    } catch (err) {
      setState({ loading: false, error: err.message, data: null });
    }
  }, [zohoId]);

  useEffect(() => {
    load();
  }, [load]);

  // Another worker is reviewing this deal right now: check back shortly.
  const running = state.data && state.data.review && state.data.review.running;
  useEffect(() => {
    if (!running) return undefined;
    const t = setTimeout(load, 8000);
    return () => clearTimeout(t);
  }, [running, load]);

  async function refresh() {
    setBusy(true);
    try {
      const r = await api(`/api/deals/${zohoId}/pitch-review`, { method: 'POST' });
      setState({ loading: false, error: null, data: { ...state.data, review: r.review } });
      toast.success(r.outcome === 'unchanged' ? 'No new calls or notes since the last review' : 'Pitch reviewed');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (state.loading) return <div className="pr-box subtle">Loading pitch review…</div>;
  if (state.error) return <div className="pr-box subtle">Pitch review unavailable: {state.error}</div>;

  const { review, enabled } = state.data || {};
  // A closed deal keeps its last review: re-checking it would judge a finished sale.
  const reviewed = Boolean(review && review.reviewedAt);
  const refreshBtn = enabled && !(closed && reviewed) && (
    <button className="link-btn" onClick={refresh} disabled={busy || running}>
      {busy || running ? 'Reviewing…' : review ? 'Re-check' : 'Review now'}
    </button>
  );

  if (!review || review.status === 'pending' || (review.status === 'failed' && !review.reviewedAt)) {
    return (
      <div className="pr-box">
        <div className="pr-head">
          <b>Pitch review</b>
          <span className="subtle">
            {review && review.status === 'failed'
              ? `Could not be produced yet: ${review.error}`
              : closed
                ? 'This deal closed before it was reviewed. Closed deals are not reviewed automatically.'
                : enabled
                ? 'Not reviewed yet — it runs automatically after the pitch calls are transcribed.'
                : 'Pitch reviews are turned off on this server.'}
          </span>
          {refreshBtn}
        </div>
      </div>
    );
  }

  const temp = LEAD_TEMPERATURE[review.leadTemperature];
  const next = review.nextCall;
  const profile = Object.entries(review.leadProfile || {}).filter(([, v]) => v);

  return (
    <div className="pr-box">
      <div className="pr-head">
        <b>Pitch review</b>
        {/* Three different things, each tagged with what it is:
            PITCH = how well the rep pitched, SCRIPT = how much of the script was covered,
            LEAD = how close the lead is to paying. */}
        <PitchResultTag value={PITCH_COMPLETION[review.pitchCompletion] ? review.pitchCompletion : 'unverified'} />
        {review.scriptAdherence != null && (
          <span
            className="pr-tag pr-tone-accent"
            title={`Weighted coverage of the ${review.productLabel || 'winning'} script's stages, out of 100`}
          >
            <span className="pr-tag-k">Script</span>
            <span className="pr-tag-v">
              {review.scriptAdherence}/100
              {review.productLabel && <span className="pr-tag-sub">{review.productLabel}</span>}
            </span>
          </span>
        )}
        {closed ? (
          <ClosedTag outcome={outcome} />
        ) : (
          temp && <TemperatureTag value={review.leadTemperature} reason={review.temperatureReason} />
        )}
        {refreshBtn}
      </div>

      <TemperatureTrail trail={review.temperatureTrail} outcome={closed ? outcome : null} closedOn={closedOn} />

      {review.summary && <p className="pr-summary">{review.summary}</p>}

      {review.riskFlags && review.riskFlags.length > 0 && (
        <div className="pr-risks">
          {review.riskFlags.map((f) => (
            <span key={f.code} className={`badge ${f.blocking ? 'badge-high' : 'badge-normal'}`} title={f.code}>
              ⚠ {f.label}
            </span>
          ))}
        </div>
      )}

      {next && <CallPlan next={next} title={closed ? 'Last call plan before the deal closed' : 'Next call plan'} />}

      <details className="pr-details">
        <summary>How the pitch went, stage by stage</summary>
        {profile.length > 0 && (
          <div className="pr-profile">
            {profile.map(([k, v]) => (
              <span key={k}>
                <span className="subtle">{PROFILE_LABELS[k] || k}:</span> {v}
              </span>
            ))}
          </div>
        )}
        <ul className="pr-stages">
          {(review.stages || []).map((s) => {
            const st = STAGE_STATUS[s.status] || STAGE_STATUS.missed;
            return (
              <li key={s.key} className={st.cls}>
                <span className="pr-mark" aria-label={st.label}>
                  {st.mark}
                </span>
                <span className="pr-stage-name">{s.label}</span>
                {s.evidence && <span className="subtle"> — {s.evidence}</span>}
              </li>
            );
          })}
        </ul>
        {(review.objections || []).length > 0 && (
          <>
            <div className="pr-sub">Objections raised</div>
            <ul className="pr-stages">
              {review.objections.map((o, i) => (
                <li key={i}>
                  <span className="badge badge-normal">{o.status}</span> {o.objection}
                  {o.scriptReply && <div className="pr-why">Script reply: {o.scriptReply}</div>}
                </li>
              ))}
            </ul>
          </>
        )}
        <div className="pr-meta subtle">
          Reviewed {review.reviewedAt ? formatDateTime(review.reviewedAt) : '—'} from{' '}
          {review.evidence ? `${review.evidence.transcribedCalls} transcribed call(s) and ${review.evidence.notesConsidered} Bigin note(s)` : 'the calls'}
          {review.error && ` · last re-check failed: ${review.error}`}
          {(review.complianceNotes || []).length > 0 && ` · compliance guard: ${review.complianceNotes.join('; ')}`}
        </div>
      </details>

      <EarlierReviews history={review.history} />
    </div>
  );
}

// How the lead's temperature moved, latest first: what it is now (marked "Now") on top,
// then what it was before (faded, with the day and the reason). A closed deal is no longer
// Hot, Warm or Cold, so its "Now" is how it closed. Hidden while nothing has changed.
function TemperatureTrail({ trail, outcome, closedOn }) {
  const steps = [...(trail || [])].reverse();
  if (steps.length < (outcome ? 1 : 2)) return null;
  return (
    <div className="pr-trail">
      <div className="pr-sub">Lead temperature history</div>
      <ol>
        {outcome && (
          <li className="pr-trail-now">
            <span className="pr-trail-when">Now</span>
            <ClosedTag outcome={outcome} />
            <span className="pr-trail-text">{closedOn && <span className="subtle">{formatDay(closedOn)}</span>}</span>
          </li>
        )}
        {steps.map((s, i) => {
          const now = !outcome && i === 0;
          return (
            <li key={`${s.since}-${i}`} className={now ? 'pr-trail-now' : 'pr-trail-past'}>
              <span className="pr-trail-when">{now ? 'Now' : 'Before'}</span>
              <TemperatureTag value={s.temperature} mini />
              <span className="pr-trail-text">
                {s.since && <span className="subtle">{now ? 'since ' : ''}{formatDay(s.since)}</span>}
                {s.reason && ` — ${s.reason}`}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function CallPlan({ next, title }) {
  return (
    <div className="pr-next">
      <div className="pr-next-title">{title}</div>
      {next.objective && (
        <p className="pr-objective">
          <b>Goal:</b> {next.objective}
          {next.bestTime && <span className="subtle"> · Call: {next.bestTime}</span>}
        </p>
      )}
      <ol className="pr-steps">
        {next.opener && (
          <li>
            <span className="pr-step-label">Open</span> <q>{next.opener}</q>
          </li>
        )}
        {(next.talkingPoints || []).map((t, i) => (
          <li key={i}>
            <span className="pr-step-label">Say</span> <q>{t.say}</q>
            {t.why && <div className="pr-why">{t.why}</div>}
          </li>
        ))}
        {next.closeAsk && (
          <li>
            <span className="pr-step-label">Close</span> <q>{next.closeAsk}</q>
          </li>
        )}
        {next.fallbackOffer && (
          <li>
            <span className="pr-step-label">If they hesitate</span> {next.fallbackOffer}
          </li>
        )}
        {next.callbackRule && (
          <li>
            <span className="pr-step-label">End the call</span> {next.callbackRule}
          </li>
        )}
      </ol>
      {(next.objectionPrep || []).length > 0 && (
        <div className="pr-objections">
          <div className="pr-sub">Be ready for</div>
          {next.objectionPrep.map((o, i) => (
            <div key={i} className="pr-obj">
              <b>“{o.ifLeadSays}”</b> → {o.reply}
            </div>
          ))}
        </div>
      )}
      {(next.avoid || []).length > 0 && (
        <div className="pr-avoid">
          <span className="pr-sub">Don’t:</span> {next.avoid.join(' · ')}
        </div>
      )}
    </div>
  );
}

// What earlier reviews of this deal said, newest first: a re-review after a new
// call replaces the summary and call plan, and this keeps what they were.
function EarlierReviews({ history }) {
  if (!history || !history.length) return null;
  return (
    <details className="pr-details">
      <summary>Earlier reviews ({history.length})</summary>
      {history.map((h, i) => (
        <div key={h.reviewedAt || i} className="pr-earlier">
          <div className="pr-head">
            <b>{h.reviewedAt ? formatDateTime(h.reviewedAt) : '—'}</b>
            <PitchResultTag value={PITCH_COMPLETION[h.pitchCompletion] ? h.pitchCompletion : 'unverified'} />
            {h.scriptAdherence != null && <span className="subtle">Script {h.scriptAdherence}/100</span>}
            {LEAD_TEMPERATURE[h.leadTemperature] && (
              <TemperatureTag value={h.leadTemperature} reason={h.temperatureReason} />
            )}
          </div>
          {h.summary && <p className="pr-summary">{h.summary}</p>}
          {h.temperatureReason && <p className="pr-why">Lead temperature: {h.temperatureReason}</p>}
          {h.riskFlags && h.riskFlags.length > 0 && (
            <p className="pr-why">Risks: {h.riskFlags.map((f) => f.label).join(' · ')}</p>
          )}
          {h.nextCall && <CallPlan next={h.nextCall} title="Call plan at that time" />}
        </div>
      ))}
    </details>
  );
}

const PROFILE_LABELS = {
  attemptOrClass: 'Attempt / class',
  groupOrStream: 'Group / stream',
  priorMarks: 'Previous marks',
  studyMode: 'Study mode',
  decisionMaker: 'Decides',
  mainConcern: 'Main concern',
};
