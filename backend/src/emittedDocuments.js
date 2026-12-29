import { officeCode } from './officeScope.js'
import { documentIdentity, dependencyForDocumentCode } from './documentIdentity.js'
import { decodeDispatchNode } from './alfrescoDispatchRepository.js'

const core = '/alfresco/api/-default-/public/alfresco/versions/1'
const fail = (code, status = 502) => Object.assign(new Error(code), { status })
const institution = (value) => officeCode(String(value || '').trim().toUpperCase()) ? String(value).trim().toUpperCase() : null

export function emittedOrigin(node, dependency, folderId) {
  // A secondary association, current user, creator or dispatcher never turns a
  // received document into an institutional original.
  const primary = node.parentId === folderId
  const p = node.properties || {}
  const declared = p['gd:dependenciaOrigen']
  const code = p['gd:codigoDocumental']
  const origin = declared ? institution(declared) : null
  const codeOrigin = typeof code === 'string' ? institution(dependencyForDocumentCode(code)) : null
  if (declared && !origin || code && !codeOrigin || origin && codeOrigin && origin !== codeOrigin) throw fail('EMITTED_ORIGIN_CONFLICT', 409)
  const declaredOrigin = origin || codeOrigin
  if (!declaredOrigin && !primary) return null
  const resolved = declaredOrigin || dependency
  if (resolved !== dependency) {
    if (primary) throw fail('EMITTED_ORIGIN_CONFLICT', 409)
    return null
  }
  return { dependency: resolved, evidence: origin ? 'gd:dependenciaOrigen' : codeOrigin ? 'gd:codigoDocumental' : 'institutional-primary-folder',
    declared: Boolean(origin || codeOrigin) }
}

export async function listInstitutionalEmitted(settings, session, fetchImpl = globalThis.fetch) {
  const dependency = institution(session?.dependency)
  if (session?.authorizationStatus !== 'active' || !['direccion', 'jefe-unidad', 'especialista'].includes(session.functionalRole) || !dependency ||
      !session.capabilities?.includes('documents:read') || !session.alfresco?.id || !session.authorization) throw fail('EMITTED_READ_NOT_ALLOWED', 403)
  const folderId = settings.officeInboxNodeIds?.[dependency]?.emitidos
  if (!folderId) throw fail('EMITTED_FOLDER_NOT_CONFIGURED', 503)
  const get = async (path) => {
    let r
    try { r = await fetchImpl(settings.alfrescoTarget + core + path, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { Accept: 'application/json', Authorization: session.authorization } }) }
    catch { throw fail('EMITTED_REPOSITORY_UNAVAILABLE') }
    if (!r.ok) throw fail('EMITTED_REPOSITORY_READ_REJECTED', r.status)
    try { return await r.json() } catch { throw fail('EMITTED_INVALID_RESPONSE') }
  }
  const root = (await get(`/nodes/${encodeURIComponent(folderId)}`))?.entry
  if (root?.id !== folderId || root.isFolder !== true) throw fail('EMITTED_FOLDER_INVALID')
  const documents = [], documentErrors = [], dispatchRecords = [], assignmentErrors = [], seen = new Set()
  let skip = 0, total
  for (;;) {
    const list = (await get(`/nodes/${encodeURIComponent(folderId)}/children?where=%28assocType%3D%27cm%3Acontains%27%29&include=association&maxItems=100&skipCount=${skip}`))?.list
    const paging = list?.pagination
    if (!Array.isArray(list?.entries) || list.entries.length > 100 || !Number.isSafeInteger(paging?.totalItems) || paging.totalItems < 0 ||
        paging.skipCount !== skip || paging.count !== list.entries.length || typeof paging.hasMoreItems !== 'boolean' || total !== undefined && total !== paging.totalItems) throw fail('EMITTED_INVALID_RESPONSE')
    total = paging.totalItems
    for (const { entry } of list.entries) {
      if (typeof entry?.id !== 'string' || !entry.id || entry.association?.assocType !== 'cm:contains') throw fail('EMITTED_INVALID_RESPONSE')
      if (seen.has(entry.id)) continue
      seen.add(entry.id)
      let node
      try {
        node = (await get(`/nodes/${encodeURIComponent(entry.id)}?include=properties,aspectNames`))?.entry
        if (node?.id !== entry.id) throw fail('EMITTED_INVALID_RESPONSE')
        if (!node.isFile) continue
        // Until unit competence is supplied by the institutional hierarchy, only
        // the actor's OWN originals are established for heads and specialists.
        // Folder ACL, a familiar UUID or organization.json cannot widen that scope.
        if (session.functionalRole !== 'direccion' && node.createdByUser?.id !== session.alfresco.id) continue
        const origin = emittedOrigin(node, dependency, folderId)
        if (!origin) continue
        const mime = node.content?.mimeType
        if (mime !== 'application/pdf' && !(String(node.name || '').toLowerCase().endsWith('.pdf') && (!mime || mime === 'application/octet-stream'))) continue
        const identity = documentIdentity(node, settings)
        const properties = { ...node.properties }
        const rawAssignments = properties['gd:asignaciones']
        delete properties['gd:asignaciones']
        delete properties['gd:responsablesActuales']
        delete properties['gd:dependenciasResponsablesActuales']
        const document = { ...node, properties, documentIdentity: identity, emittedOrigin: origin,
          contentWarning: node.content?.sizeInBytes === 0 ? 'EMPTY_PDF_CONTENT' : null }
        documents.push(document)
        if (rawAssignments !== undefined) {
          try {
            const { envelope } = decodeDispatchNode(node, node.id)
            if (session.functionalRole === 'direccion') {
              const filed = new Set(envelope.closureOperations?.filter(operation => operation.phase === 'COMMITTED' && operation.placement)
                .map(operation => operation.processId))
              const closedInterventions = (envelope.closureProcesses || []).filter(process => process.executionMode === 'ALFRESCO' && filed.has(process.id))
                .map(process => ({ dependency: process.dependency, at: process.at, actorUserId: process.authority.userId }))
              if (closedInterventions.length) document.closedInterventions = closedInterventions
            }
            const actor = session.alfresco.id
            const formalIssuer = identity.officialIssuer
            const attributableEmission = formalIssuer?.userId === actor ||
              session.functionalRole === 'direccion' && formalIssuer?.documentCode === dependency
            for (const record of envelope.dispatches) {
              const ownScope = record.senderDependency === dependency.toLowerCase() &&
                (session.functionalRole === 'direccion' || record.senderUserId === actor)
              if (ownScope || attributableEmission) dispatchRecords.push({ ...record, history: envelope.history, persistence: 'alfresco' })
            }
          } catch {
            assignmentErrors.push({ documentId: node.id, error: 'EMITTED_ASSIGNMENTS_UNVERIFIABLE' })
          }
        }
      } catch (error) {
        if (![403, 404, 409].includes(error.status)) throw error
        documentErrors.push({ documentId: entry.id, status: error.status, error: error.message })
      }
    }
    skip += list.entries.length
    if (skip > total || paging.hasMoreItems !== (skip < total) || (!list.entries.length && paging.hasMoreItems)) throw fail('EMITTED_INVALID_RESPONSE')
    if (!paging.hasMoreItems) break
  }
  return { dependency, folderId, documents, documentErrors, dispatchRecords, assignmentErrors, source: 'alfresco', semantics: 'institutional-originals',
    accessScope: session.functionalRole === 'direccion' ? 'dependency' : 'own',
    scopeNotice: session.functionalRole === 'direccion' ? null : 'UNIT_COMPETENCE_NOT_VERIFIED_OWN_ONLY',
    observedAt: new Date().toISOString() }
}
