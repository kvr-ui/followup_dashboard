import DataTable from '../ui/DataTable';
import { openLead } from '../../route';
import { formatDay, formatRupeesWhole } from '../../format';
import { DEAL_OUTCOME } from '../lead/format';

// Every pitched deal in the slice, newest pitch first. A row opens its lead.
export default function DealsTable({ rows, showRep }) {
  return (
    <DataTable className="dt-table">
      <thead>
        <tr>
          <th>Pitched date</th>
          <th>Lead</th>
          <th>Deal</th>
          {showRep && <th>Rep</th>}
          <th>Course category</th>
          <th>Stage</th>
          <th>Outcome</th>
          <th className="num">Amount</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const outcome = DEAL_OUTCOME[r.outcome] || DEAL_OUTCOME.open;
          return (
            <tr
              key={r.zohoId}
              className={r.phoneKey ? 'clickable-row' : undefined}
              onClick={r.phoneKey ? () => openLead(r.phoneKey) : undefined}
            >
              <td className="dt-date">
                {r.day ? formatDay(r.day) : <span className="subtle">No date</span>}
                {r.dateAssumed && (
                  <div
                    className="dt-assumed pitch-assumed"
                    title="Ticked Pitched in Bigin without a Pitched Date — counted on the day the deal was created"
                  >
                    No Pitched Date · deal created
                  </div>
                )}
              </td>
              <td className="deals-lead">
                {r.phoneKey ? (
                  <a
                    href={`#/lead/${r.phoneKey}`}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      openLead(r.phoneKey);
                    }}
                  >
                    {r.contactName || r.phoneKey}
                  </a>
                ) : (
                  r.contactName || '—'
                )}
              </td>
              <td className="dt-deal">{r.name || '—'}</td>
              {showRep && <td>{r.ownerName || r.ownerEmail || <span className="subtle">Unassigned</span>}</td>}
              <td>{r.courseCategory || <span className="subtle">—</span>}</td>
              <td className="subtle">{r.stage || '—'}</td>
              <td>
                <span className={`badge ${outcome.cls}`}>{outcome.label}</span>
              </td>
              <td className="num">{r.amount ? formatRupeesWhole(r.amount) : <span className="subtle">—</span>}</td>
            </tr>
          );
        })}
      </tbody>
    </DataTable>
  );
}
