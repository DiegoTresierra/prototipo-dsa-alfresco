// Only explicitly selected, approved material leaves the responding office.
export function responseOptions(envelope, dependency, actor) {
  const assignments = envelope.dispatches.flatMap(d => d.recipients).filter(a => a.dependency === dependency && a.status !== 'ANULADO')
  const processes = (envelope.reviewProcesses || []).filter(p => p.dependency === dependency && ['APROBADA', 'EMITIDA'].includes(p.state))
  const documents = [...(envelope.responses || []), ...assignments.flatMap(a => (a.responses || [])
    .filter(r => processes.some(p => p.assignmentId === a.id && p.snapshot.contentSha256 === r.contentSha256)))]
    .filter(r => !r.supersededBy && r.emitterDependency === dependency)
    .map(r => ({ id: r.documentId, author: r.emittedByUserId, own: r.emittedByUserId === actor }))
  const messages = processes.flatMap(p => {
    const elevated = p.events.findLast(e => e.action === 'ELEVATE' && e.review?.snapshot.versionId === p.snapshot.versionId)
    return [
      ...(elevated?.review.hideMessage ? [] : [{ id: p.id, author: p.authorUserId }]),
      ...(elevated?.reason.trim() ? [{ id: elevated.id, author: elevated.actorUserId, text: elevated.reason }] : []),
    ]
  })
  return { documents, messages }
}

export function validFinalResponse(value) {
  if (!value || Object.keys(value).sort().join(',') !== 'documentIds,message,messages' ||
      typeof value.message !== 'string' || value.message.length > 2000) return false
  const ids = list => Array.isArray(list) && list.every(id => typeof id === 'string' && /^[a-zA-Z0-9-]{1,250}$/.test(id)) &&
    new Set(list).size === list.length
  return ids(value.documentIds) && Boolean(value.message.trim() || value.documentIds.length) &&
    Array.isArray(value.messages) && value.messages.every(m => m && Object.keys(m).sort().join(',') === 'id,text' &&
      typeof m.text === 'string' && m.text.trim() && m.text.length <= 4000) && ids(value.messages.map(m => m.id))
}

export async function verifyFinalResponse(value, envelope, dependency, actor, readMessage) {
  const reject = () => { throw Object.assign(new Error('CLOSURE_INVALID_FINAL_RESPONSE'), { status: 422 }) }
  if (!validFinalResponse(value)) reject()
  const { documents, messages } = responseOptions(envelope, dependency, actor)
  if (!value.message.trim() && !documents.some(d => d.own && value.documentIds.includes(d.id))) reject()
  if (value.documentIds.some(id => !documents.some(d => d.id === id))) reject()
  for (const message of value.messages) {
    const option = messages.find(m => m.id === message.id)
    if (!option || (option.text ?? await readMessage(message.id)) !== message.text) reject()
  }
}

export function publishedResponses(envelope) {
  return (envelope.closureOperations || []).filter(op => op.phase === 'COMMITTED' && op.executionMode === 'ALFRESCO' &&
    op.finalResponse && envelope.closureProcesses?.some(p => p.id === op.processId && p.state === 'CERRADA'))
    .map(op => ({ dependency: op.dependency, at: op.at, message: op.finalResponse.message,
      messages: op.finalResponse.messages.map(m => m.text), documentIds: op.finalResponse.documentIds }))
}

// Alfresco returns the complete shared workflow in node properties. Browsers only
// need the official delivery metadata here. Review and closure have scoped APIs.
export function publicNodeProperty(key, value) {
  if (key !== 'gd:asignaciones') return value
  try {
    const { schemaVersion, documentId, officialEmissions } = JSON.parse(value)
    if (schemaVersion === 1 && Array.isArray(officialEmissions)) {
      return JSON.stringify({ schemaVersion, documentId, officialEmissions })
    }
  } catch { /* Unreadable private metadata stays private. */ }
  return undefined
}
