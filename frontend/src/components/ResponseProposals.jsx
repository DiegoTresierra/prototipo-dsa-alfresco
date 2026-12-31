import { emitOfficialDocument, linkAssignmentResponse, listDocumentTypes, listOfficialRecipientDirectory } from '../api/alfresco'
import { useEffect, useRef, useState } from 'react'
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
async function fetchProposals(documentId, signal) {
  const response = await apiFetch(endpoint + '?' + new URLSearchParams({ documentId }), { credentials: 'include', signal })
  if (!response.ok) throw new Error('read')
  const data = await response.json()
  if (data.persistence !== 'alfresco' || !Array.isArray(data.proposals)) throw new Error('contract')
  return data
}

export function ResponseProposals({ documentId, assignmentId, csrfToken, assignments = [], autoLoad = false }) {
  const [result, setResult] = useState(null)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState('')
  const [types, setTypes] = useState([])
  const [editor, setEditor] = useState(null)
  const [attempt, setAttempt] = useState(null)
  const mutationInFlight = useRef(false)
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview) }, [preview])
  const run = async (operation) => {
    setBusy(true); setMessage(''); setPreview(''); setResult(null)
    try { await operation() } catch { setMessage('No se pudo verificar la consulta de propuestas. Intenta actualizar; no se ha confirmado una lista vacía.') } finally { setBusy(false) }
  }
  const query = (extra = {}) => new URLSearchParams({ documentId, ...extra })
  const read = async () => setResult(await fetchProposals(documentId))
  useEffect(() => {
    if (!autoLoad) return
    const controller = new AbortController()
    setBusy(true)
    fetchProposals(documentId, controller.signal)
      .then(data => { if (!controller.signal.aborted) setResult(data) })
      .catch(() => { if (!controller.signal.aborted) setMessage('No se pudieron consultar las respuestas.') })
      .finally(() => { if (!controller.signal.aborted) setBusy(false) })
    return () => controller.abort()
  }, [autoLoad, documentId])
  const load = () => run(read)
  const [destinations, setDestinations] = useState([])
  const begin = async (action, proposal) => {
    if (action === 'FORMALIZE') {
      try {
        const { dependencies } = await listOfficialRecipientDirectory()
        setDestinations(dependencies.filter(item => item.officeReceiptAvailable).map(item => item.id))
      } catch (error) { setMessage(error.message); return }
    }
    if (action === 'REVISE' && proposal.state === 'OBSERVADA') {
      try { setTypes(await listDocumentTypes()) } catch { setTypes([]) }
    }
    setEditor({ action, proposal, issueKey: operationKey(), linkKey: operationKey() }); setPreview(''); setMessage('')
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
      window.dispatchEvent(new CustomEvent('uac:review-updated', { detail: documentId }))
      window.dispatchEvent(new Event('uac:alfresco-document-created'))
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
  const submit = async (event) => {
    event.preventDefault()
    if (!editor || attempt || mutationInFlight.current) return
    const form = new FormData(event.currentTarget)
    const { action, proposal } = editor
    let requestKey
    try { requestKey = operationKey() } catch { setMessage('No se pudo generar un identificador seguro.'); return }
    if (action === 'REVISE' && proposal.state === 'OBSERVADA' && proposal.assignmentId) {
      if (!form.get('file')?.size) form.delete('file')
      if (Boolean(form.has('file')) !== Boolean(form.get('documentType'))) {
        setMessage('Para reemplazar el documento selecciona el tipo y el PDF.'); return
      }
    }
    if (action === 'REVISE' && proposal.state === 'OBSERVADA' && proposal.assignmentId && form.get('documentType')) {
      setBusy(true)
      try {
        const emission = await emitOfficialDocument(form.get('file'), { requestKey: editor.issueKey, title: form.get('title'),
          priority: 'Normal', documentType: form.get('documentType'), documentPeriod: getDocumentCycleYear() }, csrfToken)
        await linkAssignmentResponse({ documentId, assignmentId: proposal.assignmentId, requestKey: editor.linkKey,
          responseDocumentId: emission.emittedEntry.id }, csrfToken)
      } catch (e) { setMessage(e.message); return }
      finally { setBusy(false) }
    }
    form.delete('documentType')
    const payload = { documentId, action, requestKey, expectedRevision: proposal?.revision ?? 0 }
    if (action === 'ELEVATE') payload.hideMessage = form.has('hideMessage')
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
      if (proposal && !form.has('title')) { form.set('title', proposal.title); form.set('description', proposal.description || '') }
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
    <strong>Respuestas de los encargos</strong>
    {result && !result.writesEnabled && <p>Escrituras y decisiones deshabilitadas.</p>}
    {result?.reconciliationPending && <p role="status">Hay una operación de propuesta pendiente de conciliación.</p>}
    {result?.writesEnabled && !result.reconciliationPending && assignmentId && csrfToken &&
      <button type="button" className="button-secondary" disabled={busy || !!attempt} onClick={() => begin('CREATE')}>{actions.CREATE}</button>}
    {attempt && <button type="button" className="button-secondary" disabled={busy} onClick={() => send(attempt, true)}>Verificar operación pendiente</button>}
    {editor && <form onSubmit={submit} aria-label={actions[editor.action]}>
      <strong>{actions[editor.action]}</strong>
      <fieldset disabled={busy || !!attempt}>
        {editor.action === 'REVISE' && editor.proposal.state === 'OBSERVADA' && editor.proposal.assignmentId && <>
          <label>Asunto <input name="title" required defaultValue={editor.proposal.title} maxLength={250} /></label>
          <label>Mensaje <textarea name="description" defaultValue={editor.proposal.description} maxLength={4000} /></label>
          <label>Emitir documento de reemplazo<select name="documentType" required={editor.proposal.hasOfficialDocument}>
            <option value="">Sin documento nuevo</option>
            {types.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select></label>
        </>}
        {editor.action === 'CREATE' && <>
          <label>Título <input name="title" required maxLength={250} /></label>
          <label>Descripción <textarea name="description" maxLength={4000} /></label>
        </>}
        {upload(editor.action) && <label>Archivo PDF <input name="file" type="file" accept="application/pdf,.pdf" required={editor.action === 'CREATE' || editor.proposal.state !== 'OBSERVADA' || editor.proposal.hasOfficialDocument} /></label>}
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
        {editor.action === 'APPROVE' && <label><input type="checkbox" required /> He revisado la respuesta y sus documentos. Confirmo la atención de este encargo.</label>}
        {editor.action === 'ELEVATE' && <>
          <label>Mensaje de Jefatura <textarea name="reason" maxLength={4000} /></label>
          <label><input type="checkbox" name="hideMessage" /> Mantener interno el mensaje del especialista</label>
        </>}
        {needsReason(editor.action) && <label>Motivo <textarea name="reason" required maxLength={4000} /></label>}
        <button type="submit" className="button-primary">Confirmar {actions[editor.action].toLowerCase()}</button>
        <button type="button" className="button-secondary" onClick={() => setEditor(null)}>Cancelar</button>
      </fieldset>
    </form>}
    <button type="button" className="button-secondary" disabled={busy} onClick={load}>{busy ? 'Consultando…' : result ? 'Actualizar respuestas' : 'Consultar respuestas'}</button>
    {message && <p role="alert">{message}</p>}
    {result && result.proposals.every(p => p.status === 'AVAILABLE') && assignments.filter(row => row.active &&
      !result.proposals.some(p => p.assignmentId === row.id)).map(row => <p key={row.id}>{row.responsible} · Sin respuesta registrada</p>)}
    {result && !result.proposals.length && <p>No hay propuestas registradas.</p>}
    {result?.proposals.map((p, i) => p.status === 'AVAILABLE' ? <div key={p.processId}>
      <p><strong>{p.authorUserId}</strong> {p.title} · {p.state} · Revisión {p.revision}</p>
      {p.headComment && <p>Jefatura · {p.headComment}</p>}
      {p.internalMessage && <p>Mensaje de uso interno. No se incluirá en la respuesta externa.</p>}
      {p.description && <p className="proposal-description">{p.description}</p>}
      {p.versions.map((v) => <button type="button" className="button-secondary" disabled={busy} key={v} onClick={() => open(p, v)}>Ver versión {v}</button>)}
      {p.observation && <p>Observación vigente · {p.observation}</p>}
      {p.approval?.versionId && <p>Versión aprobada · {p.approval.versionId}</p>}
      {p.pendingEmission && result.officialEmissionEnabled &&
        <button type="button" className="button-secondary" disabled={busy || !!attempt} onClick={() => send({
          path: '/emission', body: JSON.stringify({ documentId, ...p.pendingEmission }),
        }, true)}>Conciliar formalización pendiente</button>}
      {!p.assignmentId && p.state === 'APROBADA' && !result.officialEmissionEnabled && <p>Formalización pendiente: emisión no habilitada para esta serie.</p>}
      {!p.assignmentId && p.state === 'APROBADA' && result.officialEmissionEnabled && !result.reconciliationPending && csrfToken &&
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
