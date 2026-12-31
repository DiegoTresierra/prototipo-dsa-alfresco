import { useId, useRef, useState } from 'react'
import { attendAssignment, getLinkedResponses, reconcileAssignmentAttention } from '../api/alfresco'
import { operationKey } from '../utils/operationKey'
import { PdfPreview } from './PdfPreview'
import { ResponseComposer } from './ResponseComposer'
import { ResponseProposals } from './ResponseProposals'
import { AssignmentResponseForm } from './AssignmentResponseForm'

/* eslint-disable react/prop-types */
export function AttentionActions({ documentId, assignment, csrfToken, canAttend, canReviewOwnAttention = canAttend, canIssue, canLink = false, onChanged, onEmit, compact = false, proposalAllowed = true }) {
  const noticeId = useId()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [linked, setLinked] = useState(null)
  const [preview, setPreview] = useState(null)
  const attemptKey = `uac.pending-attention.${documentId}.${assignment.id}`
  const [attempt, setAttempt] = useState(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(attemptKey))
      if (saved?.documentId === documentId && saved.assignmentId === assignment.id && /^[a-f0-9-]{36}$/.test(saved.requestKey)) return saved
    } catch { /* session storage is optional */ }
    return null
  })
  const [receipt, setReceipt] = useState(null)
  const writing = useRef(false)
  const completed = Boolean(receipt)
  function updateAttempt(value) {
    setAttempt(value)
    try {
      if (value) sessionStorage.setItem(attemptKey, JSON.stringify(value))
      else sessionStorage.removeItem(attemptKey)
    } catch { /* the active view still retains the exact request */ }
  }
  const active = !completed && ['ASIGNADO', 'DESPACHADO'].includes(assignment.status)
  const run = async (operation) => {
    if (busy) return
    setBusy(true); setMessage('')
    try { await operation() } catch (error) { setMessage(error.message) } finally { setBusy(false) }
  }
  const confirm = (result) => {
    if (result.persistence !== 'alfresco' || result.assignment?.id !== assignment.id || result.assignment.status !== 'ATENDIDO' ||
        !result.assignment.attendedAt || result.dispatch?.documentId !== documentId) throw new Error('La respuesta no confirma la atención.')
    updateAttempt(null)
    setReceipt(result.assignment)
    setMessage('Asignación atendida. Las demás obligaciones conservan su estado.')
    onChanged?.(result)
  }
  const attend = (responseDocumentId = null) => run(async () => {
    if (!canAttend || !active || attempt || writing.current) return
    writing.current = true
    try {
      const input = { documentId, assignmentId: assignment.id, requestKey: operationKey(), responseDocumentId }
      updateAttempt(input)
      try { confirm(await attendAssignment(input, csrfToken)) }
      catch (error) {
        if (['ATTENTION_ALFRESCO_WRITES_DISABLED', 'ATTENTION_REQUIRED', 'ATTENTION_ASSIGNMENT_NOT_OWNED',
          'INVALID_ATTENTION_REQUEST', 'ASSIGNMENT_NOT_ACTIVE', 'ATTENTION_RESPONSE_NOT_LINKED'].includes(error.code)) updateAttempt(null)
        throw error
      }
    } finally { writing.current = false }
  })
  const reconcile = () => run(async () => {
    if (!attempt) return
    const result = await reconcileAssignmentAttention(attempt)
    if (result.outcome === 'CONFIRMED') confirm(result)
    else setMessage('Alfresco aún no confirma la operación. Conserva la solicitud para volver a verificarla.')
  })
  const shown = receipt || assignment
  const loadLinks = async () => { const result = await getLinkedResponses(documentId); setLinked(result); return result }
  const proposals = <ResponseProposals key={documentId} documentId={documentId} csrfToken={csrfToken} assignmentId={active ? assignment.id : null} />
  const history = <>
    {!compact && <strong>Mi asignación: {completed ? 'ATENDIDO' : assignment.status}</strong>}
    {shown.attendedAt && <p>Atendida por {shown.attendedByUserId} · {new Date(shown.attendedAt).toLocaleString('es-PE')}</p>}
    {attempt && <p role="status">La atención está pendiente de verificación. <button type="button" className="button-secondary" disabled={busy} onClick={reconcile}>Verificar atención en Alfresco</button></p>}
    {!compact && active && (canReviewOwnAttention || canAttend) && <>
      <button type="button" className="button-primary" disabled={busy || !canAttend || !!attempt} aria-describedby={!canAttend ? noticeId : undefined} onClick={() => attend()}>Marcar como atendido</button>
      {!canAttend && <p id={noticeId}>El registro de atención está deshabilitado en esta instancia. Puedes consultar el encargo.</p>}
    </>}
    {(canIssue || active && canLink) && <ResponseComposer triggerLabel={compact ? 'Gestionar respuesta oficial' : undefined} key={active ? assignment.id : documentId} documentId={documentId} assignmentId={active ? assignment.id : null} csrfToken={csrfToken} canLink={active && canLink} onEmit={canIssue ? onEmit : undefined} onLinked={(result) => { onChanged?.(result); run(loadLinks) }} />}
    {compact && proposals}
    <button type="button" className="button-secondary" disabled={busy} onClick={() => run(loadLinks)}>Consultar respuestas relacionadas</button>
    {linked && <div>
      <p>Obligaciones: {linked.summary.attended} atendidas · {linked.summary.pending} pendientes. {linked.summary.readyForClosureReview ? 'Listo para revisión de cierre; falta autoridad formal.' : 'Sin cierre global.'}</p>
      {!linked.responses.length && <p>No hay respuestas vinculadas.</p>}
      {linked.responses.map((response) => <div key={response.documentId}>
        <p>Respuesta {response.documentId} · Emitida por {response.emitterDependency?.toUpperCase()} · Usuario {response.emittedByUserId}</p>
        {response.available ? <button type="button" className="button-secondary" onClick={() => setPreview(response.node)}>Ver respuesta</button> : <p role="alert">Respuesta no disponible con los permisos actuales o vínculo no verificable.</p>}
        {!compact && active && canAttend && response.available && response.linkedByUserId === assignment.userId && <button type="button" className="button-secondary" disabled={busy || !!attempt} onClick={() => attend(response.documentId)}>Atender usando esta respuesta</button>}
      </div>)}
    </div>}
    {preview && <div><button type="button" className="button-secondary" onClick={() => setPreview(null)}>Cerrar respuesta</button><PdfPreview nodeId={preview.id} originalDocumentId={documentId} fileName={preview.name} declaredMimeType={preview.content?.mimeType} /></div>}
    {message && <p role="status">{message}</p>}
  </>
  return <section className={compact ? 'assignment-attention' : 'dispatch-summary'} aria-label="Atención individual">
    {compact ? <>
      {active && proposalAllowed && ['jefe-unidad', 'especialista'].includes(assignment.functionalRole)
        ? <AssignmentResponseForm key={`${documentId}:${assignment.id}:${assignment.userId}`} canLink={canLink} actorId={assignment.userId} documentId={documentId} assignment={assignment} csrfToken={csrfToken} />
        : <p>El envío de una nueva propuesta no está disponible para este encargo.</p>}
      <details className="assignment-attention__history"><summary>Historial de respuestas</summary>{history}</details>
    </> : <>{proposals}{history}</>}
  </section>
}
