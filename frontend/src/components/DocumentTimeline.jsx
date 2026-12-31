import { closureEventLabel } from '../utils/closureMessages'
import { formatDocumentTimestamp } from '../utils/documentFormat'

/* eslint-disable react/prop-types */
export function DocumentTimeline({ events, showTechnicalReferences = false }) {
  if (!events.length) return null
  return <ol className="tracking-timeline">{events.map(event => {
    const assignments = event.recipients?.length ? event.recipients : (event.record.recipients || []).filter(assignment => event.assignmentIds?.includes(assignment.id))
    const target = assignments.map(assignment => [assignment.displayName || assignment.userId, assignment.dependency?.toUpperCase()].filter(Boolean).join(' · ')).filter(Boolean).join('; ')
    const closure = event.action.startsWith('CLOSURE_') || ['CLOSE_INTERVENTION', 'DOCUMENT_CLOSED'].includes(event.action)
    const observation = event.observation || event.instruction || (event.action === 'DISPATCH_CREATED' ? event.record.instruction : '')
    return <li key={event.id}><strong>{closureEventLabel(event.action)}</strong>
      <p>Usuario: {event.actorDisplayName || event.actorUserId || 'No registrado'}</p>
      <p>{closure ? 'Dependencia' : 'Dependencia de origen'}: {event.record.senderDependency?.toUpperCase() || 'No registrada'}</p>
      {target && <p>Destinatario: {target}</p>}
      {showTechnicalReferences && event.relatedDocumentId && <p>Documento relacionado: {event.relatedDocumentId}</p>}
      {event.at ? <time dateTime={event.at}>{formatDocumentTimestamp(event.at)}</time> : <p>Fecha sin registro</p>}
      {observation && <p>Observación: {observation}</p>}
    </li>
  })}</ol>
}
