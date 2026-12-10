import { apiFetch } from '../api/client'
import { operationKey } from '../utils/operationKey'
import { getDocumentCycleYear } from '../utils/documentCycle'
import { useEffect, useRef, useState } from 'react'
import { listDocumentTypes } from '../api/alfresco'

const endpoint = '/api/documents/official-drafts'
const errors = {
  OFFICIAL_DRAFT_POLICY_OR_VERSION_CHANGED: 'La versión cambió o el tipo requiere revisión. Actualiza la bandeja.',
  NUMBERING_RETRY_CONFLICT: 'La formalización corresponde a otros datos. Conserva la solicitud original para verificarla.',
  NUMBERING_RESULT_UNCERTAIN: 'La numeración está pendiente de conciliación. Conserva los datos de este intento.',
  OFFICIAL_DRAFT_SCOPE_DENIED: 'Tu sesión no tiene acceso al borrador.',
}

async function draftRequest(path, options) {
  const response = await apiFetch(endpoint + path, { credentials: 'include', cache: 'no-store', ...options })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(errors[data.error] || 'No se pudo confirmar la operación de borradores.')
  return data
}

/* eslint-disable react/prop-types */
export function OfficialDrafts({ writesEnabled, formalizationEnabled, distributionDependencies = [], csrfToken }) {
  const [items, setItems] = useState(null)
  const [canCreate, setCanCreate] = useState(false)
  const [documentTypes, setDocumentTypes] = useState([])
  const [documentTypesError, setDocumentTypesError] = useState('')
  const [selected, setSelected] = useState(null)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [pendingCreate, setPendingCreate] = useState(null)
  const [version, setVersion] = useState(null)
  const [priority, setPriority] = useState('Normal')
  const [destination, setDestination] = useState('')
  const [receipt, setReceipt] = useState('por-atender')
  const inFlight = useRef(false)
  const headers = { 'X-CSRF-Token': csrfToken }
  useEffect(() => {
    let active = true

    listDocumentTypes()
      .then(entries => {
        if (!active) return
        setDocumentTypes(entries)
        setDocumentTypesError('')
      })
      .catch(error => {
        if (!active) return
        setDocumentTypes([])
        setDocumentTypesError(error.message)
      })

    return () => { active = false }
  }, [])
  const run = async operation => {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true); setMessage('')
    try { await operation() } catch (error) { setMessage(error.message) }
    finally { inFlight.current = false; setBusy(false) }
  }
  const load = async () => {
    const data = await draftRequest('')
    if (data.persistence !== 'alfresco' || !Array.isArray(data.drafts)) throw new Error('La bandeja de borradores no se pudo verificar.')
    setItems(data.drafts)
    setCanCreate(data.canCreate === true)
  }
  const create = (event) => {
    event.preventDefault()
    if (!writesEnabled || !canCreate || inFlight.current) return
    const current = pendingCreate || { requestKey: operationKey(), form: new FormData(event.currentTarget) }
    setPendingCreate(current)
    void run(async () => {
      const result = await draftRequest('', { method: 'POST', headers: { ...headers, 'X-Draft-Request-Key': current.requestKey }, body: current.form })
      if (result.persistence !== 'alfresco' || !result.draft?.id) throw new Error('No se pudo verificar el borrador.')
      setPendingCreate(null)
      await load()
      setMessage('Borrador guardado. Tu PDF todavía conserva su condición de borrador.')
    })
  }
  const versionKey = draft => 'gd.draft-version.' + draft.id
  const edit = draft => {
    let intent
    try { intent = JSON.parse(sessionStorage.getItem(versionKey(draft))) } catch { /* optional browser recovery */ }
    setSelected(null)
    setVersion({ draft, intent })
  }
  const revise = event => {
    event.preventDefault()
    if (!version || !writesEnabled || inFlight.current) return
    const file = new FormData(event.currentTarget).get('versionPdf')
    const { draft } = version
    const intent = version.intent || { key: operationKey(), expected: draft.versionId }
    setVersion({ draft, intent })
    try { sessionStorage.setItem(versionKey(draft), JSON.stringify(intent)) } catch { /* request data is retained in the view */ }
    void run(async () => {
      const result = await draftRequest('/version', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/pdf',
        'X-Draft-Id': draft.id, 'X-Draft-Version': intent.expected, 'X-Draft-Request-Key': intent.key }, body: file })
      if (result.persistence !== 'alfresco' || result.draft?.id !== draft.id) throw new Error('La nueva versión no se pudo verificar.')
      try { sessionStorage.removeItem(versionKey(draft)) } catch { /* version is recorded in Alfresco */ }
      setVersion(null)
      await load()
      setMessage('Nueva versión guardada en el mismo borrador.')
    })
  }
  const storageKey = draft => 'gd.formalization.' + draft.id + '.' + draft.versionId
  const choose = draft => {
    let previous
    try { previous = JSON.parse(sessionStorage.getItem(storageKey(draft))) } catch { /* optional browser recovery */ }
    setVersion(null)
    setSelected({ ...draft, intent: previous })
    setPriority(previous?.priority || 'Normal')
    setDestination(previous?.recipientDependency || '')
    setReceipt(previous?.receiptCategory || 'por-atender')
  }
  const formalize = (event) => {
    event.preventDefault()
    if (!selected || !formalizationEnabled || !selected.canFormalize || inFlight.current) return
    const { id, versionId } = selected
    const intent = selected.intent || {
      documentId: id,
      expectedVersionId: versionId,
      documentPeriod: getDocumentCycleYear(),
      priority,
      recipientDependency: destination,
      receiptCategory: destination ? receipt : '',
    }
    setSelected({ ...selected, intent })
    try { sessionStorage.setItem(storageKey(selected), JSON.stringify(intent)) } catch { /* still fixed for this view */ }
    void run(async () => {
      const result = await draftRequest('/formalize', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(intent) })
      if (!result.officialEmission || result.emittedEntry?.id !== id || intent.recipientDependency && result.receivedEntry?.id !== id) throw new Error('No se pudo verificar el documento en Emitidos.')
      try { sessionStorage.removeItem(storageKey(selected)) } catch { /* receipt is in Alfresco */ }
      setSelected(null)
      await load()
      window.dispatchEvent(new Event('uac:alfresco-document-created'))
      setMessage('Formalizado y verificado en Emitidos. Se conservó el UUID del borrador.')
    })
  }
  return <section aria-label="Borradores oficiales" className="form-section">
    <h2>Borradores propios</h2>
    <button type="button" className="button-secondary" disabled={busy} onClick={() => run(load)}>Consultar borradores</button>
    {writesEnabled && canCreate && <form aria-label="Guardar borrador oficial" onSubmit={create}>
      <fieldset disabled={busy || !!pendingCreate}>
        <label>Título <input name="cm:title" required maxLength={500} /></label>
        <label>Descripción <textarea name="cm:description" maxLength={10000} /></label>
        <label>
          Tipo documental
          <select
            name="documentType"
            required
            disabled={!documentTypes.length}
            defaultValue=""
          >
            <option value="">Selecciona un tipo</option>
            {documentTypes.map(type => (
              <option key={type.value} value={type.value}>
                {type.label}
              </option>
            ))}
          </select>
        </label>

        {documentTypesError && (
          <p role="alert" className="form-message form-message--error">
            {documentTypesError}
          </p>
        )}
        <label>PDF del borrador <input type="file" name="filedata" accept="application/pdf,.pdf" required /></label>
      </fieldset>
      <button type="submit" disabled={busy} className="button-primary">{pendingCreate ? 'Verificar el mismo borrador' : 'Guardar borrador sin número'}</button>
    </form>}
    {items?.length === 0 && <p>Sin borradores propios visibles.</p>}
    {items?.length > 0 && <ul>{items.map(draft => <li key={draft.id}>{draft.title} · versión {draft.versionId} · {draft.status === 'DRAFT' ? 'Borrador' : 'Con registro de numeración'}
      {writesEnabled && draft.canEdit && draft.status === 'DRAFT' && <button type="button" className="button-secondary" disabled={busy} onClick={() => edit(draft)}>Guardar otra versión</button>}
      {formalizationEnabled && draft.canFormalize && <button type="button" disabled={busy} className="button-secondary" onClick={() => choose(draft)}>{draft.status === 'DRAFT' ? 'Formalizar y registrar en Emitidos' : 'Verificar formalización'}</button>}
    </li>)}</ul>}
    {version && <form onSubmit={revise} aria-label="Versionar borrador">
      <p>{version.draft.title} · versión de origen {version.intent?.expected || version.draft.versionId}</p>
      {version.intent && <p>Para verificar el intento, selecciona el mismo PDF que enviaste.</p>}
      <label>PDF de la nueva versión <input type="file" name="versionPdf" accept="application/pdf,.pdf" required disabled={busy} /></label>
      <button type="submit" disabled={busy} className="button-primary">{version.intent ? 'Conciliar versión' : 'Guardar versión'}</button>
    </form>}
    {selected && <form onSubmit={formalize} aria-label="Formalizar borrador">
      <p>{selected.title} · versión {selected.versionId}</p>
      <fieldset disabled={busy || Boolean(selected.intent)}>
        <label>
          Año documental
          <input
            value={selected.intent?.documentPeriod ?? getDocumentCycleYear()}
            readOnly
          />
        </label>
        <label>Prioridad <select value={priority} onChange={event => setPriority(event.target.value)}><option>Normal</option><option>Alta</option><option>Urgente</option></select></label>
        {distributionDependencies.length > 0 && <label>Dependencia destinataria <select value={destination} onChange={event => setDestination(event.target.value)}><option value="">Sin destinatario</option>{distributionDependencies.map(dep => <option key={dep} value={dep}>{dep}</option>)}</select></label>}
        {destination && <label>Bandeja destinataria <select value={receipt} onChange={event => setReceipt(event.target.value)}><option value="por-atender">Por atender</option><option value="por-conocimiento">Por conocimiento</option></select></label>}
      </fieldset>
      <button type="submit" className="button-primary" disabled={busy}>{selected.intent ? 'Conciliar formalización' : 'Confirmar formalización'}</button>
    </form>}
    {message && <p role="status">{message}</p>}
  </section>
}
