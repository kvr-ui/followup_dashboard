// Small helpers shared by the lead page's parts.

export { SOURCE_LABELS } from '../../labels';

export const DEAL_OUTCOME = {
  won: { label: 'Won', cls: 'status-won' },
  lost: { label: 'Lost', cls: 'status-lost' },
  open: { label: 'Open', cls: 'status-pipeline' },
};

/** "25 Sep 2026, 2:01 pm" — the page's one date format, shared with every other tab. */
export { formatDateTime as shortDateTime } from '../../format';

// The call-score helpers live in callScore.js (dependency-free, so they unit-test in Node).
export { scoreOf, isNoConversation, callScoreStats, averageScore, plural } from './callScore';
