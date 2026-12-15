import { assignmentProperty, decodeDispatchNode } from './alfrescoDispatchRepository.js'
import { officeContext } from './officeScope.js'
import { distributionReader } from './officeResources.js'
import { evidenceHash } from './closureEvidenceContract.js'
import { mapConcurrent } from './mapConcurrent.js'

function requireEvidence(value) {
  if (!value) throw Object.assign(new Error('HIERARCHY_DOCUMENT_COVERAGE_INCOMPLETE'), {
    code: 'HIERARCHY_DOCUMENT_COVERAGE_INCOMPLETE', status: 409,
  })
}

// Inventory every authorized documentary folder, including secondary filings.
// A query against an index, a partial listing or a role-filtered inbox is insufficient.
async function inventory(settings, get) {
  const roots = new Set(Object.values(settings.officeInboxNodeIds).flatMap(office => {
    requireEvidence(['emitidos', 'porAtender', 'porConocimiento', 'borradores', 'cerrados'].every(key => office[key]))
    return Object.values(office)
  }))
  for (const id of [...Object.values(settings.proposalFolderNodeIds), ...Object.values(settings.officialEmission.draftFolders),
    ...Object.values(settings.userInboxNodeIds || {})]) if (id) roots.add(id)
  requireEvidence(roots.size && [...roots].every(id => settings.documentWriteAcceptance.folderIds.has(id)))
  const documents = new Map()
  const memberships = []
  for (const id of roots) {
    const folder = (await get('/nodes/' + encodeURIComponent(id) + '?include=allowableOperations')).entry
    requireEvidence(folder?.id === id && folder.isFolder === true && folder.allowableOperations?.includes('updatePermissions'))
    const seen = new Set()
    let total
    for (;;) {
      const { list } = await get('/nodes/' + encodeURIComponent(id) +
        '/children?include=association,properties&maxItems=100&skipCount=' + seen.size)
      const page = list?.pagination
      requireEvidence(Array.isArray(list?.entries) && page?.skipCount === seen.size &&
        page.count === list.entries.length && Number.isSafeInteger(page.totalItems) &&
        (total === undefined || total === page.totalItems))
      total = page.totalItems
      for (const { entry } of list.entries) {
        requireEvidence(entry?.id && !seen.has(entry.id) && entry.association?.assocType === 'cm:contains' &&
          entry.isFile === true && entry.content?.mimeType)
        seen.add(entry.id)
        memberships.push([id, entry.id])
        if (entry.content.mimeType !== 'application/pdf') {
          requireEvidence(entry.properties && !Object.hasOwn(entry.properties, assignmentProperty))
          continue
        }
        if (!documents.has(entry.id)) documents.set(entry.id, new Set())
        documents.get(entry.id).add(id)
      }
      requireEvidence(seen.size <= total && page.hasMoreItems === (seen.size < total))
      if (!page.hasMoreItems) break
      requireEvidence(page.count > 0)
    }
  }
  const records = await mapConcurrent([...documents.keys()].sort(), 4, async id => {
    const node = (await get('/nodes/' + encodeURIComponent(id) + '?include=properties,aspectNames')).entry
    requireEvidence(node?.properties && Array.isArray(node.aspectNames) && node.parentId)
    const { raw, envelope } = decodeDispatchNode(node, id)
    return { id, raw, envelope, folders: [...documents.get(id)].sort(), parent: node.parentId }
  })
  for (const { envelope } of records) {
    for (const response of envelope.responses || []) requireEvidence(documents.has(response.documentId))
    for (const process of envelope.reviewProcesses || []) {
      if (process.emissionDocumentId) requireEvidence(documents.has(process.emissionDocumentId))
    }
  }
  return { records, digest: evidenceHash([memberships.sort(), records.map(r => [r.id, r.raw ?? null, r.parent])]) }
}

export function responsibilityReaders(settings, repository, fetchImpl = globalThis.fetch) {
  async function evaluate(input, role) {
    const dependency = input.dependency.toLowerCase()
    const office = dependency.toUpperCase()
    const catalog = officeContext()
    requireEvidence(catalog?.officeInboxNodeIds[office] && settings.dispatchPilot.writeProfile === 'continuous-emission' &&
      [...catalog.registry.values()].every(o => !o.oficinaActiva || catalog.officeInboxNodeIds[o.codigoOficina]))
    const get = distributionReader(settings, fetchImpl)
    const service = (await get('/people/-me-')).entry
    requireEvidence(service?.enabled === true && service.id === settings.distributionService.username &&
      service.capabilities?.isAdmin === false)
    const revision = await repository.getRevision()
    requireEvidence(revision === input.revision && /^[a-f0-9]{64}$/.test(revision))
    const unit = await repository.getUnit(input.unitId)
    const { assignments } = await repository.listAssignments({ includeInactive: true })
    const own = assignments.filter(a => a.userId === input.userId)
    requireEvidence(unit?.id === input.unitId && unit.status === 'ACTIVA' && unit.dependency.toUpperCase() === office &&
      own.some(a => a.unitId === unit.id && a.role === role && a.dependency.toUpperCase() === office) &&
      own.filter(a => a.status === 'ACTIVA').length <= 1 &&
      own.filter(a => a.status === 'ACTIVA').every(a => a.unitId === unit.id && a.role === role))
    const first = await inventory(settings, get)
    const last = await inventory(settings, get)
    requireEvidence(first.digest === last.digest && await repository.getRevision() === revision)
    return { first, last, dependency, revision, specialists: assignments.filter(a =>
      a.unitId === unit.id && a.status === 'ACTIVA' && a.role === 'especialista').map(a => a.userId) }
  }
  return {
    async readHeadEvaluation(input) {
      try {
        const { first, last, dependency, revision, specialists } = await evaluate(input, 'jefe-unidad')
        const scope = { unitId: input.unitId, headUserId: input.userId, dependency }
        const verified = { verified: true, source: 'alfresco', reference: first.digest }
        // The evaluator accepts a safe integer. Both reads compare the full SHA-256.
        const hierarchy = { ...verified, ...scope, reference: revision, complete: true,
          revision: Number.parseInt(revision.slice(0, 13), 16), specialistUserIds: specialists }
        return { scope, hierarchy, finalHierarchy: { ...hierarchy }, evaluatedAt: new Date().toISOString(),
          coverage: { ...verified, ...scope, complete: true, scopesComplete: true, method: 'DIRECT_CHILDREN_AND_RELATIONS',
            hierarchyRevision: hierarchy.revision, documentIds: first.records.map(r => r.id) },
          documents: first.records.map(({ id, raw, envelope, folders }, i) => ({
            documentId: id, rawAssignments: raw, currentAssignments: last.records[i].raw, expectedRevision: envelope.revision,
            originalRead: { ...verified, documentId: id }, institutionalScope: { ...verified, ...scope, documentId: id, folders },
          })) }
      } catch { return null }
    },
    async readSpecialistEvaluation(input) {
      try {
        const { last, dependency } = await evaluate(input, 'especialista')
        const pending = last.records.some(({ envelope: e }) =>
          e.dispatches.some(d => d.recipients.some(a => a.userId === input.userId &&
            (a.dependency !== dependency || a.functionalRole !== 'especialista' || a.status !== 'ATENDIDO' ||
             !e.history.some(h => h.action === 'ASSIGNMENT_ATTENDED' && h.actorUserId === a.userId &&
               h.assignmentIds.includes(a.id) && h.at === a.attendedAt)))) ||
          e.reviewProcesses?.some(p => p.authorUserId === input.userId && p.state !== 'EMITIDA') ||
          [...(e.reviewOperations || []), ...(e.closureOperations || [])].some(o => o.phase !== 'COMMITTED'))
        return { source: 'alfresco', verified: true, dependency, unitId: input.unitId, userId: input.userId,
          coverageComplete: true, relationshipsComplete: true, status: pending ? 'HAS_PENDING' : 'NO_PENDING' }
      } catch { return null }
    },
  }
}
