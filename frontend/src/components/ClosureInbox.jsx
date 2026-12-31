/* eslint-disable react/prop-types */
import { useEffect, useId, useRef, useState } from 'react'
import { getClosureInbox } from '../api/alfresco'
import { useAssignmentInbox } from '../hooks/useAssignmentInbox'
import { closureReasonMessage, closureEventLabel } from '../utils/closureMessages'
import { formatDocumentTimestamp } from '../utils/documentFormat'
import { closurePage, documentName, labelFor } from '../utils/closureInboxView'
import { ClosurePanel } from './ClosurePanel'
import { RelatedResponses } from './RelatedResponses'
import { PdfPreview } from './PdfPreview'
import './ClosureInbox.css'

const categories = { APTAS: 'Aptas para cierre', PENDIENTES: 'Pendientes', CERRADAS: 'Cerradas' }
const asDate = value => value ? formatDocumentTimestamp(value) : 'Sin fecha registrada'
const assignmentStatus = { ASIGNADO: 'Pendiente de atención', DESPACHADO: 'Pendiente de atención', ATENDIDO: 'Atendido', ANULADO: 'Anulado' }

function responsibleNames(closure) {
  const names = new Map((closure.assignments || []).map(person => [person.userId, labelFor(person)]))
  return closure.responsibleUserIds.map(id => names.get(id) || id).join(', ') || 'Sin responsables verificables'
}

function Compliance({ closure }) {
  const summary = closure.evaluation.summary
  const compliance = closure.evaluation.preliminaryCompliance || closure.compliance
  const labels = { MET: 'Cumplimiento verificado', BLOCKED: 'Obligaciones o requisitos pendientes', INDETERMINATE: 'Evidencia insuficiente' }
  return <>
    <strong>{closure.closed ? 'Cierre real verificado' : labels[compliance] || 'Por verificar'}</strong>
    {summary && <>
      {Number.isInteger(summary.attended) && Number.isInteger(summary.exigible) && summary.exigible > 0 &&
        <progress aria-label="Obligaciones atendidas" value={summary.attended} max={summary.exigible} />}
      <small>{[Number.isInteger(summary.attended) && `${summary.attended} atendidas`,
        Number.isInteger(summary.pending) && `${summary.pending} pendientes`,
        summary.validCancelled > 0 && `${summary.validCancelled} anuladas con evidencia`].filter(Boolean).join(' · ')}</small>
    </>}
  </>
}

function stateLabel(closure) {
  if (closure.category === 'CERRADAS') return 'Intervención cerrada'
  if (closure.evaluationFailed || closure.uncertain) return 'Por verificar'
  if (closure.closureOperationState === 'PREPARED') return 'Conciliación pendiente'
  if (closure.closureOperationState === 'ABORTED') return 'Operación descartada'
  return closure.category === 'APTAS' ? 'Apta para cierre' : 'Pendiente'
}

async function loadClosures() {
  try { return await getClosureInbox() }
  catch (error) {
    console.warn('[Bandeja de cierres]', error.message)
    throw error
  }
}

export function ClosureInbox({ actorId, allowed, csrfToken, scopeKey }) {
  const inbox = useAssignmentInbox({ active: allowed, allowed, loadInbox: loadClosures, scopeKey })
  return <ClosureInboxView key={scopeKey} actorId={actorId} inbox={inbox} allowed={allowed} csrfToken={csrfToken} />
}

export function ClosureInboxView({ actorId, inbox, allowed, csrfToken, initialCategory = 'APTAS' }) {
  const [selectedId, setSelectedId] = useState('')
  const [category, setCategory] = useState(initialCategory)
  const [search, setSearch] = useState('')
  const [requestedPage, setPage] = useState(1)
  const tabsId = useId()
  const documents = inbox.documents || []
  const selected = documents.find(document => document.id === selectedId)
  const busy = inbox.loading || inbox.refreshing
  const complete = inbox.complete === true && !inbox.error && !busy
  const { rows, page, pages, total } = closurePage(documents, category, search, requestedPage)

  function changeCategory(id) {
    setCategory(id)
    setPage(1)
  }
  function moveTab(event) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const ids = Object.keys(categories)
    const offset = event.key === 'ArrowLeft' ? -1 : 1
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? ids.length - 1 : (ids.indexOf(category) + offset + ids.length) % ids.length
    changeCategory(ids[index])
    event.currentTarget.querySelectorAll('[role=tab]')[index].focus()
  }

  if (!allowed) return <p role="alert">La bandeja requiere Dirección competente con autorización documental.</p>
  return <section className="received-inbox closure-inbox" aria-label="Aprobar cierres">
    <h1>Aprobar cierres</h1>
    <p>Revisa y decide sobre las intervenciones de tu dependencia.</p>
    <div className="director-summary closure-inbox__cards" aria-label="Resumen de intervenciones">
      {Object.entries(categories).map(([id, label]) => <div className="director-summary__item" key={id}>
        <h2>{label}</h2><p>{complete && Number.isSafeInteger(inbox.counts?.[id]) ? inbox.counts[id] : <span aria-label="Cantidad sin verificar">—</span>}</p>
      </div>)}
    </div>
    <div className="closure-inbox__toolbar">
      <label className="form-field"><span>Buscar</span><input type="search" placeholder="Documento, asunto o responsable"
        value={search} onChange={event => { setSearch(event.target.value); setPage(1) }} /></label>
      <button type="button" className="button-secondary" disabled={busy} onClick={inbox.refresh}>{inbox.refreshing ? 'Actualizando…' : 'Actualizar'}</button>
    </div>
    {inbox.loading && <p className="empty-state" role="status">Consultando Alfresco y verificando las obligaciones…</p>}
    {inbox.error && <p className="form-message form-message--error" role="alert">No se pudo verificar la bandeja de cierres. Actualiza la consulta para reintentar.</p>}
    {!busy && !inbox.error && inbox.complete === false &&
      <p className="form-message" role="status">Información parcial. Los contadores requieren una consulta completa.</p>}
    <div className="tracking-tabs" role="tablist" aria-label="Estado de la intervención" onKeyDown={moveTab}>
      {Object.entries(categories).map(([id, label]) => <button type="button" className="button-secondary" role="tab" id={tabsId + id}
        aria-controls={tabsId + '-panel'} aria-selected={category === id} tabIndex={category === id ? 0 : -1} key={id} onClick={() => changeCategory(id)}>{label}</button>)}
    </div>
    <div role="tabpanel" id={tabsId + '-panel'} aria-labelledby={tabsId + category} aria-busy={Boolean(busy)}>
      {!inbox.loading && !inbox.error && !total && <p className="empty-state" role="status">
        {search.trim() ? 'No se encontraron coincidencias entre los registros consultados.' : inbox.complete === false
          ? 'No hay intervenciones verificadas en esta categoría.' : 'No hay intervenciones en esta categoría.'}
      </p>}
      {rows.length > 0 && <div className="table-scroll"><table className="document-table closure-inbox__table"><thead><tr>
        <th scope="col">Documento y asunto</th><th scope="col">{category === 'CERRADAS' ? 'Responsables anteriores' : 'Responsables'}</th>
        <th scope="col">Cumplimiento</th><th scope="col">Estado</th><th scope="col">Registro</th><th scope="col">Acción</th>
      </tr></thead><tbody>{rows.map(document => {
        const closure = document.closure
        const name = documentName(document)
        return <tr key={closure.key}>
          <td><strong>{name}</strong>{document.subject && document.subject !== name && <small>{document.subject}</small>}</td>
          <td>{responsibleNames(closure)}</td>
          <td><Compliance closure={closure} />{category === 'PENDIENTES' && closure.evaluation.blockingReasons[0] &&
            <small>{closureReasonMessage(closure.evaluation.blockingReasons[0])}</small>}</td>
          <td><span className="closure-inbox__state" data-category={closure.category}>{stateLabel(closure)}</span>
            {category === 'APTAS' && !closure.writesEnabled && <small>Escritura no habilitada</small>}
            {category === 'CERRADAS' && <small>{closure.closedBy} · {asDate(closure.closedAt)}</small>}</td>
          <td>{asDate(document.createdAt)}</td>
          <td><button className="button-secondary" type="button" onClick={() => setSelectedId(document.id)}>
            {category === 'APTAS' ? 'Revisar' : 'Ver detalle'}
          </button></td>
        </tr>
      })}</tbody></table></div>}
      {pages > 1 && <nav className="closure-inbox__pagination" aria-label="Paginación de cierres">
        <span>Página {page} de {pages} · {total} intervenciones</span>
        <button type="button" className="button-secondary" disabled={page === 1} onClick={() => setPage(page - 1)}>Anterior</button>
        <button type="button" className="button-secondary" disabled={page === pages} onClick={() => setPage(page + 1)}>Siguiente</button>
      </nav>}
    </div>
    {selected && <ClosureReview key={selected.closure.key} selected={selected} actorId={actorId} csrfToken={csrfToken}
      readOnly={busy || Boolean(inbox.error)} onClose={() => setSelectedId('')} />}
  </section>
}

function ClosureReview({ selected, actorId, csrfToken, readOnly, onClose }) {
  const dialog = useRef(null)
  const titleId = useId()
  const [evaluation, setEvaluation] = useState(null)
  const [showPdf, setShowPdf] = useState(false)
  const closure = evaluation || selected.closure
  const closed = closure.closed === true && !closure.uncertain && Boolean(closure.closureReceipt)
  const dependency = selected.closure.dependency.toUpperCase()
  const assignments = closure.assignments || selected.closure.assignments || []
  const events = (closure.documentTimeline || selected.closure.documentTimeline || []).slice()
  if (selected.emissionDate) events.unshift({ id: 'emission:' + selected.id, action: 'DOCUMENT_EMITTED',
    actorUserId: selected.documentIdentity?.officialIssuer?.userId,
    dependency: selected.documentIdentity?.originalDependency, at: selected.emissionDate })
  const hasRequest = events.some(event => event.action === 'CLOSURE_REQUESTED')

  useEffect(() => { if (!dialog.current.open) dialog.current.showModal() }, [])
  return <dialog ref={dialog} className="closure-review" aria-labelledby={titleId} onClose={onClose}>
    <header className="tracking-modal__header">
      <div><h2 id={titleId}>{documentName(selected)}</h2><p>{selected.subject}</p></div>
      <button className="button-secondary" type="button" onClick={() => dialog.current.close()}>Cerrar</button>
    </header>
    <div className="tracking-modal__body closure-review__body">
      <dl className="tracking-document-facts">
        <div><dt>Dependencia de la intervención</dt><dd>{dependency}</dd></div>
        <div><dt>{closed ? 'Responsables anteriores' : 'Responsables'}</dt><dd>{responsibleNames(selected.closure)}</dd></div>
        {closed && <>
          <div><dt>Aprobó el cierre</dt><dd>{closure.closedBy}</dd></div>
          <div><dt>Fecha y hora del cierre</dt><dd>{asDate(closure.closedAt)}</dd></div>
        </>}
      </dl>
      <p>{closed ? 'Cierre acreditado para esta intervención. Otras dependencias pueden mantener intervenciones abiertas.'
        : hasRequest ? 'La solicitud registrada figura en el recorrido.' : 'El cierre ordinario se decide directamente en Dirección.'}</p>
      <section aria-label="Obligaciones"><h3>Cumplimiento y obligaciones</h3>
        <Compliance closure={closure} />
        {closure.evaluation.knowledgeSummary?.required != null && <p>
          Confirmaciones de conocimiento: {closure.evaluation.knowledgeSummary.confirmed} de {closure.evaluation.knowledgeSummary.required}.
        </p>}
        {closure.evaluation.blockingReasons.length > 0 && <ul>{closure.evaluation.blockingReasons.map(code => <li key={code}>{closureReasonMessage(code)}</li>)}</ul>}
      </section>
      <section aria-label="Encargos"><h3>Atención, encargos y colaboradores</h3>
        {!assignments.length ? <p>Sin encargos verificables para esta intervención.</p> : <ul className="closure-review__assignments">
          {assignments.map(assignment => <li key={assignment.id}>
            <strong>{labelFor(assignment)}</strong> · {assignmentStatus[assignment.status] || 'Estado por verificar'}
            {assignment.originAssignmentId && <small>Encargo derivado</small>}
            <small>Asignación: {asDate(assignment.assignedAt)}</small>
            {assignment.attendedAt && <small>Atención: {asDate(assignment.attendedAt)}{assignment.attendedByUserId ? ` · ${assignment.attendedByUserId}` : ''}</small>}
            {assignment.instruction && <small>Instrucción: {assignment.instruction}</small>}
          </li>)}
        </ul>}
      </section>
      <details onToggle={event => { if (event.currentTarget.open) setShowPdf(true) }}>
        <summary>Ver PDF original</summary>
        {showPdf && <PdfPreview nodeId={selected.id} fileName={selected.attachmentName} declaredMimeType={selected.mimeType} />}
      </details>
      <RelatedResponses documentId={selected.id} csrfToken={csrfToken} />
      <section aria-label="Historial documental"><h3>Recorrido documental</h3>
        {events.length ? <ol className="tracking-timeline">{events.map(event => <li key={event.id}>
          <strong>{closureEventLabel(event.action)}</strong>
          <p>{event.actorDisplayName || event.actorUserId || 'Usuario sin registrar'}{event.dependency ? ` · ${event.dependency.toUpperCase()}` : ''}</p>
          <time dateTime={event.at}>{asDate(event.at)}</time>
          {event.recipients?.length > 0 && <p>Destinatarios: {event.recipients.map(labelFor).join(', ')}</p>}
          {event.observation && <p>{event.observation}</p>}
        </li>)}</ol> : <p>No hay eventos verificables en el registro consultado.</p>}
      </section>
      <ClosurePanel actorId={actorId} documentId={selected.id} csrfToken={csrfToken} onEvaluated={setEvaluation}
        autoEvaluate review readOnly={readOnly || closed} approvalAllowed={!closed && selected.closure.category === 'APTAS'} />
      {!closed && <p>El flujo institucional no admite registrar una observación de cierre. Los encargos pendientes continúan por su flujo de atención.</p>}
    </div>
  </dialog>
}
