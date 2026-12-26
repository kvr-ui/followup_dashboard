// Labels for the AI pitch review (backend: modules/deals/pitchReview).
// The flag values are the backend's enum — keep the two in step.

export const PITCH_COMPLETION = {
  complete: { tone: 'pr-tone-green', label: 'Pitch complete', short: 'Complete', cls: 'status-won', hint: 'Every core stage of the winning script was delivered and the call ended on a fixed next step.' },
  partial: { tone: 'pr-tone-amber', label: 'Pitch partial', short: 'Partial', cls: 'status-pipeline', hint: 'A real pitch, with gaps against the winning script.' },
  incomplete: { tone: 'pr-tone-red', label: 'Pitch incomplete', short: 'Incomplete', cls: 'status-lost', hint: 'Two or more core stages (discovery, "we make you study", fees, close) are missing.' },
  unverified: { tone: 'pr-tone-slate', label: 'Pitch unverified', short: 'Unverified', cls: 'status-not-started', hint: 'Marked Pitched, but the calls and Bigin notes show no pitch.' },
};

// How close the LEAD is to paying, closest first (`rank` numbers the filter). Shown as its
// own kind of tag (a pill with a 4-bar heat meter), so it never reads as the pitch result
// next to it. `level` fills the meter.
export const LEAD_TEMPERATURE = {
  hot: { rank: 1, label: 'Hot', level: 4, cls: 'pr-temp-hot', hint: 'Agreed to pay — only the link, date or documents are left.' },
  ready_to_close: { rank: 2, label: 'Ready to Close', level: 3, cls: 'pr-temp-ready', hint: 'Wants to join — one or two last things to settle before paying.' },
  warm: { rank: 3, label: 'Warm', level: 2, cls: 'pr-temp-warm', hint: 'Interested, but has not said they want to join.' },
  cold: { rank: 4, label: 'Cold', level: 1, cls: 'pr-temp-cold', hint: 'Not interested, not answering or putting it off.' },
};

export const STAGE_STATUS = {
  done: { label: 'Done', cls: 'pr-stage-done', mark: '✓' },
  partial: { label: 'Partial', cls: 'pr-stage-partial', mark: '◐' },
  missed: { label: 'Missed', cls: 'pr-stage-missed', mark: '✗' },
  not_applicable: { label: 'N/A', cls: 'pr-stage-na', mark: '–' },
};
