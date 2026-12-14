import { operationKey } from '../utils/operationKey'
import { useRef, useEffect, useState } from 'react'
import { getClosureEvaluation, confirmDocumentClosure } from '../api/alfresco'
import { closureReasonMessage } from '../utils/closureMessages'
import { pendingClosure, reserveClosure, releaseClosure } from '../utils/dispatchAttempts'
/* eslint-disable react/prop-types */
export function ClosurePanel({ actorId, documentId, csrfToken, onChanged, autoEvaluate = false, readOnly = false }) {
  const [result, setResult] = useState(null)
  const [reason, setReason] = useState('')
  const [intent, setIntent] = useState(null)
  const [storageReady, setStorageReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const running = useRef(false)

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
  }, [documentId, autoEvaluate])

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
    if (readOnly || !storageReady || !result?.writesEnabled || (reconcile ? !matchingPending : !result.canClose || intent || pending || !reason.trim())) return
    const payload = reconcile ? { documentId, ...pending } : {
      documentId, reason, requestKey: operationKey(), expectedEnvelopeRevision: result.evaluation.envelopeRevision,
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
    const updated = await refresh()
    if (!(updated.closed || response.aborted && updated.closureOperationState === 'ABORTED')) throw new Error('Cierre no acreditado.')
    await releaseClosure(actorId, payload)
    setIntent(null)
    window.dispatchEvent(new Event('uac:alfresco-document-created'))
    onChanged?.()
  }

  const canStart = result?.canClose && !readOnly && storageReady && !intent && !pending
  return <section className="dispatch-summary" aria-label="Cierre de intervención">
    <button type="button" disabled={busy} onClick={() => run(refresh)}>Evaluar cierre de mi intervención</button>
    {intent && !result?.closed && <p role="status">Hay un intento de cierre registrado. Consulta el resultado antes de continuar.</p>}
    {result && <div>
      <p>{result.closed ? `Cierre definitivo de la intervención de ${result.closureReceipt?.dependency?.toUpperCase() || 'esta dependencia'}.` : `Cumplimiento preliminar: ${result.evaluation.preliminaryCompliance}. El cierre requiere confirmación de Dirección.`}</p>
      {!result.writesEnabled && <p>Cierre deshabilitado. {result.writeBlockReason && closureReasonMessage(result.writeBlockReason)}</p>}
      {result.writesEnabled && !storageReady && <p role="alert">No está disponible el registro local de intentos de cierre.</p>}
      {(result.uncertain || intent) && !pending && !result.closed && <p role="alert">Resultado pendiente de acreditar. Se requiere conciliación técnica antes de otra decisión.</p>}
      {result.closureOperationState === 'ABORTED' && <p role="status">Operación descartada. {closureReasonMessage(result.resolutionReason)}</p>}
      {result.closureOperationState === 'PREPARED' && !pending && <p role="status">Hay una operación de cierre preparada. Debe conciliarse antes de iniciar otra.</p>}
      {pending && !matchingPending && <p role="alert">El diario de Alfresco difiere del intento local. Se requiere conciliación técnica.</p>}
      {result.placementBlockReason && <p role="status">{closureReasonMessage(result.placementBlockReason)}</p>}
      {result.evaluation.blockingReasons.map(code => <p key={code}>{closureReasonMessage(code)}</p>)}
      {canStart && <label>Constancia de cierre <textarea value={reason} maxLength={2000} disabled={busy} onChange={e => setReason(e.target.value)} /></label>}
      {canStart && <button type="button" disabled={busy || !reason.trim()} onClick={() => run(() => close(false))}>Cerrar intervención</button>}
      {result.writesEnabled && matchingPending && !readOnly && storageReady && <button type="button" disabled={busy} onClick={() => run(() => close(true))}>Conciliar cierre pendiente</button>}
    </div>}
    {error && <p role="alert">{error}</p>}
  </section>
}
