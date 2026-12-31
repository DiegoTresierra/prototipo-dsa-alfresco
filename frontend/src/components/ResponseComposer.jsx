import { useState } from 'react'
import { operationKey } from '../utils/operationKey'
import { getAssignmentInbox, getClosureInbox, linkAssignmentResponse, listResponseCandidates } from '../api/alfresco'

/* eslint-disable react/prop-types */
export function ResponseComposer({ documentId, assignmentId = null, csrfToken, onLinked, onEmit, canLink = false, existingResponseDocumentId = '', director = false, triggerLabel = 'Responder con documento' }) {
  const [candidates, setCandidates] = useState(null)
  const [selected, setSelected] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [originals, setOriginals] = useState(null)
  const [originalId, setOriginalId] = useState('')
  const target = documentId || originalId.trim()
  const responseId = existingResponseDocumentId || selected
  const [keys] = useState(() => new Map())
  const run = async (operation) => {
    setBusy(true); setMessage('')
    try { await operation() } catch (error) { setMessage(error.message) } finally { setBusy(false) }
  }
  return <div>
    {canLink && existingResponseDocumentId && <section className="dispatch-summary">
      <strong>Vincular como respuesta</strong>
      <p>Elige el documento recibido al que responde esta emisión.</p>
      {!originals ? <button type="button" className="button-secondary" disabled={busy} onClick={() => run(async () => {
        const inbox = await (director ? getClosureInbox() : getAssignmentInbox())
        setOriginals(inbox.documents.filter(d => d.id !== existingResponseDocumentId && !d.closure?.closed))
        if (inbox.complete === false || inbox.documentErrors?.length) setMessage('Algunos documentos no se pudieron consultar.')
      })}>{busy ? 'Buscando…' : 'Elegir antecedente'}</button> : originals.length ?
        <label className="form-field"><span>Documento de origen</span>
          <select value={originalId} onChange={e => setOriginalId(e.target.value)} disabled={busy}>
            <option value="">Selecciona un documento</option>
            {originals.map(d => <option key={d.id} value={d.id}>{[d.documentNumber, d.subject || d.attachmentName].filter(Boolean).join(' · ')}</option>)}
          </select>
        </label> : <p>No hay documentos disponibles.</p>}
    </section>}
    {!existingResponseDocumentId && <button type="button" className="button-secondary" disabled={busy} onClick={() => run(async () => setCandidates(canLink ? (await listResponseCandidates()).documents.filter((node) => node.id !== documentId) : []))}>{triggerLabel}</button>}
    {(candidates || originalId) && <div>
      {!canLink && <p>La vinculación de respuestas está deshabilitada para esta sesión o instancia.</p>}
      {canLink && candidates?.length === 0 && <p>No hay PDF oficiales verificables con los permisos actuales.</p>}
      {canLink && !existingResponseDocumentId && <label className="form-field"><span>Emisión propia existente</span><select value={selected} onChange={(event) => setSelected(event.target.value)}><option value="">Selecciona un PDF emitido</option>{candidates.map((node) => <option key={node.id} value={node.id}>{node.properties?.['cm:title'] || node.name}</option>)}</select></label>}
      {canLink && <button type="button" className="button-secondary" disabled={!responseId || !/^[A-Za-z0-9-]{1,250}$/.test(target || '') || responseId === target || busy} onClick={() => run(async () => {
        const operation = `${target}:${assignmentId || 'document'}:${responseId}`
        const storageKey = `uac.pending-response-link.${operation}`
        if (!keys.has(operation)) {
          let key
          try { key = window.sessionStorage.getItem(storageKey) } catch { /* optional recovery cache; never authority */ }
          if (!/^[a-f0-9-]{36}$/.test(key || '')) key = operationKey()
          keys.set(operation, key)
          try { window.sessionStorage.setItem(storageKey, key) } catch { /* backend history still prevents duplicate links */ }
        }
        const result = await linkAssignmentResponse({ documentId: target, assignmentId, requestKey: keys.get(operation), responseDocumentId: responseId }, csrfToken)
        try { window.sessionStorage.removeItem(storageKey) } catch { /* verified result is in Alfresco */ }
        setMessage('Respuesta vinculada. No se ha marcado ninguna asignación como atendida.'); onLinked?.(result)
      })}>{existingResponseDocumentId ? 'Confirmar vínculo' : 'Vincular emisión'}</button>}
      {onEmit && <button type="button" className="button-secondary" disabled={busy} onClick={() => onEmit({ documentId, assignmentId })}>Generar nueva emisión</button>}
    </div>}
    {message && <p role="status">{message}</p>}
  </div>
}
