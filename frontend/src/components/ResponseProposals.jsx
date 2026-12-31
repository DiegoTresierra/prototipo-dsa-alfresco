import { useEffect, useRef, useState } from 'react'
import { listOfficialRecipientDirectory } from '../api/alfresco'
import { apiFetch } from '../api/client'
import { operationKey } from '../utils/operationKey'
import { getDocumentCycleYear } from '../utils/documentCycle'

const endpoint = '/api/documents/response-proposals'
const actions = {
  CREATE: 'Crear borrador', REVISE: 'Guardar nueva versión', SUBMIT: 'Presentar a revisión',
  OBSERVE: 'Observar', ELEVATE: 'Elevar a Dirección', RETURN: 'Devolver para corrección', APPROVE: 'Aprobar versión',
  FORMALIZE: 'Formalizar y emitir',
}
const upload = action => ['CREATE', 'REVISE'].includes(action)
const needsReason = action => ['OBSERVE', 'RETURN'].includes(action)
const noWriteErrors = new Set(['PROPOSAL_INVALID_INPUT', 'REVIEW_INVALID_INPUT', 'REVIEW_OBSERVATION_REQUIRED', 'REVIEW_EMISSION_INVALID_INPUT'])

/* eslint-disable react/prop-types */
export function ResponseProposals({ documentId, assignmentId, csrfToken }) {
  const [result, setResult] = useState(null)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState('')
  const [editor, setEditor] = useState(null)
  const [attempt, setAttempt] = useState(null)
  const mutationInFlight = useRef(false)
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview) }, [preview])
  const run = async (operation) => {
    setBusy(true); setMessage(''); setPreview(''); setResult(null)
    try { await operation() } catch { setMessage('No se pudo verificar la consulta de propuestas. Intenta actualizar; no se ha confirmado una lista vacía.') } finally { setBusy(false) }
  }
  const query = (extra = {}) => new URLSearchParams({ documentId, ...extra })
  const read = async () => {
    const r = await apiFetch(`${endpoint}?${query()}`, { credentials: 'include' })
    if (!r.ok) throw new Error('read')
    const data = await r.json()
    if (data.persistence !== 'alfresco' || !Array.isArray(data.proposals)) throw new Error('contract')
    setResult(data)
  }
  const load = () => run(read)
  const [destinations, setDestinations] = useState([])
  const begin = async (action, proposal) => {
    if (action === 'FORMALIZE') {
      try {
        const { dependencies } = await listOfficialRecipientDirectory()
        setDestinations(dependencies.filter(item => item.officeReceiptAvailable).map(item => item.id))
      } catch (error) { setMessage(error.message); return }
    }
    setEditor({ action, proposal }); setPreview(''); setMessage('')
  }
  const send = async (current, reconcile = false) => {
    if (mutationInFlight.current || !csrfToken) return
    mutationInFlight.current = true
    setBusy(true); setAttempt(current); setMessage('')
    let saved = false
    try {
      const r = await apiFetch(endpoint + current.path + (reconcile ? '/reconcile' : ''), {
        method: 'POST', credentials: 'include', redirect: 'error',
        headers: { 'X-CSRF-Token': csrfToken, ...(current.path ? { 'Content-Type': 'application/json' } : {}) },
        body: current.body,
      })
      const data = await r.json()
      if (!r.ok || data.persistence !== 'alfresco' || !data.process?.processId) {
        if (!reconcile && r.status === 422 && noWriteErrors.has(data.error)) {
          setAttempt(null)
          setMessage('Revisa los datos de la propuesta antes de enviar.')
        } else if (!reconcile && r.status === 503 && data.error === 'PROPOSAL_WRITES_DISABLED') {
          setAttempt(null)
          setMessage('La escritura de propuestas está deshabilitada en esta instancia.')
        } else if (!reconcile && r.status === 503 && data.error === 'OFFICIAL_EMISSION_WRITES_DISABLED') {
          setAttempt(null)
          setMessage('La emisión oficial no está habilitada para esta instancia o serie.')
        } else if (!reconcile && r.status === 403 && data.error === 'DOCUMENT_READ_NOT_ALLOWED') {
          setAttempt(null)
          setMessage('Tu sesión no tiene acceso autorizado al documento.')
        } else {
          setMessage('Resultado sin confirmar. Conserva este intento y verifica la operación antes de volver a actuar.')
        }
        return
      }
      saved = true
      setAttempt(null); setEditor(null); setPreview('')
      setMessage('Operación confirmada en Alfresco.')
      await read()
    } catch {
      setMessage(saved ? 'Operación confirmada. Actualiza para consultar el nuevo estado.' :
        'Resultado sin confirmar. Verifica la operación conservando la solicitud original.')
    } finally {
      mutationInFlight.current = false
      setBusy(false)
    }
  }
  const submit = (event) => {
    event.preventDefault()
    if (!editor || attempt || mutationInFlight.current) return
    const form = new FormData(event.currentTarget)
    const { action, proposal } = editor
    let requestKey
    try { requestKey = operationKey() } catch { setMessage('No se pudo generar un identificador seguro.'); return }
    const payload = { documentId, action, requestKey, expectedRevision: proposal?.revision ?? 0 }
    if (proposal) payload.processId = proposal.processId
    if (action === 'FORMALIZE') {
      void send({ path: '/emission', body: JSON.stringify({
        documentId, processId: proposal.processId, requestKey, expectedRevision: proposal.revision,
        expectedVersionId: proposal.versionId, documentPeriod: form.get('documentPeriod'),
        priority: form.get('priority'), recipientDependency: form.get('recipientDependency'),
        receiptCategory: form.get('receiptCategory'),
      }) })
      return
    }
    if (upload(action)) {
      if (action === 'CREATE') payload.assignmentId = assignmentId
      for (const [key, value] of Object.entries(payload)) form.set(key, String(value))
      if (proposal) { form.set('title', proposal.title); form.set('description', proposal.description || '') }
      void send({ path: '', body: form })
    } else {
      void send({ path: '/decisions', body: JSON.stringify({ ...payload, expectedVersionId: proposal.versionId, reason: form.get('reason') || '' }) })
    }
  }
  const open = (p, versionId) => {
    setBusy(true); setMessage(''); setPreview('')
    apiFetch(`/api/documents/proposal-version-content?${query({ processId: p.processId, versionId })}`, { credentials: 'include' })
      .then(async (r) => { if (!r.ok) throw new Error('read'); setPreview(URL.createObjectURL(await r.blob())) })
      .catch(() => setMessage('La versión no está disponible o no supera la verificación de integridad.'))
      .finally(() => setBusy(false))
  }
  const labels = { INACCESSIBLE: 'Propuesta sin acceso autorizado.', INVALID_VERSION: 'Versión de propuesta inválida.', INCONSISTENT: 'Propuesta inconsistente: requiere conciliación.', UNAVAILABLE: 'No se pudo verificar la propuesta.' }
  return <section aria-label="Propuestas de respuesta">
    <p>Propuestas y revisiones de respuesta</p>
    {result && !result.writesEnabled && <p>Escrituras y decisiones deshabilitadas.</p>}
    {result?.reconciliationPending && <p role="status">Hay una operación de propuesta pendiente de conciliación.</p>}
    {result?.writesEnabled && !result.reconciliationPending && assignmentId && csrfToken &&
      <button type="button" className="button-secondary" disabled={busy || !!attempt} onClick={() => begin('CREATE')}>{actions.CREATE}</button>}
    {attempt && <button type="button" className="button-secondary" disabled={busy} onClick={() => send(attempt, true)}>Verificar operación pendiente</button>}
    {editor && <form onSubmit={submit} aria-label={actions[editor.action]}>
      <strong>{actions[editor.action]}</strong>
      <fieldset disabled={busy || !!attempt}>
        {editor.action === 'CREATE' && <>
          <label>Título <input name="title" required maxLength={250} /></label>
          <label>Descripción <textarea name="description" maxLength={4000} /></label>
        </>}
        {upload(editor.action) && <label>Archivo PDF <input name="file" type="file" accept="application/pdf,.pdf" required /></label>}
        {!upload(editor.action) && <p>Versión {editor.proposal.versionId}</p>}
        {editor.action === 'FORMALIZE' && <>
          <label>
            Año documental
            <input
              type="text"
              name="documentPeriod"
              defaultValue={getDocumentCycleYear()}
              readOnly
              required
            />
          </label>
          <label>Prioridad <select name="priority" required defaultValue="Normal">
            <option value="Normal">Normal</option><option value="Alta">Alta</option><option value="Urgente">Urgente</option>
          </select></label>
          <label>Dependencia destinataria <select name="recipientDependency" required defaultValue="">
            <option value="" disabled>Selecciona una dependencia</option>
            {destinations.filter(dependency => dependency !== editor.proposal.dependency?.toUpperCase())
              .map(dependency => <option key={dependency} value={dependency}>{dependency}</option>)}
          </select></label>
          <label>Tipo de recepción <select name="receiptCategory" required defaultValue="por-atender">
            <option value="por-atender">Por atender</option><option value="por-conocimiento">Por conocimiento</option>
          </select></label>
        </>}
        {needsReason(editor.action) && <label>Motivo <textarea name="reason" required maxLength={4000} /></label>}
        <button type="submit" className="button-primary">Confirmar {actions[editor.action].toLowerCase()}</button>
        <button type="button" className="button-secondary" onClick={() => setEditor(null)}>Cancelar</button>
      </fieldset>
    </form>}
    <button type="button" className="button-secondary" disabled={busy} onClick={load}>Consultar propuestas</button>
    {message && <p role="alert">{message}</p>}
    {result && !result.proposals.length && <p>No hay propuestas registradas.</p>}
    {result?.proposals.map((p, i) => p.status === 'AVAILABLE' ? <div key={p.processId}>
      <p>{p.title} · {p.state} · Revisión {p.revision}</p>
      {p.description && <p className="proposal-description">{p.description}</p>}
      {p.versions.map((v) => <button type="button" className="button-secondary" disabled={busy} key={v} onClick={() => open(p, v)}>Ver versión {v}</button>)}
      {p.observation && <p>Observación vigente · {p.observation}</p>}
      {p.approval?.versionId && <p>Versión aprobada · {p.approval.versionId}</p>}
      {p.pendingEmission && result.officialEmissionEnabled &&
        <button type="button" className="button-secondary" disabled={busy || !!attempt} onClick={() => send({
          path: '/emission', body: JSON.stringify({ documentId, ...p.pendingEmission }),
        }, true)}>Conciliar formalización pendiente</button>}
      {p.state === 'APROBADA' && !result.officialEmissionEnabled && <p>Formalización pendiente: emisión no habilitada para esta serie.</p>}
      {p.state === 'APROBADA' && result.officialEmissionEnabled && !result.reconciliationPending && csrfToken &&
        <button type="button" className="button-secondary" disabled={busy || !!attempt} onClick={() => begin('FORMALIZE', p)}>{actions.FORMALIZE}</button>}
      {result.writesEnabled && !result.reconciliationPending && csrfToken &&
        p.actions?.filter(action => actions[action]).map(action =>
          <button key={action} type="button" className="button-secondary" disabled={busy || !!attempt} onClick={() => begin(action, p)}>{actions[action]}</button>)}
    </div> : <p role="alert" key={i}>{labels[p.status] || labels.UNAVAILABLE}</p>)}
    {preview && <div><button type="button" onClick={() => setPreview('')}>Cerrar propuesta</button><iframe title="Versión de propuesta" src={preview} style={{ width: '100%', height: '60vh' }} /></div>}
  </section>
}

export function ProposalReviewInbox({ csrfToken }) {
  const [result, setResult] = useState(null)
  const [selected, setSelected] = useState(null)
  const [error, setError] = useState(false)
  const [loading, setLoading] = useState(false)
  const refresh = async () => {
    setLoading(true); setError(false)
    try {
      const response = await apiFetch('/api/documents/proposal-reviews', { credentials: 'include' })
      if (!response.ok) throw new Error('review inbox')
      const data = await response.json()
      if (data.persistence !== 'alfresco' || !Array.isArray(data.reviews)) throw new Error('review inbox contract')
      setResult(data); setSelected(null)
    } catch { setError(true); setResult(null); setSelected(null) }
    finally { setLoading(false) }
  }
  return <section aria-label="Propuestas pendientes de revisión">
    <button type="button" className="button-secondary" disabled={loading} onClick={refresh}>Consultar revisiones pendientes</button>
    {error && <p role="alert">No se pudo consultar la bandeja de revisión.</p>}
    {result?.partial && <p role="status">Consulta parcial. Algunos documentos o competencias no pudieron verificarse.</p>}
    {result && !result.reviews.length && <p>No se encontraron revisiones verificables en los documentos consultados.</p>}
    {result?.reviews.length > 0 && <ul>{result.reviews.map(review => <li key={review.documentId}>
      <button type="button" className="document-link" onClick={() => setSelected(review.documentId)}>{review.name}</button>
    </li>)}</ul>}
    {selected && <ResponseProposals key={selected} documentId={selected} csrfToken={csrfToken} />}
  </section>
}
