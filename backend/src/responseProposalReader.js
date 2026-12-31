import { parseAssignments } from './alfrescoDispatchRepository.js'
import { proposalMetadataHash, verifyProposalPdf } from './responseReview.js'

const core = '/alfresco/api/-default-/public/alfresco/versions/1'
const fail = (code, status = 502) => { throw Object.assign(new Error(code), { status }) }
function proposalActions(p, session) {
  if (p.dependency !== session.dependency?.toLowerCase()) return []
  const actor = session.alfresco?.id || session.user?.id
  if (p.authorUserId === actor && p.authorRole === session.functionalRole) {
    if (p.state === 'BORRADOR') return ['REVISE', 'SUBMIT']
    if (p.state === 'OBSERVADA') return ['REVISE']
    return []
  }
  const routed = p.events.filter(event => ['SUBMIT', 'ELEVATE'].includes(event.action) &&
    event.review?.snapshot.versionId === p.snapshot.versionId).at(-1)?.review?.recipient
  if (routed?.userId !== actor || routed?.functionalRole !== session.functionalRole) return []
  if (p.state === 'EN_REVISION_JEFATURA' && session.functionalRole === 'jefe-unidad') return ['OBSERVE', 'ELEVATE']
  if (p.state === 'EN_REVISION_DIRECCION' && session.functionalRole === 'direccion') return ['RETURN', 'APPROVE']
  return []
}

export function createResponseProposalReader(settings, fetchImpl = (...args) => globalThis.fetch(...args), readInstitutionalReceipt) {
  async function get(path, session, binary = false) {
    const r = await fetchImpl(settings.alfrescoTarget + core + path, { method: 'GET', redirect: 'error',
      signal: AbortSignal.timeout(15000), headers: { Authorization: session.authorization, Accept: binary ? 'application/pdf' : 'application/json' } })
    if (!r.ok) fail(r.status === 403 || r.status === 404 ? 'PROPOSAL_INACCESSIBLE' : 'PROPOSAL_READ_FAILED', r.status === 403 || r.status === 404 ? 403 : 502)
    if (!binary) return r.json()
    // Bound downloads even when Content-Length is missing or inaccurate.
    const chunks = []; let length = 0
    for await (const chunk of r.body) {
      length += chunk.length
      if (length > 25 * 1024 * 1024) fail('PROPOSAL_INVALID_VERSION', 422)
      chunks.push(Buffer.from(chunk))
    }
    return Buffer.concat(chunks)
  }
  async function entries(path, session) {
    let skip = 0; const all = []
    for (;;) {
      const { list } = await get(`${path}${path.includes('?') ? '&' : '?'}maxItems=100&skipCount=${skip}`, session)
      if (!Array.isArray(list?.entries) || typeof list.pagination?.hasMoreItems !== 'boolean' || list.pagination.skipCount !== skip) fail('PROPOSAL_INCONSISTENT', 409)
      all.push(...list.entries.map(({ entry }) => entry)); skip += list.entries.length
      if (skip > 10000 || list.pagination.hasMoreItems && !list.entries.length) fail('PROPOSAL_INCONSISTENT', 409)
      if (!list.pagination.hasMoreItems) return all
    }
  }
  async function processes(documentId, session) {
    let entry
    try { ({ entry } = await get(`/nodes/${encodeURIComponent(documentId)}?include=properties`, session)) } catch (error) {
      if (error.message !== 'PROPOSAL_INACCESSIBLE') throw error
      entry = (await readInstitutionalReceipt?.(documentId, session, { includeClosed: true }))?.node
      if (!entry) throw error
    }
    if (entry?.id !== documentId || !entry.isFile) fail('PROPOSAL_INCONSISTENT', 409)
    const envelope = parseAssignments(entry.properties?.['gd:asignaciones'], documentId)
    const operations = envelope.reviewOperations || []
    return { pending: operations.some(o => o.dependency === session.dependency?.toLowerCase() && o.phase !== 'COMMITTED'),
      items: (envelope.reviewProcesses || []).map((p) => ({ ...p,
        hasOfficialDocument: envelope.dispatches.some(d => d.recipients.some(a => a.id === p.assignmentId &&
          a.responses?.some(r => !r.supersededBy && r.contentSha256 === p.snapshot.contentSha256))),
        pendingOperation: operations.find((o) => o.processId === p.id && o.phase !== 'COMMITTED') || null })) }
  }
  async function participant(p, session) {
    if (p.dependency !== session.dependency?.toLowerCase()) return false
    const actor = session.alfresco?.id
    if (!actor) return false
    if (actor === p.authorUserId && session.functionalRole === p.authorRole) return true
    const stage = { 'jefe-unidad': 'jefatura', direccion: 'direccion' }[session.functionalRole]
    const provider = settings.organizationalHierarchyProvider
    if (!stage || !p.events.some(event => event.review?.recipient?.userId === actor &&
      event.review.recipient.functionalRole === session.functionalRole)) return false
    if (typeof provider?.resolveReviewers !== 'function') fail('PROPOSAL_READ_FAILED')
    const current = await provider.resolveReviewers({ processId: p.id, documentId: p.originalDocumentId,
      authorUserId: p.authorUserId, authorRole: p.authorRole, dependency: p.dependency, stage })
    return current?.verified === true && current.reviewers?.length === 1 && current.reviewers[0]?.userId === actor
  }
  async function inspect(p, documentId, session, versionId = p.snapshot.versionId) {
    const path = `/nodes/${encodeURIComponent(p.proposalDocumentId)}`
    const { entry: node } = await get(path + '?include=properties', session)
    if (node?.id !== p.proposalDocumentId || node.nodeType !== 'cm:content' || !node.isFile || node.content?.mimeType !== 'application/pdf') fail('PROPOSAL_INCONSISTENT', 409)
    if (!node.aspectNames?.includes('cm:versionable') || node.properties?.['cm:versionLabel'] !== p.snapshot.versionId || proposalMetadataHash(node) !== p.snapshot.metadataSha256) fail('PROPOSAL_INCONSISTENT', 409)
    const targetPath = path + "/targets?where=(assocType='cm:references')&include=association"
    const targetMatches = targets => targets.some(e => e?.id === documentId && e.association?.assocType === 'cm:references')
    const observed = await entries(targetPath, session).catch(error => {
      if (error.message !== 'PROPOSAL_INACCESSIBLE' || !readInstitutionalReceipt) throw error
      return []
    })
    if (!targetMatches(observed)) {
      const receipt = await readInstitutionalReceipt?.(documentId, session, { includeClosed: true })
      if (!receipt || !targetMatches(await entries(targetPath, receipt))) fail('PROPOSAL_INCONSISTENT', 409)
    }
    const snapshots = p.events.filter((e) => e.snapshot).map((e) => e.snapshot)
    const snapshot = snapshots.find((s) => s.versionId === versionId)
    if (!snapshot) fail('PROPOSAL_INVALID_VERSION', 422)
    const versions = await entries(path + '/versions', session)
    if (!versions.some((v) => v?.id === versionId)) fail('PROPOSAL_INVALID_VERSION', 422)
    const { entry: version } = await get(path + `/versions/${encodeURIComponent(versionId)}?include=properties`, session)
    if (version?.id !== versionId || !version.isFile || version.content?.mimeType !== 'application/pdf') fail('PROPOSAL_INVALID_VERSION', 422)
    // Without version-specific metadata the approval snapshot cannot be attested.
    if (!version.properties || proposalMetadataHash(version) !== snapshot.metadataSha256) fail('PROPOSAL_INCONSISTENT', 409)
    const bytes = await get(path + `/versions/${encodeURIComponent(versionId)}/content`, session, true)
    verifyProposalPdf(bytes, snapshot.contentSha256)
    return { bytes, metadata: { processId: p.id, proposalDocumentId: node.id, state: p.state, revision: p.revision,
      dependency: p.dependency.toUpperCase(), versionId, title: version.properties['cm:title'] || version.name,
      description: version.properties['cm:description'] || '', versions: [...new Set(snapshots.map((s) => s.versionId))],
      contentSha256: snapshot.contentSha256, status: 'AVAILABLE' } }
  }
  return {
    async hasReviewAccess(documentId, session, { readableNode, processId } = {}) {
      const { items } = readableNode ? { items: parseAssignments(readableNode.properties?.['gd:asignaciones'], documentId).reviewProcesses || [] }
        : await processes(documentId, session)
      for (const p of items) {
        if (processId && p.id !== processId) continue
        if ((!readableNode || proposalActions(p, session).some(action => ['OBSERVE', 'ELEVATE', 'RETURN', 'APPROVE'].includes(action))) && await participant(p, session)) return true
      }
      return false
    },
    async approvedMessage(process, session) {
      return (await inspect(process, process.originalDocumentId, session, process.snapshot.versionId)).metadata.description
    },
    async verifyVersion(process, versionId, session) {
      return (await inspect(process, process.originalDocumentId, session, versionId)).bytes
    },
    async list(documentId, session, { writesEnabled = false, routedOnly = false } = {}) {
      const result = []
      const { pending, items } = await processes(documentId, session)
      for (const p of items) {
        try {
          if (session.dependency && p.dependency !== session.dependency.toLowerCase()) continue
          if (routedOnly && !await participant(p, session)) continue
          const pendingEmission = p.pendingOperation?.action === 'EMIT' && p.state === 'APROBADA' &&
            p.pendingOperation.actorUserId === session.alfresco?.id && session.authorizationStatus === 'active' &&
            session.functionalRole === 'direccion' && session.capabilities?.includes('documents:write') &&
            await participant(p, session)
          if (p.pendingOperation && !pendingEmission) {
            result.push({ status: 'UNAVAILABLE' })
            continue
          }
          const verified = await inspect(p, documentId, session)
          const offeredActions = writesEnabled ? proposalActions(p, session) : []
          const elevated = p.events.findLast(e => e.action === 'ELEVATE' && e.review?.snapshot.versionId === p.snapshot.versionId)
          result.push({ ...verified.metadata, ...(elevated ? { headComment: elevated.reason, internalMessage: elevated.review.hideMessage === true } : {}), assignmentId: p.assignmentId, hasOfficialDocument: p.hasOfficialDocument, authorUserId: p.authorUserId,
            actions: offeredActions.length && await participant(p, session) ? offeredActions : [],
            observation: p.state === 'OBSERVADA' ? p.events.at(-1)?.reason || '' : '',
            ...(p.state === 'APROBADA' ? { approval: p.approval } : {}),
            ...(pendingEmission ? { pendingEmission: {
              processId: p.id, requestKey: p.pendingOperation.requestKey, expectedRevision: p.pendingOperation.expectedRevision,
              expectedVersionId: p.snapshot.versionId, ...p.pendingOperation.emissionOptions,
            } } : {}),
          })
        }
        catch (error) {
          // Do not leak node IDs, process IDs, authors, counts of versions or metadata on denial.
          const status = error.message === 'PROPOSAL_INACCESSIBLE' ? 'INACCESSIBLE'
            : error.message === 'PROPOSAL_INVALID_VERSION' ? 'INVALID_VERSION'
              : ['PROPOSAL_INCONSISTENT', 'PROPOSAL_CONTENT_CHANGED'].includes(error.message) ? 'INCONSISTENT' : 'UNAVAILABLE'
          result.push({ status })
        }
      }
      return { proposals: result, persistence: 'alfresco', writesEnabled, ...(pending ? { reconciliationPending: true } : {}) }
    },
    async content(documentId, processId, versionId, session) {
      const p = (await processes(documentId, session)).items.find((p) => p.id === processId)
      if (!p || session.dependency && p.dependency !== session.dependency.toLowerCase()) fail('PROPOSAL_INACCESSIBLE', 403)
      if (p.pendingOperation) fail('PROPOSAL_RECONCILIATION_REQUIRED', 409)
      return (await inspect(p, documentId, session, versionId)).bytes
    },
  }
}
