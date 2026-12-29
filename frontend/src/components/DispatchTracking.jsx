/* eslint-disable react/prop-types */
import { useEffect, useId, useState } from 'react'
import { useDeadlineClock } from '../hooks/useDeadlineClock'
import { DeliveryDeadlineCells } from './DeliveryDeadlineCells'
import { DirectorWorkload } from './DirectorWorkload'
import { PanelPage } from './PanelPage'
import { Icon } from './Icon'
import { formatDocumentDate, formatDocumentTimestamp } from '../utils/documentFormat'
import { dispatchTrackingRows } from '../utils/dispatchTracking'
import { responsibleColor } from '../utils/responsibleColors'
import { getClosureEvaluation } from '../api/alfresco'
import { trackingClosure } from '../utils/trackingClosure'

function AssignmentTable({ rows, openDocument, showAssignmentMetadata = false, openDetails }) {
  const now = useDeadlineClock()
  return <div className="table-scroll"><table className="document-table tracking-table">
    <thead><tr>
      {openDocument && <th scope="col">Documento</th>}
      <th scope="col">Encargado</th><th scope="col">Fecha de llegada</th>
      <th scope="col">Fecha de despacho</th><th scope="col">Plazo</th>
      <th scope="col">Fecha limite</th><th scope="col">Detalle</th>
      {showAssignmentMetadata && <><th scope="col">Registro de atencion</th><th scope="col">Fecha de asignacion individual</th><th scope="col">Prioridad del encargo</th></>}
    </tr></thead>
    <tbody>{rows.map((row) => <tr key={row.id}>
      {openDocument && <td><button className="document-link" onClick={() => openDocument(row.documentId)} type="button">{row.documentName}</button></td>}
      <td><i aria-hidden="true" className="responsibility-dot" style={{ '--assignment-color': responsibleColor(row.assignment.userId) }} />{row.responsible}</td>
      <td>{row.receivedAt ? formatDocumentDate(row.receivedAt) : '\u2014'}</td>
      <td>{formatDocumentDate(row.date)}</td>
      <DeliveryDeadlineCells assignment={row.assignment} now={now} compact />
      <td><button aria-label="Ver detalle" className="tracking-details-button" onClick={() => openDetails?.(row)} title="Ver detalle" type="button"><Icon name="eye" size={17} /></button></td>
      {showAssignmentMetadata && <td>{row.assignment.status === 'ATENDIDO' ? <>{formatDocumentDate(row.assignment.attendedAt)}{row.assignment.attendedByUserId && <> · {row.assignment.attendedByUserId}</>}</> : '\u2014'}</td>}
      {showAssignmentMetadata && <><td>{formatDocumentDate(row.assignedAt)}</td><td>{row.priority || 'No registrada'}</td></>}
    </tr>)}</tbody>
  </table></div>
}

export function DispatchAssignmentDetails({ rows }) {
  const active = rows.filter((row) => row.active)
  const history = rows.filter((row) => !row.active)
  const attended = history.filter(row => row.assignment.status === 'ATENDIDO').length
  return <section className="dispatch-summary" aria-label="Detalle de encargos">
    <p>Pendientes {active.length} · Atendidos {attended} · Encargos visibles {rows.length}</p>
    <h3>Encargos activos</h3>
    {active.length ? <AssignmentTable rows={active} showAssignmentMetadata /> : <p>No hay encargos activos.</p>}
    <h3>Historial de encargos</h3>
    {history.length ? <AssignmentTable rows={history} showAssignmentMetadata /> : <p>No hay encargos historicos.</p>}
  </section>
}

export function DispatchTracking({ title, description, documents, dispatchRecords, error, loading }) {
  const [selectedDocument, setSelectedDocument] = useState(null)
  const [detailState, setDetailState] = useState({ loading: false, closure: null, error: '' })
  const [selectedId, setSelectedId] = useState('')
  const [tab, setTab] = useState('document')
  const tabId = useId()
  const tabs = [['document', 'Por documento'], ['workload', 'Carga por responsable']]
  function navigateTabs(event) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : Number(tab === 'document')
    setTab(tabs[index][0])
    event.currentTarget.querySelectorAll('[role=tab]')[index].focus()
  }
  const rows = error ? [] : dispatchTrackingRows(dispatchRecords, documents)
  const selectedRows = rows.filter((row) => row.documentId === selectedId)
  useEffect(() => {
    if (!selectedDocument) return undefined
    function closeOnEscape(event) { if (event.key === 'Escape') setSelectedDocument(null) }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [selectedDocument])
  useEffect(() => {
    if (!selectedDocument) return undefined
    let active = true
    const documentId = selectedDocument.documentId
    setDetailState({ documentId, loading: true, closure: null, error: false })
    getClosureEvaluation(documentId).then(closure => {
      if (active) setDetailState({ documentId, loading: false, closure, error: false })
    }).catch(error => {
      if (!active) return
      console.warn('[Seguimiento] No se pudo consultar el cierre', error.message)
      setDetailState({ documentId, loading: false, closure: null, error: true })
    })
    return () => { active = false }
  }, [selectedDocument])
  const document = documents.find(item => item.id === selectedDocument?.documentId)
  const documentRecords = dispatchRecords.filter(record => record.persistence === 'alfresco' && record.documentId === selectedDocument?.documentId)
  const historyById = new Map()
  for (const record of documentRecords) for (const event of record.history || []) {
    const previous = historyById.get(event.id)
    if (!previous || event.dispatchId === record.id) historyById.set(event.id, { ...event, record })
  }
  const timeline = [...historyById.values()]
  if (document?.emissionDate) timeline.push({ id: `emission:${document.id}`, action: 'DOCUMENT_EMITTED', at: document.emissionDate,
    actorUserId: document.documentIdentity?.officialIssuer?.userId || document.createdByUserId || '', record: { senderDependency: document.emittedOrigin?.dependency || '' } })
  timeline.sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0))
  const detail = detailState.documentId === selectedDocument?.documentId ? detailState : { loading: true }
  const persistedTimeline = detail.closure?.documentTimeline || []
  const timelineById = new Map(timeline.map(event => [event.id, event]))
  for (const event of persistedTimeline) timelineById.set(event.id, { ...event, record: { senderDependency: event.dependency, recipients: event.recipients || [], instruction: event.observation || '' } })
  const allAssignments = documentRecords.flatMap(record => record.recipients || [])
  const currentResponsibles = [...new Map(allAssignments.filter(item => ['ASIGNADO', 'DESPACHADO'].includes(item.status)).map(item => [item.userId, item])).values()]
  const currentResponsibleIds = new Set(currentResponsibles.map(item => item.userId))
  const previousResponsibles = [...new Map(allAssignments.filter(item => ['ATENDIDO', 'ANULADO'].includes(item.status) && !currentResponsibleIds.has(item.userId))
    .map(item => [item.userId, item])).values()]
  const currentDependencies = [...new Set(currentResponsibles.map(item => item.dependency).filter(Boolean))]
  const { closed, inProcess, closures, finalClosure } = trackingClosure(document || { id: selectedDocument?.documentId }, allAssignments, detail.closure)
  const displayedTimeline = [...timelineById.values()].sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0))
  if (finalClosure) {
    const index = displayedTimeline.findIndex(event => event.action === 'CLOSE_INTERVENTION' &&
      event.at === finalClosure.at && event.record.senderDependency?.toLowerCase() === finalClosure.dependency.toLowerCase())
    const existing = index < 0 ? null : displayedTimeline.splice(index, 1)[0]
    displayedTimeline.push({ ...existing, id: existing?.id || 'document-closed', action: 'DOCUMENT_CLOSED',
      at: finalClosure.at, actorUserId: finalClosure.actorUserId || existing?.actorUserId,
      record: existing?.record || { senderDependency: finalClosure.dependency } })
  }
  const documentState = closed ? 'Documento cerrado' : inProcess ? 'Documento en proceso' : 'Estado pendiente de verificación'
  const originDependency = document?.emittedOrigin?.dependency || document?.documentIdentity?.originalDependency || ''
  const recipientDependency = document?.recipientDependencyId || ''
  const currentDependencyLabel = currentDependencies.length ? currentDependencies.map(value => value.toUpperCase()).join(', ') : 'No verificada'
  const timelineAction = event => ({ DOCUMENT_EMITTED: 'Documento emitido', DISPATCH_CREATED: 'Documento derivado o asignado', ASSIGNMENT_ATTENDED: 'Encargo atendido', RESPONSE_LINKED: 'Respuesta vinculada', DOCUMENT_RESPONSE_LINKED: 'Documento de respuesta vinculado', CLOSURE_REQUESTED: 'Cierre solicitado', CLOSURE_APPROVED: 'Cierre aprobado', CLOSURE_ABORTED: 'Solicitud de cierre no aprobada', CLOSE_INTERVENTION: 'Cierre formal registrado', DOCUMENT_CLOSED: 'Documento cerrado' }[event.action] || event.action)
  return <PanelPage title={title} description={description}>
    <div className="tracking-tabs" role="tablist" aria-label="Vistas de seguimiento" onKeyDown={navigateTabs}>
      {tabs.map(([id, label]) => <button key={id} type="button" role="tab" id={tabId + id}
        aria-controls={tabId + id + '-panel'} aria-selected={tab === id} tabIndex={tab === id ? 0 : -1}
        className="button-secondary" onClick={() => setTab(id)}>{label}</button>)}
    </div>
    <div role="tabpanel" aria-labelledby={tabId + 'document'} id={tabId + 'document-panel'} hidden={tab !== 'document'}>
      {error ? <p className="form-message form-message--error" role="alert">{error}</p>
        : rows.length ? <AssignmentTable rows={rows} openDocument={setSelectedId} openDetails={setSelectedDocument} />
          : <p className="empty-state" role="status">{loading ? 'Consultando encargos...' : 'No hay encargos registrados para mostrar.'}</p>}
      {selectedRows.length > 0 && <section className="document-preview" aria-label="Detalle de encargos del documento">
        <div className="document-preview__header"><h2>{selectedRows[0].documentName}</h2>
          <button className="button-secondary" onClick={() => setSelectedId('')} type="button">Cerrar detalle</button></div>
        <DispatchAssignmentDetails rows={selectedRows} />
      </section>}
    </div>
    <div role="tabpanel" aria-labelledby={tabId + 'workload'} id={tabId + 'workload-panel'} hidden={tab !== 'workload'}>
      {tab === 'workload' && <DirectorWorkload />}
    </div>
    {selectedDocument && <div className="tracking-modal-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelectedDocument(null) }}>
      <section aria-labelledby="tracking-modal-title" aria-modal="true" className="tracking-modal" role="dialog">
        <header className="tracking-modal__header"><div><h2 id="tracking-modal-title">Seguimiento del documento</h2><p>{document?.documentNumber || document?.subject || document?.attachmentName || selectedDocument.documentName}</p></div>
          <button aria-label="Cerrar" className="tracking-modal__close" onClick={() => setSelectedDocument(null)} type="button"><Icon name="close" size={18} /></button>
        </header>
        <div className="tracking-modal__body">
          <div className={`tracking-status ${closed ? 'is-closed' : inProcess ? 'is-open' : 'is-pending'}`}>{documentState}</div>
          <dl className="tracking-document-facts"><div><dt>Asunto</dt><dd>{document?.subject || 'No registrado'}</dd></div><div><dt>Dependencia emisora</dt><dd>{originDependency || 'No verificada'}</dd></div><div><dt>Dependencia destinataria</dt><dd>{recipientDependency || document?.recipientName || 'No registrada'}</dd></div><div><dt>Dependencia actual</dt><dd>{currentDependencyLabel}</dd></div><div><dt>Estado documental</dt><dd>{documentState}</dd></div><div><dt>Responsables actuales</dt><dd>{currentResponsibles.length ? currentResponsibles.map(person => `${person.displayName || person.userId}${person.unit?.name ? ` · ${person.unit.name}` : ''}`).join('; ') : 'No hay responsables activos verificados'}</dd></div><div><dt>Responsables anteriores</dt><dd>{previousResponsibles.length ? previousResponsibles.map(person => `${person.displayName || person.userId}${person.dependency ? ` · ${person.dependency.toUpperCase()}` : ''}`).join('; ') : 'No hay responsables anteriores registrados'}</dd></div></dl>
          {closed && <p className="tracking-closure-fact">Cierre definitivo acreditado{closures.length ? ` · ${closures.map(item => `${item.dependency.toUpperCase()} ${formatDocumentTimestamp(item.at)}`).join('; ')}` : ''}</p>}
          <h3>Recorrido documental</h3>
          {detail.loading && !closed && <p role="status">Consultando el estado de cierre…</p>}
          {detail.error && <p className="form-message" role="status">{closed
            ? 'El cierre est? acreditado. No se pudo actualizar su registro en esta consulta.'
            : 'No se pudo actualizar la verificaci?n del cierre. Vuelve a abrir el detalle para reintentar.'}</p>}
          {!detail.loading && detail.closure?.uncertain && !closed && <p className="form-message" role="status">El registro de cierre requiere verificación adicional.</p>}
          {!detail.loading && !displayedTimeline.length && <p role="status">No hay eventos de recorrido disponibles para este documento.</p>}
          {displayedTimeline.length > 0 && <ol className="tracking-timeline">{displayedTimeline.map(event => {
            const assignments = event.recipients?.length ? event.recipients : (event.record.recipients || []).filter(assignment => event.assignmentIds?.includes(assignment.id))
            const target = assignments.map(assignment => `${assignment.displayName || assignment.userId}${assignment.dependency ? ` · ${assignment.dependency.toUpperCase()}` : ''}`).join('; ')
            const closureEvent = event.action.startsWith('CLOSURE_') || ['CLOSE_INTERVENTION', 'DOCUMENT_CLOSED'].includes(event.action)
            return <li key={event.id}><strong>{timelineAction(event)}</strong><p>Usuario: {event.actorDisplayName || event.actorUserId || 'No registrado'}</p><p>{closureEvent ? 'Dependencia' : 'Dependencia de origen'}: {event.record.senderDependency?.toUpperCase() || 'No registrada'}</p>{target && <p>Destinatario: {target}</p>}{event.relatedDocumentId && <p>Documento relacionado: {event.relatedDocumentId}</p>}<time>{formatDocumentTimestamp(event.at)}</time>{event.instruction && <p>Observación: {event.instruction}</p>}</li>
          })}</ol>}
        </div>
        <footer><button className="button-secondary" onClick={() => setSelectedDocument(null)} type="button">Cerrar</button></footer>
      </section>
    </div>}
  </PanelPage>
}
