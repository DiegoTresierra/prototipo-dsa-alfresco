import { operationKey } from '../utils/operationKey'
import { useRef, useEffect, useState } from 'react'
import { getClosureEvaluation, confirmDocumentClosure } from '../api/alfresco'
import { closureReasonMessage } from '../utils/closureMessages'
import { pendingClosure, reserveClosure, releaseClosure } from '../utils/dispatchAttempts'
/* eslint-disable react/prop-types */
export function ClosurePanel({ actorId, documentId, csrfToken, onChanged, autoEvaluate = false, readOnly = false }) {
  const [result, setResult] = useState(null)
  const [message, setMessage] = useState('')
  const [included, setIncluded] = useState([])
  const options = result?.responseOptions || { documents: [], messages: [] }
  const checked = item => included.includes(item.id)
  const toggle = item => setIncluded(ids => ids.includes(item.id) ? ids.filter(id => id !== item.id) : [...ids, item.id])
  const ready = Boolean(message.trim() || options.documents.some(d => d.own && checked(d)))
  const [intent, setIntent] = useState(null)
  const [storageReady, setStorageReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const running = useRef(false)
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const refreshReview = e => {
      if (e.detail === documentId && !running.current) setRevision(r => r + 1)
    }
    window.addEventListener('uac:review-updated', refreshReview)
    return () => window.removeEventListener('uac:review-updated', refreshReview)
  }, [documentId])

  useEffect(() => {
    let active = true
    setStorageReady(false)
    if (actorId) pendingClosure(actorId, documentId).then(saved => {
      if (active) { setIntent(saved || null); setStorageReady(true) }
    }).catch(() => { if (active) setStorageReady(false) })
    return () => { active = false }
  }, [actorId, documentId])

  useEffect(() => {
    if (!autoEvaluate) return undefined
    let cancelled = false
    setBusy(true); setResult(null); setError('')
    getClosureEvaluation(documentId).then(r => { if (!cancelled) setResult(r) })
      .catch(() => { if (!cancelled) setError('No se pudo actualizar la evaluación.') })
      .finally(() => { if (!cancelled) setBusy(false) })
    return () => { cancelled = true }
  }, [documentId, autoEvaluate, revision])

  const run = async task => {
    if (running.current) return
    running.current = true
    setBusy(true); setError('')
    try { await task() }
    catch { setError('No se pudo confirmar la operación. Consulta la evaluación antes de continuar.') }
    finally { running.current = false; setBusy(false) }
  }
  const refresh = async () => {
    setResult(null)
    const updated = await getClosureEvaluation(documentId)
    setResult(updated)
    return updated
  }
  const pending = result?.pendingOperation
  const matchingPending = pending && (!intent || (intent.requestKey === pending.requestKey &&
    intent.reason === pending.reason && intent.expectedEnvelopeRevision === pending.expectedEnvelopeRevision))

  const close = async (reconcile) => {
    if (readOnly || !storageReady || !result?.writesEnabled || (reconcile ? !matchingPending : !result.canClose || intent || pending || !ready)) return
    const payload = reconcile ? { documentId, ...pending } : {
      documentId, reason: 'Respuesta final de Dirección', finalResponse: {
        message: message.trim(), documentIds: options.documents.filter(checked).map(d => d.id),
        messages: options.messages.filter(checked).map(({ id, text }) => ({ id, text })),
      }, requestKey: operationKey(), expectedEnvelopeRevision: result.evaluation.envelopeRevision,
    }
    if (!intent) {
      try { await reserveClosure(actorId, payload) }
      catch (failure) {
        try { setIntent(await pendingClosure(actorId, documentId)) }
        catch { setStorageReady(false) }
        throw failure
      }
      setIntent(payload)
    }
    setResult(null)
    const response = await confirmDocumentClosure(payload, csrfToken, reconcile)
    if (response.aborted && !reconcile) {
      await releaseClosure(actorId, payload)
      setIntent(null)
      await refresh()
      setError('La decisión no se registró. Revisa las respuestas y la evaluación actualizadas.')
      return
    }
    const updated = await refresh()
    if (!(updated.closed || response.aborted && updated.closureOperationState === 'ABORTED')) throw new Error('Cierre no acreditado.')
    await releaseClosure(actorId, payload)
    setIntent(null)
    window.dispatchEvent(new Event('uac:alfresco-document-created'))
    onChanged?.()
  }

  const canStart = result?.canClose && !readOnly && storageReady && !intent && !pending
  return <section className="dispatch-summary" aria-label="Cierre de intervención">
    <strong>Cierre del documento</strong>
    <button className="button-secondary" type="button" disabled={busy} onClick={() => run(refresh)}>
      {busy ? 'Verificando…' : result ? 'Actualizar estado' : 'Consultar estado'}
    </button>
    {intent && !result?.closed && <p role="status">Hay un intento de cierre registrado. Consulta el resultado antes de continuar.</p>}
    {result && <div>
      <p>{result.closed ? 'Cierre registrado por ' + result.closedBy + ' · ' + new Date(result.closedAt).toLocaleString('es-PE')
        : result.canClose ? 'Puedes preparar la respuesta final.' : 'El documento aún requiere revisión.'}</p>
      {!result.closed && !result.writesEnabled && <p>Cierre deshabilitado. {result.writeBlockReason && closureReasonMessage(result.writeBlockReason)}</p>}
      {result.writesEnabled && !storageReady && <p role="alert">No está disponible el registro local de intentos de cierre.</p>}
      {(result.uncertain || intent) && !pending && !result.closed && <p role="alert">Resultado pendiente de acreditar. Se requiere conciliación técnica antes de otra decisión.</p>}
      {result.closureOperationState === 'ABORTED' && <p role="status">Operación descartada. {closureReasonMessage(result.resolutionReason)}</p>}
      {result.closureOperationState === 'PREPARED' && !pending && <p role="status">Hay una operación de cierre preparada. Debe conciliarse antes de iniciar otra.</p>}
      {pending && !matchingPending && <p role="alert">El diario de Alfresco difiere del intento local. Se requiere conciliación técnica.</p>}
      {result.placementBlockReason && <p role="status">{closureReasonMessage(result.placementBlockReason)}</p>}
      {!result.closed && result.evaluation.blockingReasons.map(code => <p key={code}>{closureReasonMessage(code)}</p>)}
      {canStart && <fieldset className="assignment-response" disabled={busy}>
        <legend>Respuesta final de Dirección</legend>
        {result.evaluation.fulfilledRequirements?.includes('DIRECTOR_PERSONAL_ATTENTION') &&
          <p>Atención directa de Dirección. No hay encargos asignados en esta dependencia.</p>}
        <label className="form-field">Mensaje para la dirección de origen
          <textarea rows={4} value={message} maxLength={2000} onChange={e => setMessage(e.target.value)} />
        </label>
        <small>Escribe un mensaje o incluye un documento propio. Solo se compartirán los elementos marcados. Los demás quedarán en el historial interno.</small>
        {options.messages.map(m => <label key={m.id}><input type="checkbox" checked={checked(m)} onChange={() => toggle(m)} /> {m.author} · {m.text}</label>)}
        {options.documents.map(d => <label key={d.id}><input type="checkbox" checked={checked(d)} onChange={() => toggle(d)} /> Documento de {d.author} · {d.name || d.id}</label>)}
        <button type="button" className="button-primary" disabled={busy || !ready} onClick={() => run(() => close(false))}>Responder y cerrar intervención</button>
      </fieldset>}
      {result.writesEnabled && matchingPending && !readOnly && storageReady && <button type="button" disabled={busy} onClick={() => run(() => close(true))}>Conciliar cierre pendiente</button>}
    </div>}
    {error && <p role="alert">{error}</p>}
  </section>
}
