// The day a pitch counts on.
//
// Bigin's Pitched Date when the rep filled it in. Bigin does not require it, so a
// deal can be ticked Pitched with no date — that pitch still happened, so it
// counts on the day the DEAL WAS CREATED in Bigin (Created_Time; our mirror's
// createdAt for deals stored before that field existed), as an IST calendar day.
// `assumed: true` marks the fallback so every screen can say so.
//
// Shared by the Pitches page (pitchReport) and the Leads page (leadList), so the
// two never disagree about which day a pitch belongs to.

const IST_MS = 5.5 * 60 * 60 * 1000;

function istDay(value) {
  if (!value) return null;
  const t = new Date(value).getTime();
  if (!Number.isFinite(t)) return null;
  return new Date(t + IST_MS).toISOString().slice(0, 10);
}

/** @returns {{ day: string|null, assumed: boolean }} */
function pitchDay(deal) {
  if (deal && deal.pitchedDate) return { day: deal.pitchedDate, assumed: false };
  const day = istDay(deal && (deal.createdTime || deal.createdAt));
  return { day, assumed: Boolean(day) };
}

module.exports = { pitchDay, istDay };
