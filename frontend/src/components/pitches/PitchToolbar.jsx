import Icon from '../ui/Icon';

// The one filter row for the whole Pitches page: Pitched Date first (presets,
// then a custom range), then Rep and Course, then the page actions. Every
// figure, chart and table below re-renders against this one slice.
export default function PitchToolbar({
  presets,
  active,
  range,
  onRange,
  isAdmin,
  owner,
  onOwner,
  ownerOptions,
  course,
  onCourse,
  courseOptions,
  dirty,
  onClear,
  onExport,
  canExport,
  onRefresh,
  loading,
}) {
  return (
    <div className="pt-toolbar" role="toolbar" aria-label="Pitch filters">
      <div className="pt-row">
        <div className="pt-range" role="group" aria-label="Pitched date">
          <span className="pt-label">Pitched date</span>
          <div className="tabs pt-presets">
            {presets.map((p) => (
              <button
                key={p.key}
                type="button"
                className={active?.key === p.key ? 'tab active' : 'tab'}
                aria-pressed={active?.key === p.key}
                onClick={() => onRange({ from: p.from, to: p.to })}
              >
                {p.label}
              </button>
            ))}
          </div>
          <div className="pt-dates">
            <input
              type="date"
              aria-label="Pitched from"
              value={range.from}
              max={range.to || undefined}
              onChange={(e) => onRange({ ...range, from: e.target.value })}
            />
            <span className="pt-dash" aria-hidden="true">
              –
            </span>
            <input
              type="date"
              aria-label="Pitched to"
              value={range.to}
              min={range.from || undefined}
              onChange={(e) => onRange({ ...range, to: e.target.value })}
            />
          </div>
        </div>

        <div className="pt-actions">
          <button type="button" onClick={onExport} disabled={!canExport} title="Download the pitched deals below as CSV">
            <Icon name="download" size={15} />
            Export CSV
          </button>
          <button type="button" className="pt-icon-btn" onClick={onRefresh} disabled={loading} aria-label="Refresh" title="Refresh">
            <Icon name="refresh" size={15} />
          </button>
        </div>
      </div>

      <div className="pt-row pt-row-filters">
        {isAdmin && (
          <label className="pt-field">
            <span className="pt-label">Rep</span>
            <select value={owner} onChange={(e) => onOwner(e.target.value)}>
              <option value="">All reps</option>
              {owner && !ownerOptions.some((o) => o.value === owner) && <option value={owner}>{owner}</option>}
              {ownerOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        )}

        <label className="pt-field">
          <span className="pt-label">Course category</span>
          <select value={course} onChange={(e) => onCourse(e.target.value)}>
            <option value="">All courses</option>
            {course && course !== '__none' && !courseOptions.includes(course) && <option value={course}>{course}</option>}
            {courseOptions.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
            <option value="__none">No course</option>
          </select>
        </label>

        {dirty && (
          <button type="button" className="pt-clear" onClick={onClear}>
            <Icon name="x" size={14} />
            Clear
          </button>
        )}
      </div>
    </div>
  );
}
