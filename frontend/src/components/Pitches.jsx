import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import Section from './ui/Section';
import EmptyState from './ui/EmptyState';
import Icon from './ui/Icon';
import { formatCount, formatDay } from '../format';
import { pitchPresets, activePreset, monthName, pitchCsv, comparisonRange, courseMatrix } from '../pitchStats';
import PitchToolbar from './pitches/PitchToolbar';
import KpiRow from './pitches/KpiRow';
import CourseBars from './pitches/CourseBars';
import RepTable from './pitches/RepTable';
import CourseMatrix, { HeatLegend } from './pitches/CourseMatrix';
import DealsTable from './pitches/DealsTable';
import '../styles/views/deals.css';
import '../styles/views/pitches.css';

// The Pitches tab — every deal ticked "Pitched" in Bigin: who pitched, when, and
// which course.
//
// Layout, top to bottom: one filter row (date first) that scopes everything;
// the headline numbers, each against a comparison period; who pitched (admins)
// beside what was pitched; the rep × course grid (admins); the deals themselves.
//
// Admins see every rep; a rep sees only their own pitches. The SERVER pins that
// scope (GET /api/deals/pitch-report) — this component only asks.

const PAGE_SIZE = 50;
const UNASSIGNED = '__unassigned';

function download(name, text) {
  // BOM so Excel reads Tamil / Hindi names as UTF-8.
  const url = URL.createObjectURL(new Blob(['﻿', text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const query = ({ from, to }, owner, course) => {
  const params = new URLSearchParams();
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  if (owner) params.set('owner', owner);
  if (course) params.set('course', course);
  return `/api/deals/pitch-report?${params}`;
};

export default function Pitches({ isAdmin }) {
  const presets = useMemo(() => pitchPresets(), []);
  const thisMonth = { from: presets[0].from, to: presets[0].to };
  const [range, setRange] = useState(thisMonth);
  const [owner, setOwner] = useState('');
  const [course, setCourse] = useState('');
  const [page, setPage] = useState(1);
  const [res, setRes] = useState(null);
  const [prev, setPrev] = useState(null); // totals for the comparison period
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // Only the newest request may paint: a slow "All time" answer must not
  // overwrite the "This month" one clicked after it.
  const seq = useRef(0);

  const compare = comparisonRange(range);

  const load = useCallback(async () => {
    const mine = (seq.current += 1);
    setLoading(true);
    setError('');
    try {
      const cmp = comparisonRange(range);
      const [r, p] = await Promise.all([
        api(query(range, owner, course)),
        // The comparison is context, not content: if it fails, the page still shows.
        cmp ? api(query(cmp, owner, course)).catch(() => null) : Promise.resolve(null),
      ]);
      if (mine !== seq.current) return;
      setRes(r);
      setPrev(p ? p.totals : null);
    } catch (e) {
      if (mine === seq.current) setError(e.message);
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [range, owner, course]);

  useEffect(() => {
    load();
  }, [load]);

  const narrow = (setter) => (value) => {
    setter(value);
    setPage(1);
  };
  const setRangeTo = narrow(setRange);
  const setOwnerTo = narrow(setOwner);
  const setCourseTo = narrow(setCourse);

  const active = activePreset(range, presets);
  const totals = res?.totals;
  const rows = res?.rows || [];
  const pages = Math.max(Math.ceil(rows.length / PAGE_SIZE), 1);
  const shown = rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const dirty = Boolean(owner || course || range.from !== thisMonth.from || range.to !== thisMonth.to);
  const matrix = courseMatrix(res);
  const showReps = isAdmin && (res?.byOwner?.length || 0) > 0;
  const showMatrix = isAdmin && matrix.columns.length > 0 && matrix.rows.length > 1;
  const empty = res && totals && totals.pitches === 0;

  const rangeLabel =
    !range.from && !range.to
      ? 'All time'
      : active?.key === 'this-month' || active?.key === 'prev-month'
        ? monthName(range.from)
        : `${range.from ? formatDay(range.from) : '…'} – ${range.to ? formatDay(range.to) : '…'}`;

  const exportCsv = () => {
    const who = owner && owner !== UNASSIGNED ? `-${owner.split('@')[0]}` : '';
    const when = range.from || range.to ? `${range.from || 'start'}_to_${range.to || 'today'}` : 'all-time';
    download(`pitches-${when}${who}.csv`, pitchCsv(rows));
  };

  return (
    <div className="pitches">
      <PitchToolbar
        presets={presets}
        active={active}
        range={range}
        onRange={setRangeTo}
        isAdmin={isAdmin}
        owner={owner}
        onOwner={setOwnerTo}
        ownerOptions={res?.options?.owners || []}
        course={course}
        onCourse={setCourseTo}
        courseOptions={res?.options?.courses || []}
        dirty={dirty}
        onClear={() => {
          setOwnerTo('');
          setCourseTo('');
          setRangeTo(thisMonth);
        }}
        onExport={exportCsv}
        canExport={rows.length > 0}
        onRefresh={load}
        loading={loading}
      />

      {error && <div className="error">{error}</div>}

      {(totals?.noPitchedDate > 0 || totals?.undatedOutsideRange > 0) && (
        <div className="pt-notes">
          {totals.noPitchedDate > 0 && (
            <p className="pt-note pitch-undated pitch-no-date-note">
              <Icon name="info" size={14} />
              {formatCount(totals.noPitchedDate)} pitch{totals.noPitchedDate === 1 ? ' is' : 'es are'} ticked Pitched in Bigin without
              a Pitched Date — counted on the day the deal was created.
            </p>
          )}
          {totals.undatedOutsideRange > 0 && (
            <p className="pt-note pitch-undated">
              <Icon name="info" size={14} />
              {formatCount(totals.undatedOutsideRange)} pitched deal{totals.undatedOutsideRange === 1 ? ' has' : 's have'} no date at all —{' '}
              {totals.undatedOutsideRange === 1 ? 'it only shows' : 'they only show'} under{' '}
              <button type="button" className="link" onClick={() => setRangeTo({ from: '', to: '' })}>
                All time
              </button>
            </p>
          )}
        </div>
      )}

      {/* While a new slice loads, the previous one stays on screen, dimmed —
          no flash, no layout jump. */}
      <div className={`pt-body${loading && res ? ' is-refreshing' : ''}`} aria-busy={loading}>
        <KpiRow
          totals={totals}
          prev={compare ? prev : null}
          compareLabel={compare?.label}
          rangeLabel={rangeLabel}
          isAdmin={isAdmin}
        />

        {empty ? (
          <Section>
            <EmptyState
              title={`No pitches ${rangeLabel === 'All time' ? 'yet' : `in ${rangeLabel}`}${owner || course ? ' for this filter' : ''}`}
            />
            <div className="pt-empty-actions">
              {active?.key !== 'prev-month' && (
                <button type="button" onClick={() => setRangeTo({ from: presets[1].from, to: presets[1].to })}>
                  Previous month
                </button>
              )}
              {(range.from || range.to) && (
                <button type="button" onClick={() => setRangeTo({ from: '', to: '' })}>
                  All time
                </button>
              )}
            </div>
          </Section>
        ) : (
          <>
            <div className="pt-stack">
              {showReps && (
                <Section title="Pitches by rep" meta="Click a rep to see only their pitches" flush className="pt-reps">
                  <RepTable reps={res.byOwner} owner={owner} onPick={setOwnerTo} clickable />
                </Section>
              )}
              <Section
                title="Pitches by course category"
                meta={totals ? `Share of ${formatCount(totals.pitches)} pitch${totals.pitches === 1 ? '' : 'es'} · click to filter` : null}
                className="pt-courses"
              >
                <CourseBars courses={res?.courses || []} selected={course} onPick={setCourseTo} />
              </Section>
            </div>

            {showMatrix && (
              <Section
                title="Rep × course category"
                meta={`${formatCount(matrix.columns.length)} course${matrix.columns.length === 1 ? '' : 's'}, most pitched first · click a number to see those pitches`}
                actions={<HeatLegend max={matrix.max} />}
                flush
              >
                <CourseMatrix
                  res={res}
                  isAdmin={isAdmin}
                  owner={owner}
                  course={course}
                  onPick={({ owner: o, course: c }) => {
                    setOwner(o);
                    setCourse(c);
                    setPage(1);
                  }}
                />
              </Section>
            )}

            <Section
              title="Pitched deals"
              meta={
                res
                  ? `${formatCount(rows.length)} deal${rows.length === 1 ? '' : 's'}${owner || course ? ' (filtered)' : ''}${
                      rows.length > PAGE_SIZE ? ` · page ${page} of ${pages}` : ''
                    } · click a row to open the lead`
                  : 'Loading…'
              }
              flush
            >
              <DealsTable rows={shown} showRep={isAdmin} />
              {pages > 1 && (
                <div className="deals-pager pt-pager">
                  <button onClick={() => setPage((p) => p - 1)} disabled={page <= 1}>
                    ← Prev
                  </button>
                  <span className="subtle">
                    Page {page} of {pages}
                  </span>
                  <button onClick={() => setPage((p) => p + 1)} disabled={page >= pages}>
                    Next →
                  </button>
                </div>
              )}
            </Section>
          </>
        )}
      </div>
    </div>
  );
}
