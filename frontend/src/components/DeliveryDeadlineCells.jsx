import { deliveryDeadline, formatDeliveryDeadline } from '../utils/deliveryDeadline'

const labels = {
  EN_PLAZO: 'A tiempo',
  ULTIMO_DIA: 'Último día de atención',
  POR_VENCER: 'Por vencer',
  VENCIDO: 'Plazo vencido',
  ATENDIDO: 'Atendido',
  ANULADO: 'Anulado',
  SIN_PLAZO_REGISTRADO: 'Sin plazo verificable',
}

/* eslint-disable react/prop-types */
function DeadlineStatusIcon({ status }) {
  if (status === 'VENCIDO') return <svg aria-hidden="true" height="18" viewBox="0 0 18 18" width="18"><path d="M4 16V2m1 1h9l-2.1 2.5L14 8H5" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" /><path d="M5.5 3.7h7.2L11 5.5l1.7 1.8H5.5z" fill="currentColor" /></svg>
  if (['EN_PLAZO', 'ULTIMO_DIA', 'POR_VENCER'].includes(status)) return <svg aria-hidden="true" height="18" viewBox="0 0 18 18" width="18"><circle cx="9" cy="9" r="7" fill="none" stroke="currentColor" strokeWidth="1.7" /><circle cx="6.5" cy="7" r=".8" fill="currentColor" /><circle cx="11.5" cy="7" r=".8" fill="currentColor" /><path d="M5.7 10.2c.8 1.4 1.9 2.1 3.3 2.1s2.5-.7 3.3-2.1" fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.6" /></svg>
  return <span aria-hidden="true">{status === 'ATENDIDO' ? '✓' : '—'}</span>
}

export function DeliveryDeadlineCells({ assignment, now, compact = false }) {
  const deadline = deliveryDeadline(assignment, now)
  const date = deadline.dueDate || deadline.dueAt
  const deadlineCell = <td>{date ? <time dateTime={date}>{formatDeliveryDeadline(deadline)}</time> : 'No definida'}
    {!compact && deadline.calendarSource === 'PROVISIONAL' && <small className="table-secondary">Calendario laboral provisional (lunes a viernes)</small>}
    {deadline.legacyDays && <small className="table-secondary">Plazo histórico por duración</small>}
  </td>
  const statusCell = <td><span className={`delivery-deadline delivery-deadline--${deadline.status.toLowerCase()}`}>
    <DeadlineStatusIcon status={deadline.status} />
    {compact && deadline.status === 'ULTIMO_DIA' ? 'Último día' : labels[deadline.status]}
  </span></td>
  return compact ? <>{statusCell}{deadlineCell}</> : <>{deadlineCell}{statusCell}</>
}
