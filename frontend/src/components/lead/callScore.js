// How a lead's calls turn into its average call score. No imports: unit-tested in Node.

export function scoreOf(call) {
  return call.grade && Number.isFinite(call.grade.score) ? call.grade.score : null;
}

/**
 * The grader's "not_gradeable": no sales conversation happened (missed, wrong number,
 * a few seconds of "call me back"). It is scored 0, but that 0 says nothing about the
 * rep's selling — so, as in the Calls report, it never enters an average.
 */
export const isNoConversation = (call) => call?.grade?.breakdown?.callType === 'not_gradeable';

/**
 * What the lead's calls add up to, for the average and the line that explains it.
 *   average         mean score of the sales calls, rounded; null when there are none
 *   scored          sales calls in that average
 *   noConversation  graded, but no sales conversation — left out of the average
 *   pending         recorded, not scored yet (awaiting transcript, failed, …)
 *   unrecorded      no recording, so nothing to score
 */
export function callScoreStats(calls = []) {
  const s = { total: calls.length, average: null, scored: 0, noConversation: 0, pending: 0, unrecorded: 0 };
  let sum = 0;
  for (const call of calls) {
    const score = scoreOf(call);
    if (score != null && isNoConversation(call)) s.noConversation += 1;
    else if (score != null) {
      s.scored += 1;
      sum += score;
    } else if (call.hasRecording) s.pending += 1;
    else s.unrecorded += 1;
  }
  if (s.scored) s.average = Math.round(sum / s.scored);
  return s;
}

/** Mean score of the lead's sales calls; null when none has been scored. */
export function averageScore(calls) {
  return callScoreStats(calls).average;
}

/** "5 calls", "1 call". */
export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
