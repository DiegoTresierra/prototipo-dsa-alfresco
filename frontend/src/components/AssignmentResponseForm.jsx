import { emitOfficialDocument, getNodeContent, linkAssignmentResponse, listDocumentTypes, listResponseCandidates } from '../api/alfresco'
import { getDocumentCycleYear } from '../utils/documentCycle'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { apiFetch } from '../api/client'
import { Icon } from './Icon'
import { operationKey } from '../utils/operationKey'
import { sizeLabel, validatePdf } from '../utils/pdfUpload'
import { pendingAssignmentResponse, releaseAssignmentResponse, reserveAssignmentResponse } from '../utils/dispatchAttempts'
import { responseControls, responseReceipt, responseStatus } from '../utils/assignmentResponseState'

const endpoint = '/api/documents/response-proposals'
const errors = {
  PROPOSAL_WRITES_DISABLED: 'Esta instancia no tiene habilitado el registro de propuestas en Alfresco.',
  PROPOSAL_INVALID_INPUT: 'Revisa el texto y el PDF antes de enviar.',
  PROPOSAL_IDEMPOTENCY_CONFLICT: 'El intento guardado tiene otro texto o archivo. Verifica el intento registrado para continuar.',
  SESSION_REQUIRED: 'La sesión expiró. Inicia sesión de nuevo y abre el encargo para recuperar el mismo envío.',
  DOCUMENT_READ_NOT_ALLOWED: 'Tu sesión no tiene acceso documental a este encargo.',
  PROPOSAL_AUTHOR_FORBIDDEN: 'Tu rol actual no puede remitir esta respuesta.',
  PROPOSAL_ASSIGNMENT_FORBIDDEN: 'No se pudo confirmar que este encargo siga activo y asignado a tu usuario.',
  PROPOSAL_ORIGINAL_FORBIDDEN: 'Alfresco no acredita permiso para actualizar el documento original.',
  PROPOSAL_FOLDER_FORBIDDEN: 'Alfresco no acredita permiso para crear la respuesta en la carpeta de propuestas.',
  PROPOSAL_DRAFT_FOLDER_REQUIRED: 'La dependencia no tiene una carpeta de propuestas configurada.',
  PROPOSAL_ACL_DENIED: 'Alfresco rechazó el acceso necesario para guardar o verificar la respuesta.',
  PROPOSAL_MODEL_REQUIRED: 'No se pudo acreditar el modelo documental requerido para guardar la propuesta.',
  DOCUMENT_WRITE_RECONCILIATION_REQUIRED: 'El documento tiene una escritura previa sin conciliar. Solicita la revisión de ese registro antes de continuar.',
  REVIEW_PERMISSION_INSUFFICIENT: 'La propuesta quedó guardada. Los permisos actuales impiden confirmar la remisión.',
  DOCUMENT_INTERVENTION_CLOSED: 'La intervención ya tiene un cierre acreditado.',
  DOCUMENT_INTERVENTION_CLOSURE_PENDING: 'Hay un cierre pendiente de conciliación para el documento.',
  REVIEW_REVIEWER_NOT_VERIFIED: 'El borrador se guardó, pero falta verificar al revisor institucional.',
  REVIEW_REVIEWER_AMBIGUOUS: 'El borrador se guardó, pero existen varios revisores posibles. La remisión sigue pendiente.',
  REVIEW_REVIEWER_UNAVAILABLE: 'El borrador se guardó, pero no se pudo consultar al revisor institucional.',
}
const checking = { outcome: 'CHECKING', writesEnabled: false }
const unavailable = { outcome: 'UNAVAILABLE', writesEnabled: false }

function withLocalTimeout(run) {
  let timeout
  const deadline = new Promise((_, reject) => {
    timeout = setTimeout(() => reject(new Error('LOCAL_RESPONSE_STORAGE_TIMEOUT')), 2000)
  })
  return Promise.race([deadline, Promise.resolve().then(run)]).finally(() => clearTimeout(timeout))
}

/* eslint-disable react/prop-types */
export function AssignmentResponseForm({ actorId, documentId, assignment, csrfToken, canLink }) {
  const id = useId()
  const chooser = useRef(null)
  const working = useRef(false)
  const edited = useRef(false)
  const statusCheck = useRef(0)
  const [text, setText] = useState('')
  const [documentMode, setDocumentMode] = useState(false)
  const [existingId, setExistingId] = useState('')
  const [candidates, setCandidates] = useState([])
  const [types, setTypes] = useState([])
  const [documentType, setDocumentType] = useState('')
  const [title, setTitle] = useState('')
  const [file, setFile] = useState(null)
  const [validating, setValidating] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [status, setStatus] = useState(checking)
  const [attempt, setAttempt] = useState(null)
  const [busy, setBusy] = useState(false)
  const [receipt, setReceipt] = useState(null)
  const [error, setError] = useState('')
  const toHead = assignment.senderRole ? assignment.senderRole === 'jefe-unidad' : assignment.functionalRole === 'especialista'
  const destination = toHead ? 'Jefatura' : 'Dirección'
  const reviewerRole = toHead ? 'jefe-unidad' : 'direccion'
  const assignmentId = assignment.id
  const invalidateStatus = useCallback(() => { statusCheck.current++ }, [])

  const verifyStatus = useCallback(async (saved, notify = false) => {
    const check = ++statusCheck.current
    setStatus(checking)
    try {
      const query = new URLSearchParams({ documentId, assignmentId })
      const r = await apiFetch(`${endpoint}/submission-status?${query}`, { credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(45000) })
      if (!r.ok) throw new Error('Read unavailable')
      const verified = responseStatus(await r.json(), reviewerRole)
      if (check !== statusCheck.current) return null
      if (verified.outcome === 'AVAILABLE' && !saved?.official || verified.receipt) {
        if (saved) await withLocalTimeout(() => releaseAssignmentResponse(actorId, saved)).catch(() => {})
        if (check !== statusCheck.current) return null
        setAttempt(null)
      }
      if (verified.receipt) {
        setReceipt(verified.receipt)
        setError('')
        if (notify) window.dispatchEvent(new Event('uac:alfresco-document-created'))
      }
      setStatus(saved?.official && verified.outcome === 'AVAILABLE' ? { ...verified, outcome: 'PENDING' } : verified)
      return verified
    } catch {
      if (check === statusCheck.current) setStatus(unavailable)
      return null
    }
  }, [actorId, documentId, assignmentId, reviewerRole])

  useEffect(() => {
    let active = true
    withLocalTimeout(() => pendingAssignmentResponse(actorId, documentId, assignmentId)).catch(() => null).then(saved => {
      if (!active) return
      if (saved) {
        setAttempt(saved)
        if (!edited.current) { setText(saved.description); setFile(saved.file) }
      }
      void verifyStatus(saved)
    })
    return () => { active = false; invalidateStatus() }
  }, [actorId, documentId, assignmentId, verifyStatus, invalidateStatus])

  const { editable: canEdit, canSend: allowed, canResume } = responseControls({ status, busy, validating, receipt, attempt, csrfToken, text, file })

  const editable = canEdit && !attempt
  const canSend = allowed && (!file || Boolean(existingId || (title.trim() && documentType)))
  async function showDocuments() {
    setDocumentMode(true)
    setError('')
    listDocumentTypes().then(setTypes).catch(e => setError(e.message))
    listResponseCandidates().then(result => setCandidates(result.documents.filter(n => n.id !== documentId))).catch(e => setError(e.message))
  }

  async function pickExisting(id) {
    setConfirming(false)
    setFile(null)
    setExistingId(id)
    if (!id) return
    setValidating(true)
    try {
      const blob = await getNodeContent(id)
      const selected = new File([blob], candidates.find(n => n.id === id).name, { type: 'application/pdf' })
      const invalid = await validatePdf(selected)
      if (invalid) throw new Error(invalid)
      setFile(selected)
      setError('')
    } catch (e) { setExistingId(''); setError(e.message) }
    finally { setValidating(false) }
  }

  async function selectFile(event) {
    const selected = event.target.files?.[0]
    event.target.value = ''
    if (!selected || !editable || working.current) return
    edited.current = true
    setConfirming(false)
    setValidating(true)
    try {
      const invalid = await validatePdf(selected)
      setError(invalid)
      if (!invalid) { setFile(selected); setExistingId(''); setTitle(selected.name.replace(/\.pdf$/i, '')) }
    } catch { setError('No se pudo validar el archivo.') }
    finally { setValidating(false) }
  }

  async function send(resume = false) {
    if (working.current || (resume ? !canResume : !canSend || !confirming)) return
    working.current = true
    setBusy(true)
    setError('')
    let current = attempt
    const useRepository = resume && status.outcome === 'RECOVERABLE'
    try {
      if (!resume) {
        current = { documentId, assignmentId, description: text.trim(), file, requestKey: operationKey(),
          ...(file ? { official: { existingId, title: title.trim(), documentType, documentPeriod: getDocumentCycleYear(), priority: 'Normal', requestKey: operationKey() } } : {}) }
        try { await withLocalTimeout(() => reserveAssignmentResponse(actorId, current)) }
        catch {
          const saved = await withLocalTimeout(() => pendingAssignmentResponse(actorId, documentId, assignmentId)).catch(() => current)
          if (saved === current && current.official) {
            setError('No se pudo reservar el intento de emisión. Revisa el almacenamiento del navegador.')
            return
          }
          // If storage is unavailable, keep the request in memory. Alfresco still enforces the same assignment key.
          if (saved !== current) {
            setAttempt(saved || null)
            await verifyStatus(saved, true)
            return
          }
        }
        setAttempt(current)
      }
      if (!useRepository && current.official) {
        const official = current.official
        let id = official.existingId
        try {
          if (!id) {
            const emission = await emitOfficialDocument(current.file, official, csrfToken)
            id = emission.emittedEntry.id
          }
          await linkAssignmentResponse({ documentId, assignmentId, responseDocumentId: id, requestKey: current.requestKey }, csrfToken)
        } catch (e) {
          setStatus(previous => ({ ...previous, outcome: 'PENDING' }))
          setError((id ? 'Documento registrado ' + id + '. Falta confirmar el vínculo. ' : '') + e.message)
          return
        }
      }
      const headers = { 'X-CSRF-Token': csrfToken }
      let body
      if (useRepository) {
        headers['Content-Type'] = 'application/json'
        body = JSON.stringify({ documentId, assignmentId })
      } else {
        body = new FormData()
        for (const field of ['documentId', 'assignmentId', 'description']) body.set(field, current[field])
        if (current.file) body.set('file', new Blob([current.file], { type: 'application/pdf' }), current.file.name)
      }
      const response = await apiFetch(endpoint + (useRepository ? '/resume-submission' : '/submit'), {
        method: 'POST', credentials: 'include', headers, body, signal: AbortSignal.timeout(120000),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) {
        console.warn('[Respuesta documental]', { status: response.status, code: result.error, phase: result.phase, reference: result.reference })
        const verified = await verifyStatus(current, true)
        if (verified?.receipt) return
        const message = errors[result.error] || (response.status === 401 ? errors.SESSION_REQUIRED :
          response.status === 403 ? 'La sesión no tiene autorización para completar el envío.' :
          response.status === 413 ? 'El archivo supera el tamaño admitido.' :
          response.status === 404 ? 'La ruta de envío no está disponible en esta versión del backend.' :
          result.phase === 'review' ? 'La propuesta se guardó. Falta confirmar su remisión con el mismo intento.' :
          verified?.outcome === 'AVAILABLE' ? 'La respuesta no se registró. Puedes editarla y enviarla de nuevo.' :
          'El resultado sigue pendiente de verificación. Vuelve a comprobar el estado antes de reenviar.')
        setError(result.reference ? `${message} Referencia: ${result.reference}.` : message)
        return
      }
      if (!responseReceipt(result, reviewerRole)) throw new Error('Respuesta no verificable')
      setReceipt(result)
      window.dispatchEvent(new Event('uac:alfresco-document-created'))
      try { if (current) await withLocalTimeout(() => releaseAssignmentResponse(actorId, current)); setAttempt(null) }
      catch { setError('El envío está confirmado. El registro local se conserva para una verificación posterior.') }
    } catch {
      const verified = await verifyStatus(current, true)
      if (!verified?.receipt) setError(verified?.outcome === 'AVAILABLE'
        ? 'La respuesta no se registró. Puedes editarla y enviarla de nuevo.'
        : 'No se pudo confirmar el envío. Vuelve a comprobar el estado para recuperar el intento.')
    } finally {
      setBusy(false)
      setConfirming(false)
      working.current = false
    }
  }

  const attachment = file
  return <form className="assignment-response" onSubmit={event => {
    event.preventDefault()
    if (canSend) setConfirming(true)
  }}>
    <h3>Respuesta del documento</h3>
    {!receipt && <label className="form-field">
      <span>Respuesta</span>
      <textarea required={!file} rows={5} maxLength={4000} value={text} readOnly={!editable}
        aria-describedby={id + '-help'} onChange={event => { edited.current = true; setConfirming(false); setText(event.target.value) }} />
      <small id={id + '-help'}>Escriba la respuesta o describa la atención realizada al documento.</small>
    </label>}
    <input ref={chooser} type="file" accept=".pdf,application/pdf" hidden onChange={selectFile} />
    {!receipt && <div className="assignment-response__attachment">
      <button className="button-secondary" type="button" disabled={!canLink || !editable || validating} onClick={() => documentMode && attachment ? chooser.current.click() : documentMode ? setDocumentMode(false) : showDocuments()}>
        <Icon name="file" size={17} />{attachment ? 'Reemplazar PDF' : documentMode ? 'Volver a texto' : 'Responder con documento'}
      </button>
      {documentMode && editable && <>
        <label className="form-field">Documento propio sin destinatario
          <select value={existingId} disabled={validating} onChange={e => pickExisting(e.target.value)}>
            <option value="">Elegir documento emitido</option>
            {candidates.map(n => <option key={n.id} value={n.id}>{n.properties?.['cm:title'] || n.name}</option>)}
          </select>
        </label>
        {!file && <button type="button" className="button-secondary" onClick={() => chooser.current.click()}>Subir PDF nuevo</button>}
        {file && !existingId && <>
          <label className="form-field">Asunto<input required maxLength={200} value={title} onChange={e => { setTitle(e.target.value); setConfirming(false) }} /></label>
          <label className="form-field">Tipo documental<select required value={documentType} onChange={e => { setDocumentType(e.target.value); setConfirming(false) }}>
            <option value="">Elegir tipo</option>
            {types.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select></label>
          <small>Al confirmar se emitirá el PDF con numeración oficial, prioridad normal y sin destinatario. El encargo quedará como antecedente.</small>
        </>}
      </>}
      {attachment ? <><span>{attachment.name} · {sizeLabel(attachment.size)}</span>
        {editable && <button className="button-secondary" type="button" onClick={() => { edited.current = true; setConfirming(false); setFile(null); setExistingId('') }}>Eliminar PDF</button>}</>
        : <small>PDF opcional · hasta 20 MB</small>}
    </div>}
    {!receipt && status.outcome === 'CHECKING' && <p role="status">Comprobando el estado de la respuesta…</p>}
    {!receipt && status.outcome === 'INACTIVE' && <p role="status">El encargo dejó de estar activo.</p>}
    {!receipt && status.outcome === 'IN_PROPOSALS' && <p role="status">La respuesta tiene cambios en el flujo de revisión. Continúa desde el historial de propuestas.</p>}
    {!receipt && status.outcome === 'RECOVERABLE' && <p role="status">Alfresco tiene el borrador. Puedes continuar su remisión con la versión guardada.</p>}
    {!receipt && status.outcome === 'PENDING' && <p role="status">Hay un intento pendiente. {attempt
      ? 'El reintento usa el texto y el PDF del envío original.' : 'Se necesita el intento original para recuperar una carga que Alfresco aún no confirma.'}</p>}
    {!receipt && status.outcome === 'UNAVAILABLE' && <p role="status">No se pudo comprobar el estado de la respuesta.</p>}
    {!receipt && ['AVAILABLE', 'PENDING', 'RECOVERABLE'].includes(status.outcome) && !status.writesEnabled &&
      <p role="status">{errors[status.blockReason] || 'El envío de propuestas no está habilitado para esta sesión.'}</p>}
    {!receipt && status.outcome !== 'CHECKING' && (['UNAVAILABLE', 'PENDING', 'RECOVERABLE'].includes(status.outcome) ||
      status.outcome === 'AVAILABLE' && !status.writesEnabled) && <button type="button" className="button-secondary" disabled={busy}
        onClick={() => { setError(''); void verifyStatus(attempt, true) }}>Volver a comprobar</button>}
    {error && <p className="form-message form-message--error" role="alert">{error}</p>}
    {receipt ? <p className="form-message" role="status">Remisión a {destination} acreditada en Alfresco · {receipt.recipient.userId}.</p>
      : <>
        <p className="assignment-response__hint">La respuesta se presenta a revisión en {destination}. El envío conserva el estado del encargo.</p>
        {confirming && !attempt && <div className="assignment-response__confirmation" role="group" aria-label="Confirmar envío">
          <p>¿Confirmas el envío a {destination}{attachment ? ' con el PDF seleccionado' : ' con el texto ingresado'}?</p>
          <button type="button" className="button-primary" disabled={!canSend} onClick={() => send()}>Confirmar envío</button>
          <button type="button" className="button-secondary" disabled={busy} onClick={() => setConfirming(false)}>Volver</button>
        </div>}
        {!confirming && ['AVAILABLE', 'CHECKING', 'UNAVAILABLE'].includes(status.outcome) && <button type="submit" className="button-primary" disabled={!canSend}>
          Enviar a {destination} para revisión
        </button>}
        {['RECOVERABLE', 'PENDING'].includes(status.outcome) && <button type="button" className="button-primary" disabled={!canResume} onClick={() => send(true)}>
          {status.outcome === 'RECOVERABLE' ? 'Continuar con el borrador guardado' : 'Reintentar el envío guardado'}
        </button>}
        {busy && <p role="status">Registrando y verificando la respuesta…</p>}
      </>}
  </form>
}
