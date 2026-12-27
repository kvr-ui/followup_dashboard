import { memo } from 'react';
import { formatDateTime, priorityClass, statusClass, getContact } from '../utils';
import { classifyDue } from '../taskStats';
import CopyButton from './CopyButton';
import DataTable from './ui/DataTable';
import { formatWatch } from '../vslStats';
import { SOURCE_LABELS } from '../labels';
import { openLead, toPhoneKey } from '../route';

// Where the lead came from, read straight off the row. The list response carries
// a denormalised `leadSource`, so this is a plain lookup in a map — never a fetch
// or a computation per row. Cost is deliberately absent: it is admin-only, needs
// the CPL lookup, and lives in the detail drawer.

function SourceBadge({ leadSource }) {
  const label = SOURCE_LABELS[leadSource];
  // No ad origin — the table's standard muted dash, same as an absent category.
  if (!label) return <span className="subtle">—</span>;
  return <span className={`badge source-badge source-${leadSource}`}>{label}</span>;
}

function TaskRow({ task, receivedAt, category, categorySource, leadSource, vslMinutes, vslPercentage }) {
  const who = task.Who_Id?.name || '—';
  const owner = task.Owner?.name || '—';
  const { phone } = getContact(task);
  // The row opens the lead page, keyed on the phone. No usable phone, no link.
  const leadKey = toPhoneKey(phone);
  const { bucket } = classifyDue(task);
  const rowClass = bucket === 'overdue' ? 'row-overdue' : bucket === 'today' ? 'row-today' : '';

  return (
    <tr
      className={leadKey ? `${rowClass} clickable-row`.trim() : rowClass}
      onClick={leadKey ? () => openLead(leadKey) : undefined}
    >
      <td>
        <div className="who">{task.Subject || '—'}</div>
      </td>
      <td>
        {category ? (
          <span
            // A category read out of the subject line is a guess. Say so, quietly —
            // don't let it pass as something the rep actually recorded in Bigin.
            className={
              categorySource === 'subject' ? 'badge badge-normal badge-inferred' : 'badge badge-normal'
            }
            title={
              categorySource === 'bigin'
                ? 'Set in Bigin'
                : 'Inferred from the task subject — not set in Bigin'
            }
          >
            {category}
          </span>
        ) : (
          <span className="subtle">—</span>
        )}
      </td>
      <td className="source-cell">
        <SourceBadge leadSource={leadSource} />
      </td>
      <td className="source-cell vsl-minutes">
        {vslMinutes ? (
          formatWatch(vslMinutes * 60, vslPercentage)
        ) : (
          // A dash covers both "never watched" and "the VSL map isn't warm yet".
          // A zero would claim we measured something.
          <span className="subtle">—</span>
        )}
      </td>
      <td>
        <div className="contact-name">{who}</div>
        {phone ? (
          <div className="phone-row">
            <a
              className="phone-link"
              href={`tel:${phone}`}
              onClick={(e) => e.stopPropagation()}
            >
              {phone}
            </a>
            <CopyButton text={phone} title="Copy phone number" />
          </div>
        ) : (
          <div className="subtle">no phone</div>
        )}
      </td>
      <td>{owner}</td>
      <td>
        <span className={statusClass(task.Status)}>{task.Status || '—'}</span>
      </td>
      <td>
        <span className={priorityClass(task.Priority)}>{task.Priority || '—'}</span>
      </td>
      <td>
        {task.Due_Date || '—'}
        {bucket === 'overdue' && <span className="tag-overdue">overdue</span>}
      </td>
      <td className="subtle">{formatDateTime(task.Created_Time)}</td>
      <td className="subtle">{formatDateTime(receivedAt)}</td>
    </tr>
  );
}

// Memoised: drawing thousands of rows is the slow part of changing a filter.
export default memo(TaskTable);

function TaskTable({ tasks }) {
  return (
    <DataTable>
      <thead>
        <tr>
          <th>Task</th>
          <th>Category</th>
          <th>Source</th>
          <th>Watched</th>
          <th>Contact</th>
          <th>Owner</th>
          <th>Status</th>
          <th>Priority</th>
          <th>Due Date</th>
          <th>Created</th>
          <th>Received</th>
        </tr>
      </thead>
      <tbody>
        {tasks.map(
          ({
            key,
            task,
            receivedAt,
            category,
            categorySource,
            leadSource,
            vslMinutes,
            vslPercentage,
          }) => (
            <TaskRow
              key={key}
              task={task}
              receivedAt={receivedAt}
              category={category}
              categorySource={categorySource}
              leadSource={leadSource}
              vslMinutes={vslMinutes}
              vslPercentage={vslPercentage}
            />
          )
        )}
      </tbody>
    </DataTable>
  );
}
