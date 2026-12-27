import { useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import { toast } from '../../toast';
import { pitchChanges, validateDealForm, MAX_DEAL_NAME } from './dealChanges';
import Spinner from '../ui/Spinner';

// The deal form, in a side drawer, laid out like Bigin's own "Create Deal".
//
//   create: <DealForm phoneKey contactName onClose onSaved />
//           POST /api/deals — always in the Sale pipeline (BIGIN_DEAL_PIPELINE)
//   edit:   <DealForm deal onClose onSaved />
//           PATCH /api/deals/:zohoId — the pitch only (Pitched, date, course)
//
// Stages and Course Category options come from GET /api/deals/form-options,
// which reads them live from Bigin, so a new option there shows up here.
//
// Feedback: Save is always clickable (unless Bigin itself is not ready). A
// click with problems marks each bad field in red and raises a toast; a save
// raises a success toast; a server refusal raises an error toast and stays in
// the drawer with the rep's input intact.

/** Today as YYYY-MM-DD in the rep's own timezone (not UTC — IST is ahead). */
function today() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Field order, for "focus the first problem".
const ORDER = ['dealName', 'stage', 'amount', 'description', 'pitchedDate'];

function FieldError({ msg }) {
  return msg ? (
    <span className="deal-field-error" role="alert">
      {msg}
    </span>
  ) : null;
}

export default function DealForm({ deal, phoneKey, contactName, onClose, onSaved }) {
  const editing = Boolean(deal);

  const [options, setOptions] = useState(null); // { pipeline, stages, courseCategories, missing }
  const [optionsError, setOptionsError] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [errors, setErrors] = useState({}); // field -> message, shown after a Save click

  const [dealName, setDealName] = useState(contactName || '');
  const [stage, setStage] = useState('');
  const [closingDate, setClosingDate] = useState('');
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [pitched, setPitched] = useState(Boolean(deal?.pitched));
  const [pitchedDate, setPitchedDate] = useState(deal?.pitchedDate || '');
  const [courseCategory, setCourseCategory] = useState(deal?.courseCategory || '');

  const refs = { dealName: useRef(null), stage: useRef(null), amount: useRef(null), description: useRef(null), pitchedDate: useRef(null) };

  useEffect(() => {
    api('/api/deals/form-options')
      .then(setOptions)
      .catch((err) => {
        setOptionsError(err.message);
        toast.error(`Could not load the deal form: ${err.message}`);
      });
  }, []);

  // Escape closes, like the call drawer's backdrop click.
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && !busy && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  /** Change a field and clear its error, so red goes away as the rep fixes it. */
  const edit = (field, setter) => (value) => {
    setter(value);
    if (errors[field]) setErrors(({ [field]: _gone, ...rest }) => rest);
  };

  function togglePitched(checked) {
    setPitched(checked);
    // Ticking defaults the date to today; unticking clears it (Bigin does the same on save).
    if (checked && !pitchedDate) setPitchedDate(today());
    if (!checked) setPitchedDate('');
    if (errors.pitchedDate) setErrors(({ pitchedDate: _gone, ...rest }) => rest);
  }

  // An edit sends only what changed (see dealChanges.js).
  const form = { dealName, stage, amount, description, pitched, pitchedDate, courseCategory };
  const changes = editing ? pitchChanges(deal, form) : {};
  const pitchTouched = !editing || 'pitched' in changes;

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    setError('');

    if (editing && !Object.keys(changes).length) {
      toast.info('Nothing to save — no changes made');
      return;
    }

    const found = validateDealForm({ editing, form, changes, today: today() });
    setErrors(found);
    const bad = ORDER.filter((k) => found[k]);
    if (bad.length) {
      toast.error(bad.length === 1 ? found[bad[0]] : `Please fix ${bad.length} highlighted fields`);
      refs[bad[0]]?.current?.focus();
      return;
    }

    setBusy(true);
    try {
      if (editing) {
        await api(`/api/deals/${encodeURIComponent(deal.zohoId)}`, { method: 'PATCH', body: changes });
        toast.success('Pitch updated in Bigin');
      } else {
        await api('/api/deals', {
          method: 'POST',
          body: {
            phoneKey,
            dealName: dealName.trim(),
            stage,
            closingDate: closingDate || null,
            amount,
            description,
            pitched,
            pitchedDate: pitched ? pitchedDate : null,
            courseCategory: courseCategory || null,
          },
        });
        toast.success(`Deal “${dealName.trim()}” created in Bigin`);
      }
      onSaved?.();
      onClose();
    } catch (err) {
      if (err.status === 409) {
        // The deal already exists (a double click, or a retry after a timeout):
        // not a failure — show it.
        toast.info(err.message);
        onSaved?.();
        onClose();
        return;
      }
      if (err.status === 410) {
        // Deleted in Bigin since the page loaded — the server already dropped it;
        // reload so it disappears here too.
        toast.error(err.message);
        onSaved?.();
        onClose();
        return;
      }
      setError(err.message);
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  }

  // Save is off only while saving or while Bigin itself is not ready.
  const blocked = !options || (options.missing && options.missing.length > 0);
  const cls = (field) => (errors[field] ? 'deal-field has-error' : 'deal-field');

  // A stored value Bigin no longer offers stays selectable, so an edit never silently drops it.
  const courses = options?.courseCategories || [];
  const courseList = courseCategory && !courses.includes(courseCategory) ? [courseCategory, ...courses] : courses;

  return (
    <div className="drawer-backdrop" onClick={() => !busy && onClose()}>
      <aside className="drawer" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <h2>{editing ? `Pitch — ${deal.name || 'Deal'}` : 'Create deal'}</h2>
          <button className="link-danger" onClick={onClose} disabled={busy} aria-label="Close">
            ✕
          </button>
        </div>

        {optionsError && <div className="error">{optionsError}</div>}
        {options?.missing?.length > 0 && (
          <div className="error">
            Bigin is missing {options.missing.join(', ')} — deals can’t be saved until that is fixed in Bigin.
          </div>
        )}
        {error && <div className="error">{error}</div>}
        {!options && !optionsError && <Spinner small label="Loading Bigin fields…" />}

        {/* noValidate: our own messages, not the browser's bubbles. */}
        <form className="deal-form" onSubmit={submit} noValidate>
          {!editing && (
            <section className="drawer-section">
              <div className="deal-form-pipeline subtle">
                Pipeline: <b>{options?.pipeline || 'Sale'}</b>
              </div>
              <label className={cls('dealName')}>
                <span className="field-label">Deal name *</span>
                <input
                  ref={refs.dealName}
                  value={dealName}
                  maxLength={MAX_DEAL_NAME}
                  aria-invalid={Boolean(errors.dealName)}
                  onChange={(e) => edit('dealName', setDealName)(e.target.value)}
                />
                <FieldError msg={errors.dealName} />
              </label>
              <label className={cls('stage')}>
                <span className="field-label">Stage *</span>
                <select
                  ref={refs.stage}
                  value={stage}
                  aria-invalid={Boolean(errors.stage)}
                  onChange={(e) => edit('stage', setStage)(e.target.value)}
                >
                  <option value="">Choose a stage</option>
                  {(options?.stages || []).map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
                <FieldError msg={errors.stage} />
              </label>
              <div className="deal-form-row">
                <label className="deal-field">
                  <span className="field-label">Closing date</span>
                  <input type="date" value={closingDate} onChange={(e) => setClosingDate(e.target.value)} />
                </label>
                <label className={cls('amount')}>
                  <span className="field-label">Amount (₹)</span>
                  <input
                    ref={refs.amount}
                    type="number"
                    min="0"
                    step="1"
                    value={amount}
                    aria-invalid={Boolean(errors.amount)}
                    onChange={(e) => edit('amount', setAmount)(e.target.value)}
                  />
                  <FieldError msg={errors.amount} />
                </label>
              </div>
              <label className={cls('description')}>
                <span className="field-label">Description</span>
                <textarea
                  ref={refs.description}
                  rows={2}
                  value={description}
                  placeholder="A few words about this deal"
                  onChange={(e) => edit('description', setDescription)(e.target.value)}
                />
                <FieldError msg={errors.description} />
              </label>
            </section>
          )}

          <section className="drawer-section">
            <label className="deal-check">
              <input type="checkbox" checked={pitched} onChange={(e) => togglePitched(e.target.checked)} />
              <span>Pitched</span>
            </label>
            <div className="deal-form-row">
              <label className={cls('pitchedDate')}>
                <span className="field-label">Pitched date{pitched && pitchTouched ? ' *' : ''}</span>
                <input
                  ref={refs.pitchedDate}
                  type="date"
                  value={pitchedDate}
                  disabled={!pitched}
                  max={today()}
                  aria-invalid={Boolean(errors.pitchedDate)}
                  onChange={(e) => edit('pitchedDate', setPitchedDate)(e.target.value)}
                />
                <FieldError msg={errors.pitchedDate} />
              </label>
              <label className="deal-field">
                <span className="field-label">Course category</span>
                <select value={courseCategory} onChange={(e) => setCourseCategory(e.target.value)}>
                  <option value="">-None-</option>
                  {courseList.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </section>

          <div className="deal-form-actions">
            <button type="button" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button type="submit" disabled={busy || blocked}>
              {busy ? 'Saving to Bigin…' : !options && !optionsError ? 'Loading…' : 'Save'}
            </button>
          </div>
        </form>
      </aside>
    </div>
  );
}
