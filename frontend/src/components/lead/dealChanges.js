// What an "Edit pitch" save sends: only the fields that differ from the deal.
//
// Sending only changes matters: a deal someone ticked "Pitched" in Bigin
// without a date must still accept a course-only edit, and the server checks
// the date rule only when the pitch itself is touched.
//
// `form` is the drawer's state: { pitched, pitchedDate, courseCategory },
// with '' for an empty input.
export function pitchChanges(deal, form) {
  const changes = {};
  const wasPitched = Boolean(deal.pitched);
  const date = form.pitched ? form.pitchedDate || '' : '';
  const wasDate = wasPitched ? deal.pitchedDate || '' : '';

  if (form.pitched !== wasPitched) changes.pitched = form.pitched;
  if (date !== wasDate) {
    changes.pitched = form.pitched;
    changes.pitchedDate = form.pitched ? date || null : null;
  }
  if ((form.courseCategory || null) !== (deal.courseCategory || null)) {
    changes.courseCategory = form.courseCategory || null;
  }
  return changes;
}

/** Saving is blocked while the pitch is being set and has no date. */
export function needsPitchDate(changes, form, editing) {
  const pitchTouched = !editing || 'pitched' in changes;
  return pitchTouched && form.pitched && !form.pitchedDate;
}

export const MAX_DEAL_NAME = 120;
export const MAX_DESCRIPTION = 2000;

/**
 * What is wrong with the form, field by field — the same rules the server
 * enforces (backend/modules/deals/services/dealWrite.js), checked before the
 * round trip so the rep sees them at once. {} means it may be sent.
 *
 * `today` is the rep's local YYYY-MM-DD (a pitch cannot be in the future).
 */
export function validateDealForm({ editing, form, changes = {}, today }) {
  const errors = {};
  if (!editing) {
    const name = String(form.dealName || '').trim();
    if (!name) errors.dealName = 'Enter a deal name';
    else if (name.length > MAX_DEAL_NAME) errors.dealName = `Keep the deal name under ${MAX_DEAL_NAME} characters`;
    if (!form.stage) errors.stage = 'Choose a stage';
    const amount = String(form.amount ?? '').trim();
    if (amount && (!Number.isFinite(Number(amount)) || Number(amount) < 0)) {
      errors.amount = 'Amount must be zero or more';
    }
    if (String(form.description || '').trim().length > MAX_DESCRIPTION) {
      errors.description = `Keep the description under ${MAX_DESCRIPTION} characters`;
    }
  }
  if (needsPitchDate(changes, form, editing)) {
    errors.pitchedDate = 'Pick the date it was pitched';
  } else if (form.pitched && form.pitchedDate && today && form.pitchedDate > today) {
    const touched = !editing || 'pitchedDate' in changes;
    if (touched) errors.pitchedDate = 'The pitched date cannot be in the future';
  }
  return errors;
}
