import { revalidateInstitutionalIdentity } from './institutionalIdentity.js'
import { parseAssignments } from './alfrescoDispatchRepository.js'
import { evidenceHash } from './closureEvidenceContract.js'

const fail = (code, status = 502) => { throw Object.assign(new Error(code), { status }) }
export function closureCategory(result) {
  const r = result.closureReceipt
  if (result.closed === true && r?.schemaVersion === 2 && r.executionMode === 'ALFRESCO' && r.documentId === result.evaluation?.documentId &&
      r.dependency === result.evaluation?.scope?.dependency && r.at === result.closedAt && r.actorUserId === result.closedBy &&
      r.processId === result.closureProcessId && r.operationId && !result.uncertain && !result.evaluationFailed) return 'CERRADAS'
  if (!result.closed && !result.uncertain && !result.placementBlockReason && !result.pendingOperation && !['PREPARED', 'UNCERTAIN', 'ABORTED'].includes(result.closureOperationState) && !result.evaluationFailed &&
      result.evaluation?.preliminaryCompliance === 'MET' && !result.evaluation.blockingReasons.length &&
      result.evaluation.knowledgeSummary?.exclusivelyKnowledge === false) return 'APTAS'
  return 'PENDIENTES'
}
export function documentTimeline(envelope, closure) {
  const assignments = new Map(envelope.dispatches.flatMap(dispatch => dispatch.recipients.map(assignment => [assignment.id, { ...assignment, dispatch }])))
  const dispatches = new Map(envelope.dispatches.map(dispatch => [dispatch.id, dispatch]))
  const responses = new Map((envelope.responses || []).map(response => [response.documentId, response]))
  const events = envelope.history.map(event => {
    const dispatch = dispatches.get(event.dispatchId)
    const response = responses.get(event.responseDocumentId)
    const recipients = (event.assignmentIds || []).map(id => assignments.get(id)).filter(Boolean).map(assignment => ({
      userId: assignment.userId, displayName: assignment.displayName || '', dependency: assignment.dependency,
    }))
    const actorAssignment = (event.assignmentIds || []).map(id => assignments.get(id)).find(assignment => assignment?.userId === event.actorUserId)
    return { id: event.id, action: event.action, actorUserId: event.actorUserId, actorDisplayName: actorAssignment?.displayName || '', dependency: dispatch?.senderDependency || response?.emitterDependency || '',
      recipients, at: event.at, observation: dispatch?.instruction || '', ...(event.responseDocumentId ? { relatedDocumentId: event.responseDocumentId } : {}) }
  })
  for (const process of envelope.closureProcesses || []) {
    if (process.executionMode !== 'ALFRESCO' || process.state !== 'CERRADA') continue
    const event = process.events?.[0]
    if (event) events.push({ id: event.id, action: 'CLOSE_INTERVENTION', actorUserId: event.actorUserId,
      dependency: process.dependency, recipients: [], at: event.at, observation: process.reason || '' })
  }
  for (const event of closure.closureAuditEvents || []) events.push(event)
  for (const process of envelope.reviewProcesses || []) {
    if (process.dependency !== closure.evaluation?.scope?.dependency) continue
    for (const event of process.events) {
      if (!event.review || !['SUBMIT', 'ELEVATE', 'APPROVE', 'OBSERVE', 'RETURN'].includes(event.action)) continue
      events.push({ id: event.id, action: 'REVIEW_' + event.action, at: event.at, dependency: event.dependency,
        actorUserId: event.actorUserId, recipients: event.review.recipient ? [event.review.recipient] : [] })
    }
  }
  const receipt = closure.closureReceipt
  if (closure.closed === true && receipt && !events.some(event => event.action === 'CLOSE_INTERVENTION' && event.dependency === receipt.dependency && event.at === closure.closedAt)) events.push({ id: `closure:${receipt.operationId}`, action: 'CLOSE_INTERVENTION',
    actorUserId: closure.closedBy, dependency: receipt.dependency, recipients: [], at: closure.closedAt, observation: '' })
  return events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
}
export function interventionAssignments(envelope, dependency) {
  return (envelope?.dispatches || []).flatMap(dispatch => dispatch.recipients
    .filter(assignment => assignment.dependency === dependency)
    .map(({ id, userId, displayName, status, attendedAt, attendedByUserId, originAssignmentId }) => ({
      id, userId, displayName, status, attendedAt, attendedByUserId, originAssignmentId,
      assignedAt: dispatch.createdAt, instruction: dispatch.instruction,
    })))
}
// Direct actor-ACL-filtered enumeration, never an indexed search or an Emitidos alias.
// evaluate is the SAME protected service used by the existing single-document GET.
export async function listClosureInbox(settings, session, evaluate, fetchImpl = globalThis.fetch) {
  const identity = await revalidateInstitutionalIdentity(settings, session, fetchImpl)
  if (identity.functionalRole !== 'direccion' || !session.capabilities?.includes('documents:read')) fail('CLOSURE_DIRECTION_REQUIRED', 403)
  const dependency = identity.dependency.toLowerCase()
  const folders = settings.officeInboxNodeIds?.[identity.dependency]
  if (!folders?.emitidos || !folders?.porAtender || !folders?.porConocimiento) fail('CLOSURE_INBOX_NOT_CONFIGURED', 503)
  async function get(path) {
    let r
    try { r = await fetchImpl(settings.alfrescoTarget + '/alfresco/api/-default-/public/alfresco/versions/1' + path,
      { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15000), headers: { Authorization: session.authorization, Accept: 'application/json' } }) }
    catch { fail('CLOSURE_INBOX_UNAVAILABLE', 503) }
    if (!r.ok) fail('CLOSURE_INBOX_READ_DENIED', [401, 403, 404].includes(r.status) ? 403 : 502)
    try { return await r.json() } catch { fail('CLOSURE_INBOX_INVALID_RESPONSE') }
  }
  const memberships = new Map()
  for (const folder of new Set(Object.values(folders).filter(v => typeof v === 'string' && v))) {
    // Alfresco's collection is not a snapshot. A concurrent filing can change
    // totalItems between offset pages and make a valid inbox look malformed.
    // Retry the full enumeration in that case; never return a partial page set.
    let folderIds
    for (let attempt = 0; attempt < 3 && !folderIds; attempt++) {
      let skip = 0, total, restart = false
      const ids = []
      while (!restart) {
        const list = (await get(`/nodes/${encodeURIComponent(folder)}/children?where=%28assocType%3D%27cm%3Acontains%27%29&include=association&maxItems=100&skipCount=${skip}`)).list
        const p = list?.pagination
        if (!Array.isArray(list?.entries) || list.entries.length > 100 || p?.skipCount !== skip || p.count !== list.entries.length ||
            !Number.isSafeInteger(p.totalItems) || p.totalItems < 0 || typeof p.hasMoreItems !== 'boolean') fail('CLOSURE_INBOX_INVALID_PAGINATION')
        if (total !== undefined && total !== p.totalItems) { restart = true; break }
        total = p.totalItems
        for (const { entry } of list.entries) {
          if (!entry?.id || typeof entry.id !== 'string' || entry.association?.assocType !== 'cm:contains') fail('CLOSURE_INBOX_INVALID_RESPONSE')
          ids.push(entry.id)
        }
        skip += list.entries.length
        if (skip > total || p.hasMoreItems !== (skip < total) || !list.entries.length && p.hasMoreItems) {
          restart = true
          break
        }
        if (!p.hasMoreItems) {
          if (skip !== total || new Set(ids).size !== skip) restart = true
          else folderIds = ids
          break
        }
      }
    }
    if (!folderIds) fail('CLOSURE_INBOX_INVALID_PAGINATION', 503)
    for (const id of new Set(folderIds)) {
      if (!memberships.has(id)) memberships.set(id, new Set())
      memberships.get(id).add(folder)
    }
  }
  const documents = [], documentErrors = []
  for (const [id, memberOf] of memberships) {
    let node
    try { node = (await get(`/nodes/${encodeURIComponent(id)}?include=properties,aspectNames`)).entry }
    catch (e) { documentErrors.push({ documentId: id, error: e.message }); continue }
    if (node?.id !== id) fail('CLOSURE_INBOX_INVALID_RESPONSE')
    if (node.isFile !== true || node.nodeType !== 'cm:content' || node.content?.mimeType !== 'application/pdf') continue
    let result, envelope
    try {
      envelope = parseAssignments(node.properties?.['gd:asignaciones'], id)
      const own = envelope.dispatches.some(d => d.recipients.some(a => a.dependency === dependency)) ||
        envelope.reviewProcesses?.some(p => p.dependency === dependency) || envelope.closureProcesses?.some(p => p.dependency === dependency) ||
        envelope.closureEvidence?.classifications?.some(c => c.dependency === dependency)
      // Unclassified received documents remain visible as indeterminate. Bare emitted
      // originals without an intervention are not candidates just because of their folder.
      if (!own && !memberOf.has(folders.porAtender) && !memberOf.has(folders.porConocimiento) && !memberOf.has(folders.cerrados)) continue
      result = await evaluate(id, session)
      // The list metadata and the protected evaluation must describe the same
      // snapshot. A successful evaluation cannot certify older responsibilities.
      if (result.sourcePropertiesHash !== evidenceHash(node.properties || {})) fail('CLOSURE_STALE_EVALUATION', 409)
    } catch (e) {
      result = { evaluation: { documentId: id, scope: { type: 'dependency', dependency }, preliminaryCompliance: 'INDETERMINATE',
        blockingReasons: [/^[A-Z_]+$/.test(e.message) ? e.message : 'CLOSURE_EVALUATION_UNAVAILABLE'], summary: null },
        closed: false, canClose: false, writesEnabled: false, evaluationFailed: true }
    }
    const value = result.evaluation
    const trace = envelope ? documentTimeline(envelope, result) : []
    const assignments = interventionAssignments(envelope, dependency)
    // Expose the evaluated summary without the raw envelope or other actors' intent payloads.
    const properties = { ...node.properties }
    delete properties['gd:asignaciones']
    documents.push({ ...node, properties, closure: { ...result, category: closureCategory(result), key: `${id}:${dependency}`, dependency,
      documentTimeline: trace,
      assignments,
      responsibleUserIds: [...new Set(assignments.map(a => a.userId))],
      // This metadata snapshot is for display only; actions must obtain a fresh evaluation.
      compliance: value.preliminaryCompliance } })
  }
  const complete = !documentErrors.length && documents.every(d => !d.closure.evaluationFailed)
  return { source: 'alfresco', semantics: 'dependency-closure-interventions', dependency, documents, documentErrors,
    complete, coverage: { complete, scope: 'configured-institutional-trays' },
    counts: complete ? Object.fromEntries(['APTAS', 'PENDIENTES', 'CERRADAS'].map(c => [c, documents.filter(d => d.closure.category === c).length])) : null,
    observedAt: new Date().toISOString() }
}
