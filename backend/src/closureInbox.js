import { listInstitutionalReceipts } from './institutionalReceipt.js'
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
  const scope = closure.evaluation?.scope?.dependency
  const events = envelope.history.filter(event => {
    if (!event.responseDocumentId || !scope) return true
    const dependency = dispatches.get(event.dispatchId)?.senderDependency || responses.get(event.responseDocumentId)?.emitterDependency
    return scope === dependency || envelope.closureOperations?.some(op => op.phase === 'COMMITTED' &&
      op.dependency === dependency && op.finalResponse?.documentIds.includes(event.responseDocumentId))
  }).map(event => {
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
// Listing work for a director is independent of permission to commit a closure.
export function closureWork(envelope, dependency, category) {
  const assignments = (envelope?.dispatches || []).flatMap(d => d.recipients)
    .filter(a => a.dependency === dependency && a.status !== 'ANULADO')
  const submitted = new Set((envelope?.reviewProcesses || []).filter(p =>
    p.dependency === dependency && p.state === 'EN_REVISION_DIRECCION').map(p => p.assignmentId))
  const attended = assignments.filter(a => a.status === 'ATENDIDO').length
  const reviewing = assignments.filter(a => a.status !== 'ATENDIDO' && submitted.has(a.id)).length
  const total = assignments.length
  const stage = category === 'CERRADAS' ? 'closed'
    : total && attended + reviewing === total ? 'review' : 'waiting'
  return { stage, total, attended, reviewing, pending: total - attended - reviewing }
}

// Direct actor-ACL-filtered enumeration, never an indexed search or an Emitidos alias.
// evaluate is the SAME protected service used by the existing single-document GET.
export async function listClosureInbox(settings, session, evaluate, fetchImpl = globalThis.fetch, readReceipt, listReceipts = listInstitutionalReceipts) {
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
  const documents = [], documentErrors = []
  let readableFolders = 0
  foldersLoop: for (const folder of new Set([folders.porAtender, folders.porConocimiento, folders.emitidos, folders.cerrados].filter(v => typeof v === 'string' && v))) {
    // Alfresco's collection is not a snapshot. A concurrent filing can change
    // totalItems between offset pages and make a valid inbox look malformed.
    // Retry the full enumeration in that case; never return a partial page set.
    let folderIds
    for (let attempt = 0; attempt < 3 && !folderIds; attempt++) {
      let skip = 0, total, restart = false
      const ids = new Set()
      let overlap = false
      while (!restart) {
        let list
        try { list = (await get(`/nodes/${encodeURIComponent(folder)}/children?include=association,content&maxItems=100&skipCount=${skip}`)).list }
        catch (error) {
          if (skip || error.status !== 403) throw error
          documentErrors.push({ error: 'CLOSURE_INBOX_READ_DENIED' })
          continue foldersLoop
        }
        const p = list?.pagination
        // Filtered Alfresco collections may omit totals or count inaccessible items.
        // Follow hasMoreItems and advance by the number actually returned.
        if (!Array.isArray(list?.entries) || list.entries.length > 100 || typeof p?.hasMoreItems !== 'boolean' ||
            (p.skipCount != null && p.skipCount !== skip)) {
          documentErrors.push({ error: 'CLOSURE_INBOX_INVALID_PAGINATION' })
          continue foldersLoop
        }
        if (p.count != null && p.count !== list.entries.length) documentErrors.push({ error: 'CLOSURE_INBOX_INEXACT_COUNT' })
        const reported = Number.isSafeInteger(p.totalItems) && p.totalItems >= 0 ? p.totalItems : undefined
        if (total !== undefined && reported !== undefined && total !== reported && attempt < 2) { restart = true; break }
        if (reported !== undefined) total = reported
        const previousSize = ids.size
        for (const { entry } of list.entries) {
          if (!entry?.id || typeof entry.id !== 'string' || !entry.association?.assocType) fail('CLOSURE_INBOX_INVALID_RESPONSE')
          if (entry.association.assocType !== 'cm:contains') continue
          if (ids.has(entry.id)) overlap = true
          ids.add(entry.id)
        }
        if (overlap) {
          if (attempt === 2) fail('CLOSURE_INBOX_INVALID_PAGINATION', 503)
          restart = true
          break
        }
        skip += list.entries.length
        if (p.hasMoreItems && (ids.size === previousSize || skip >= 10000)) {
          restart = true
          break
        }
        if (!p.hasMoreItems) {
          if (total !== undefined && total !== skip || ids.size !== skip) {
            if (attempt < 2) { restart = true; break }
            documentErrors.push({ error: 'CLOSURE_INBOX_INEXACT_TOTAL' })
          }
          folderIds = ids
          break
        }
      }
    }
    if (!folderIds) {
      documentErrors.push({ error: 'CLOSURE_INBOX_INVALID_PAGINATION' })
      continue
    }
    readableFolders++
    for (const id of new Set(folderIds)) {
      if (!memberships.has(id)) memberships.set(id, new Set())
      memberships.get(id).add(folder)
    }
  }
  // A secondary filing can be absent from the director's children listing.
  // Discover it through the same scoped receipt reader used by Recibidos.
  const receiptIds = new Set()
  if (readReceipt) {
    try {
      for (const { id, folderId } of await listReceipts(settings, session, fetchImpl)) {
        if (!folderId || ![folders.porAtender, folders.cerrados].includes(folderId)) continue
        if (!memberships.has(id)) memberships.set(id, new Set())
        memberships.get(id).add(folderId)
        receiptIds.add(id)
      }
    } catch { documentErrors.push({ error: 'CLOSURE_RECEIPT_DISCOVERY_INCOMPLETE' }) }
  }
  if (!readableFolders && !memberships.size) {
    if (documentErrors.every(e => e.error === 'CLOSURE_INBOX_READ_DENIED')) fail('CLOSURE_INBOX_READ_DENIED', 403)
    fail('CLOSURE_INBOX_INVALID_PAGINATION', 503)
  }
  async function inspect([id, memberOf]) {
    let node
    try { node = (await get(`/nodes/${encodeURIComponent(id)}?include=properties,aspectNames`)).entry }
    catch (e) {
      if (e.status === 403 && readReceipt && (memberOf.has(folders.porAtender) || memberOf.has(folders.cerrados))) {
        try {
          const receipt = await readReceipt(id, session, { includeClosed: true })
          if (receipt && memberOf.has(receipt.folderId)) node = receipt.node
        } catch { /* Report partial coverage without disclosing denied metadata. */ }
      }
      if (!node) { documentErrors.push({ documentId: id, error: e.message }); return }
    }
    if (receiptIds.has(id) && !node?.properties?.['gd:asignaciones']) {
      try {
        const receipt = await readReceipt(id, session, { includeClosed: true })
        if (receipt?.node?.id === id && memberOf.has(receipt.folderId)) node = receipt.node
      } catch { documentErrors.push({ documentId: id, error: 'CLOSURE_RECEIPT_UNAVAILABLE' }) }
    }
    if (node?.id !== id) fail('CLOSURE_INBOX_INVALID_RESPONSE')
    if (node.isFile !== true || node.nodeType !== 'cm:content' || node.content?.mimeType !== 'application/pdf') return
    let result, envelope
    try {
      envelope = parseAssignments(node.properties?.['gd:asignaciones'], id)
      const own = envelope.dispatches.some(d => d.recipients.some(a => a.dependency === dependency)) ||
        envelope.reviewProcesses?.some(p => p.dependency === dependency) || envelope.closureProcesses?.some(p => p.dependency === dependency) ||
        envelope.closureEvidence?.classifications?.some(c => c.dependency === dependency)
      // Unclassified received documents remain visible as indeterminate. Bare emitted
      // originals without an intervention are not candidates just because of their folder.
      if (!own && !memberOf.has(folders.porAtender) && !memberOf.has(folders.porConocimiento) && !memberOf.has(folders.cerrados)) return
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
    const category = closureCategory(result)
    const work = closureWork(envelope, dependency, category)
    documents.push({ ...node, properties, closure: { ...result, category, work, key: `${id}:${dependency}`, dependency,
      documentTimeline: trace,
      assignments,
      responsibleUserIds: [...new Set(assignments.filter(a => a.status !== 'ANULADO').map(a => a.userId))],
      // This metadata snapshot is for display only; actions must obtain a fresh evaluation.
      compliance: value.preliminaryCompliance } })
  }
  const entries = [...memberships]
  for (let index = 0; index < entries.length; index += 4) {
    await Promise.all(entries.slice(index, index + 4).map(inspect))
  }
  const order = new Map(entries.map(([id], i) => [id, i]))
  documents.sort((a, b) => order.get(a.id) - order.get(b.id))
  const complete = !documentErrors.length && documents.every(d => !d.closure.evaluationFailed)
  return { source: 'alfresco', semantics: 'dependency-closure-interventions', dependency, documents, documentErrors,
    complete, coverage: { complete, scope: 'configured-institutional-trays' },
    counts: complete ? Object.fromEntries(['APTAS', 'PENDIENTES', 'CERRADAS'].map(c => [c, documents.filter(d => d.closure.category === c).length])) : null,
    observedAt: new Date().toISOString() }
}
