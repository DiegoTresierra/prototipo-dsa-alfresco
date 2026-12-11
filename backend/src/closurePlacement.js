import { evidenceHash } from './closureEvidenceContract.js'
import { assertClosureWritesEnabled } from './alfrescoClosureStore.js'
import { findInstitutionalReceipt } from './institutionalReceipt.js'

const core = '/alfresco/api/-default-/public/alfresco/versions/1'
const assocType = 'cm:contains'
const fail = (message, status = 409) => { throw Object.assign(new Error(message), { status }) }
const idPattern = /^[A-Za-z0-9-]{1,250}$/
const enc = encodeURIComponent
const statusKey = 'gd:estado'

export function closureFolders(settings, dependency) {
  const office = settings.officeInboxNodeIds?.[dependency.toUpperCase()]
  const { porAtender: source, cerrados: destination } = office || {}
  if (![source, destination].every(id => typeof id === 'string' && idPattern.test(id)) || source === destination ||
      Object.entries(settings.officeInboxNodeIds || {}).some(([name, folders]) => Object.entries(folders)
        .some(([key, id]) => [source, destination].includes(id) && (name.toLowerCase() !== dependency ||
          key !== (id === source ? 'porAtender' : 'cerrados'))))) {
    fail('CLOSURE_FOLDERS_NOT_CONFIGURED', 503)
  }
  return { source, destination }
}

export function createClosurePlacement(settings, fetchImpl) {
  async function request(path, authorization, method = 'GET', body) {
    if (method !== 'GET') assertClosureWritesEnabled(settings)
    let response
    try {
      response = await fetchImpl(settings.alfrescoTarget + core + path, {
        method, redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { Authorization: authorization, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
    } catch { fail(method === 'GET' ? 'CLOSURE_PLACEMENT_UNAVAILABLE' : 'CLOSURE_RESULT_UNCERTAIN', 502) }
    if (!response.ok) fail(method === 'GET' ? 'CLOSURE_PLACEMENT_UNAVAILABLE' : 'CLOSURE_RESULT_UNCERTAIN',
      response.status === 403 || method === 'GET' && response.status === 404 ? 403 : 502)
    return response
  }
  async function get(path, authorization) {
    const response = await request(path, authorization)
    try { return await response.json() } catch { fail('CLOSURE_PLACEMENT_UNAVAILABLE', 502) }
  }
  async function service() {
    const account = settings.distributionService
    if (!account?.username || !account.password) fail('CLOSURE_SERVICE_NOT_CONFIGURED', 503)
    const authorization = 'Basic ' + Buffer.from(account.username + ':' + account.password).toString('base64')
    const { entry } = await get('/people/-me-', authorization)
    if (entry?.id !== account.username || entry.enabled !== true || entry.capabilities?.isAdmin !== false) fail('CLOSURE_TECHNICAL_IDENTITY_NOT_VERIFIED', 403)
    return authorization
  }
  async function filingVisible(id, folder, session) {
    try {
      if ((await parents(id, session.authorization)).some(link => link.id === folder && link.type === assocType && !link.primary)) return true
    } catch (error) { if (error.status !== 403) throw error }
    return session.functionalRole === 'direccion' && Boolean(await findInstitutionalReceipt(settings, session, id, fetchImpl,
      { includeClosed: true, requiredFolder: folder }))
  }
  async function parents(id, authorization) {
    const links = [], unique = new Set()
    let skip = 0, total
    for (;;) {
      const { list } = await get('/nodes/' + enc(id) + '/parents?include=association&maxItems=100&skipCount=' + skip, authorization)
      const p = list?.pagination
      if (!Array.isArray(list?.entries) || list.entries.length > 100 || p?.skipCount !== skip || p.count !== list.entries.length ||
          !Number.isSafeInteger(p.totalItems) || p.totalItems < 0 || typeof p.hasMoreItems !== 'boolean' ||
          total !== undefined && total !== p.totalItems) fail('CLOSURE_PLACEMENT_UNAVAILABLE', 502)
      total = p.totalItems
      for (const { entry } of list.entries) {
        const association = entry?.association
        const key = JSON.stringify([entry?.id, association?.assocType])
        if (!idPattern.test(entry?.id || '') || typeof association?.assocType !== 'string' ||
            typeof association.isPrimary !== 'boolean' || unique.has(key)) fail('CLOSURE_PLACEMENT_UNAVAILABLE', 502)
        links.push({ id: entry.id, type: association.assocType, primary: association.isPrimary })
        unique.add(key)
      }
      skip += list.entries.length
      if (skip > 10000 || skip > total || p.hasMoreItems !== (skip < total) || p.hasMoreItems && !list.entries.length) fail('CLOSURE_PLACEMENT_UNAVAILABLE', 502)
      if (!p.hasMoreItems) return links.sort((a, b) => a.id.localeCompare(b.id) || a.type.localeCompare(b.type))
    }
  }
  async function snapshot(id, folders, authorization) {
    const { entry: node } = await get('/nodes/' + enc(id) + '?include=properties,aspectNames,permissions,allowableOperations', authorization)
    if (node?.id !== id || node.nodeType !== 'cm:content' || node.isFile !== true || node.content?.mimeType !== 'application/pdf' ||
        !node.permissions || !idPattern.test(node.parentId || '')) fail('CLOSURE_PLACEMENT_UNAVAILABLE', 502)
    const links = await parents(id, authorization)
    const primary = links.filter(link => link.primary)
    if (primary.length !== 1 || primary[0].id !== node.parentId || [folders.source, folders.destination].includes(node.parentId)) fail('CLOSURE_SECONDARY_RECEIPT_REQUIRED')
    const match = folder => links.some(link => link.id === folder && link.type === assocType && !link.primary)
    const remaining = links.filter(link => !(link.type === assocType && [folders.source, folders.destination].includes(link.id)))
    const stableProperties = { ...node.properties }
    delete stableProperties['gd:asignaciones']
    delete stableProperties[statusKey]
    // Repository audit fields may change when the preparation itself is stored.
    delete stableProperties['cm:modified']
    delete stableProperties['cm:modifier']
    const fingerprint = evidenceHash({ parentId: node.parentId, content: node.content, permissions: node.permissions,
      aspects: [...(node.aspectNames || [])].sort(), properties: stableProperties, associations: remaining })
    const state = node.properties?.[statusKey] ?? null
    if (state !== null && (typeof state !== 'string' || state.length > 250)) fail('CLOSURE_DOCUMENT_STATE_UNVERIFIED')
    return { node, remaining, fingerprint, state, inSource: match(folders.source), inDestination: match(folders.destination) }
  }
  function assertBaseline(current, placement) {
    if (current.fingerprint !== placement.fingerprint || current.state !== placement.originalState) fail('CLOSURE_PLACEMENT_CHANGED')
  }
  return {
    async prepare(id, dependency, envelope, session) {
      const folders = closureFolders(settings, dependency)
      const authorization = await service()
      // Attest that both configured targets exist before putting a preparation in the envelope.
      for (const folder of [folders.source, folders.destination]) {
        const { entry } = await get('/nodes/' + enc(folder) + '?include=allowableOperations', authorization)
        if (entry?.id !== folder || entry.isFolder !== true || entry.nodeType !== 'cm:folder') fail('CLOSURE_FOLDERS_NOT_CONFIGURED', 503)
      }
      const state = await snapshot(id, folders, authorization)
      if (!state.inSource || state.inDestination || !await filingVisible(id, folders.source, session)) fail('CLOSURE_SECONDARY_RECEIPT_REQUIRED')
      const own = settings.officeInboxNodeIds[dependency.toUpperCase()]
      const foreignAssignment = envelope.dispatches.some(d => d.senderDependency !== dependency || d.recipients.some(a => a.dependency !== dependency))
      const sharedEvidence = ['reviewProcesses', 'reviewOperations', 'closureProcesses', 'closureOperations'].some(
        key => envelope[key]?.some(item => item.dependency !== dependency)) ||
        envelope.responses?.some(item => item.emitterDependency !== dependency) ||
        Object.values(envelope.closureEvidence || {}).some(items => Array.isArray(items) && items.some(item => item.dependency !== dependency))
      const exclusive = String(state.node.properties?.['gd:dependenciaOrigen'] || '').toLowerCase() === dependency &&
        state.remaining.every(link => Object.values(own).includes(link.id)) && !foreignAssignment && !sharedEvidence
      const updateState = Boolean(exclusive)
      if (updateState && !['POR_ATENDER', 'ATENDIDO'].includes(state.state)) fail('CLOSURE_DOCUMENT_STATE_UNVERIFIED')
      return { ...folders, fingerprint: state.fingerprint, originalState: state.state, updateState }
    },
    async apply(id, dependency, placement, raw, session) {
      const folders = closureFolders(settings, dependency)
      if (folders.source !== placement.source || folders.destination !== placement.destination) fail('CLOSURE_PLACEMENT_CHANGED')
      const authorization = await service()
      const read = async () => {
        const current = await snapshot(id, folders, authorization)
        assertBaseline(current, placement)
        if (current.node.properties?.['gd:asignaciones'] !== raw) fail('CLOSURE_EXTERNAL_MODIFICATION')
        return current
      }
      let current = await read()
      if (!current.inDestination) {
        if (!current.inSource) fail('CLOSURE_PLACEMENT_CHANGED')
        try { await request('/nodes/' + enc(folders.destination) + '/secondary-children', authorization, 'POST', { childId: id, assocType }) }
        catch { /* A lost acknowledgement is resolved only from the observed association. */ }
        current = await read()
        if (!current.inDestination) fail('CLOSURE_RESULT_UNCERTAIN', 502)
      }
      // Confirm the actor can see the remaining institutional filing before dropping reception.
      if (!await filingVisible(id, folders.destination, session)) fail('CLOSURE_DESTINATION_NOT_VISIBLE', 403)
      if (current.inSource) {
        try {
          await request('/nodes/' + enc(folders.source) + '/secondary-children/' + enc(id) + '?assocType=cm%3Acontains', authorization, 'DELETE')
        } catch { /* The only valid success is a verified removal. */ }
        current = await read()
        if (current.inSource || !current.inDestination) fail('CLOSURE_RESULT_UNCERTAIN', 502)
      }
      return placement.updateState ? { [statusKey]: 'ATENDIDO' } : {}
    },
    async verify(id, placement, session, { verifyBaseline = false } = {}) {
      const current = await snapshot(id, placement, await service())
      if (!current.inDestination || current.inSource || placement.updateState && current.state !== 'ATENDIDO') return false
      if (verifyBaseline && (current.fingerprint !== placement.fingerprint ||
          !placement.updateState && current.state !== placement.originalState)) return false
      return filingVisible(id, placement.destination, session)
    },
  }
}
