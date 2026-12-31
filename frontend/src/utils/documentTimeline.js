import { trackingClosure } from './trackingClosure.js'

export function buildDocumentTimeline(document, records, evaluation, { requireCompleteScope = false, restrictToRecords = false } = {}) {
  const events = new Map()
  const matchingRecords = records.filter(record => record.persistence === 'alfresco' && record.documentId === document?.id)
  const visibleIds = new Set(matchingRecords.map(record => record.id))
  for (const record of matchingRecords) for (const event of record.history || []) {
    if (restrictToRecords && !(event.dispatchId ? visibleIds.has(event.dispatchId) : event.actorUserId === document.createdByUserId)) continue
    const previous = events.get(event.id)
    if (!previous || event.dispatchId === record.id) events.set(event.id, { ...event, record })
  }
  const issuer = document?.documentIdentity?.officialIssuer
  const delivery = document?.officialDelivery
  const confirmedDelivery = delivery?.state === 'EMITIDA' && delivery.sender?.userId === issuer?.userId
  const emissionAt = requireCompleteScope && confirmedDelivery ? delivery.createdAt || document.emissionDate : document?.emissionDate
  if (emissionAt && (!requireCompleteScope || issuer)) {
    const id = `emission:${document.id}`
    events.set(id, { id, action: 'DOCUMENT_EMITTED', at: emissionAt, actorUserId: issuer?.userId || document.createdByUserId,
      recipients: confirmedDelivery && delivery.recipient ? [delivery.recipient] : [],
      record: { senderDependency: document.emittedOrigin?.dependency || document.documentIdentity?.originalDependency } })
  }
  if (document?.receivedAt) {
    const id = `receipt:${document.id}`
    events.set(id, { id, action: 'DOCUMENT_RECEIVED', at: document.receivedAt, actorUserId: document.receivedByUserId,
      record: { senderDependency: document.emittedOrigin?.dependency },
      recipients: [{ displayName: document.recipientName, dependency: document.recipientDependencyId }] })
  }
  for (const event of evaluation?.documentTimeline || []) {
    events.set(event.id, { ...event, record: { senderDependency: event.dependency, recipients: event.recipients || [] } })
  }
  const assignments = matchingRecords.flatMap(record => record.recipients || [])
  const closure = trackingClosure(document, assignments, evaluation)
  for (const record of closure.closures) {
    if ([...events.values()].some(event => event.action === 'CLOSE_INTERVENTION' && event.at === record.at &&
      event.record.senderDependency?.toLowerCase() === record.dependency.toLowerCase())) continue
    const id = `intervention:${record.dependency}:${record.at}`
    events.set(id, { id, action: 'CLOSE_INTERVENTION', at: record.at, actorUserId: record.actorUserId, record: { senderDependency: record.dependency } })
  }
  const timeline = [...events.values()].sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0))
  const verifiedScope = evaluation?.trackingScope && !evaluation.uncertain
  const finalClosure = (!requireCompleteScope || verifiedScope || String(document?.status).toUpperCase() === 'CERRADO') && closure.finalClosure
  if (finalClosure) {
    const index = timeline.findIndex(event => event.action === 'CLOSE_INTERVENTION' && event.at === finalClosure.at &&
      event.record.senderDependency?.toLowerCase() === finalClosure.dependency.toLowerCase())
    const existing = index < 0 ? null : timeline[index]
    if (!requireCompleteScope && existing) timeline.splice(index, 1)
    timeline.push({ id: existing && !requireCompleteScope ? existing.id : 'document-closed', action: 'DOCUMENT_CLOSED',
      at: finalClosure.at, actorUserId: finalClosure.actorUserId || existing?.actorUserId,
      record: { senderDependency: finalClosure.dependency } })
  }
  return { events: timeline, assignments, closure }
}
