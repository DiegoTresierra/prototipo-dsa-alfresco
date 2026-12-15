import { officeKey } from './officeScope.js'
import { evidenceHash } from './closureEvidenceContract.js'
import { closureOperationId, closureIntentHash } from './ordinaryClosureContract.js'

const instances = new WeakMap()
const core = '/alfresco/api/-default-/public/alfresco/versions/1'
const maxBytes = 16384
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const identifier = value => typeof value === 'string' && /^[a-zA-Z0-9-]{1,250}$/.test(value)
const time = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value
const text = (value, limit) => typeof value === 'string' && value.trim().length > 0 && value.length <= limit
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
const fail = (message, status = 503) => { throw Object.assign(new Error(message), { status }) }
const nameFor = (id, dependency, slot) => 'gd-closure-' + evidenceHash([id, dependency]) + '-' + slot + '.json'
const prepareFields = ['schemaVersion', 'state', 'documentId', 'dependency', 'actorUserId', 'requestKey', 'reason',
  'at', 'expectedEnvelopeRevision', 'operationId', 'payloadHash', 'sourceHash', 'evaluationHash']
const resultFields = ['schemaVersion', 'state', 'at', 'preparationHash', 'evidence']
const abortCodes = ['CLOSURE_STALE_REVISION', 'CLOSURE_STALE_EVALUATION', 'CLOSURE_REQUIREMENTS_NOT_MET']

function validatePrepared(record, id, dependency) {
  if (!exact(record, prepareFields) || record.schemaVersion !== 1 || record.state !== 'PREPARED' ||
      record.documentId !== id || record.dependency !== dependency || !text(record.actorUserId, 250) ||
      !text(record.requestKey, 250) || !text(record.reason, 2000) || !time(record.at) ||
      !Number.isSafeInteger(record.expectedEnvelopeRevision) || record.expectedEnvelopeRevision < 0 ||
      !hash(record.sourceHash) || !hash(record.evaluationHash) ||
      record.operationId !== closureOperationId(id, record.actorUserId, record.requestKey) ||
      record.payloadHash !== closureIntentHash(record)) fail('CLOSURE_REGISTER_INVALID', 409)
}
function validateOutcome(record, prepared) {
  if (!prepared || !exact(record, resultFields) || record.schemaVersion !== 1 ||
      !time(record.at) || record.at < prepared.at || record.preparationHash !== evidenceHash(prepared) ||
      (record.state === 'COMMITTED' ? record.evidence !== prepared.evaluationHash :
        record.state !== 'ABORTED' || !abortCodes.includes(record.evidence))) fail('CLOSURE_REGISTER_INVALID', 409)
}

export function independentClosureRepository(settings, fetchImpl = (...args) => globalThis.fetch(...args)) {
  if (!settings.documentClosure?.independentFolderId) return null
  if (!instances.has(settings)) instances.set(settings, createRepository(settings, fetchImpl))
  return instances.get(settings)
}

function createRepository(settings, fetchImpl) {
  const folderId = settings.documentClosure.independentFolderId
  const reservedFolders = Object.values(settings.officeInboxNodeIds || {}).flatMap(office => Object.values(office))
  reservedFolders.push(settings.hierarchyService?.containerNodeId, settings.hierarchyService?.auditContainerNodeId)
  const unsettled = new Map()
  const folder = '/nodes/' + encodeURIComponent(folderId)
  const credentials = settings.distributionService
  async function request(path, options = {}) {
    if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(folderId) ||
        reservedFolders.some(id => typeof id === 'string' && id.toLowerCase() === folderId.toLowerCase()) || !credentials?.username || !credentials.password) fail('CLOSURE_REGISTER_CONFIGURATION_REQUIRED')
    let response
    try {
      response = await fetchImpl(settings.alfrescoTarget + core + path, {
        method: options.body ? 'POST' : 'GET', redirect: 'error',
        signal: AbortSignal.timeout(15000), body: options.body,
        headers: { Authorization: 'Basic ' + Buffer.from(credentials.username + ':' + credentials.password).toString('base64') },
      })
    } catch { fail(options.body ? 'CLOSURE_RESULT_UNCERTAIN' : 'CLOSURE_REGISTER_UNAVAILABLE', 502) }
    return response
  }
  async function json(response) {
    try { return await response.json() } catch { fail('CLOSURE_REGISTER_INVALID', 502) }
  }
  async function verifyFolder() {
    const response = await request(folder + '?include=allowableOperations')
    if (!response.ok) fail('CLOSURE_REGISTER_UNAVAILABLE')
    const { entry } = await json(response)
    if (entry?.id !== folderId || entry.isFolder !== true || entry.nodeType !== 'cm:folder') fail('CLOSURE_REGISTER_INVALID')
    return entry
  }
  async function readSlot(id, dependency, slot) {
    const name = nameFor(id, dependency, slot)
    const found = await request(folder + '?' + new URLSearchParams({ relativePath: name }))
    if (found.status === 404) return null
    if (!found.ok) fail('CLOSURE_REGISTER_UNAVAILABLE')
    const { entry } = await json(found)
    return readEntry(entry, name)
  }
  async function readEntry(entry, name) {
    if (!identifier(entry?.id) || entry.parentId !== folderId || entry.name !== name ||
        entry.nodeType !== 'cm:content' || entry.isFile !== true) fail('CLOSURE_REGISTER_INVALID', 409)
    const content = await request('/nodes/' + encodeURIComponent(entry.id) + '/content')
    if (!content.ok || !content.body) fail('CLOSURE_REGISTER_UNAVAILABLE')
    let length = 0
    const chunks = []
    for await (const chunk of content.body) {
      length += chunk.length
      if (length > maxBytes) fail('CLOSURE_REGISTER_INVALID', 409)
      chunks.push(Buffer.from(chunk))
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { fail('CLOSURE_REGISTER_INVALID', 409) }
  }
  async function read(id, dependency) {
    if (!identifier(id) || !officeKey(dependency)) fail('CLOSURE_REGISTER_SCOPE_INVALID', 400)
    await verifyFolder()
    // Read the outcome first: an outcome can only be published after a verified preparation.
    const outcome = await readSlot(id, dependency, 'outcome')
    const prepared = await readSlot(id, dependency, 'prepared')
    return classify(id, dependency, prepared, outcome)
  }
  function classify(id, dependency, prepared, outcome) {
    if (prepared) validatePrepared(prepared, id, dependency)
    if (outcome) validateOutcome(outcome, prepared)
    const observed = { prepared, outcome }
    for (const slot of ['prepared', 'outcome']) {
      if (observed[slot]) unsettled.delete(nameFor(id, dependency, slot))
    }
    const uncertain = ['prepared', 'outcome'].some(slot => unsettled.has(nameFor(id, dependency, slot)))
    return { ...observed, state: outcome?.state || (uncertain ? 'UNCERTAIN' : prepared ? 'PREPARED' : 'NO_RECORD_OBSERVED') }
  }
  async function create(id, dependency, slot, value, enableWrite) {
    // Defense at the transport boundary in addition to the route and engine checks.
    if (!new URL(settings.alfrescoTarget).hostname.endsWith('.invalid')) fail('CLOSURE_REAL_READINESS_BLOCKED')
    enableWrite(settings)
    const name = nameFor(id, dependency, slot)
    if (unsettled.has(name)) fail('CLOSURE_RESULT_UNCERTAIN', 502)
    const serialized = JSON.stringify(value)
    if (Buffer.byteLength(serialized) > maxBytes) fail('CLOSURE_REGISTER_SIZE_LIMIT', 413)
    const container = await verifyFolder()
    const identity = await request('/people/-me-')
    const person = identity.ok ? (await json(identity)).entry : null
    if (person?.id !== credentials.username || person.enabled !== true || person.capabilities?.isAdmin !== false ||
        !container.allowableOperations?.includes('create')) fail('CLOSURE_REGISTER_WRITE_DENIED', 403)
    const body = new FormData()
    body.set('filedata', new Blob([serialized], { type: 'application/json' }), name)
    body.set('name', name)
    body.set('nodeType', 'cm:content')
    body.set('autoRename', 'false')
    unsettled.set(name, true)
    let response
    try { response = await request(folder + '/children?autoRename=false', { body }) }
    catch { /* The same lookup is used when the HTTP response is lost. */ }
    const current = await read(id, dependency).catch(() => fail('CLOSURE_RESULT_UNCERTAIN', 502))
    if (!current[slot]) {
      if ([401, 403].includes(response?.status)) fail('CLOSURE_REGISTER_WRITE_DENIED', 403)
      fail('CLOSURE_RESULT_UNCERTAIN', 502)
    }
    if (slot === 'prepared' && !response?.ok && response?.status !== 409) fail('CLOSURE_RESULT_UNCERTAIN', 502)
    return current
  }
  async function listStates(ids, dependency) {
    if (!officeKey(dependency) || ids.some(id => !identifier(id))) fail('CLOSURE_REGISTER_SCOPE_INVALID', 400)
    if (!ids.length) return new Map()
    await verifyFolder()
    const names = new Set(ids.flatMap(id => ['prepared', 'outcome'].map(slot => nameFor(id, dependency, slot))))
    const entries = new Map()
    let skipCount = 0, totalItems
    for (;;) {
      const response = await request(folder + '/children?' + new URLSearchParams({ maxItems: '100', skipCount: String(skipCount) }))
      if (!response.ok) fail('CLOSURE_REGISTER_UNAVAILABLE')
      const { list } = await json(response)
      const page = list?.pagination
      if (!Array.isArray(list?.entries) || list.entries.length > 100 || page?.skipCount !== skipCount || page.count !== list.entries.length ||
          !Number.isSafeInteger(page.totalItems) || page.totalItems < 0 || typeof page.hasMoreItems !== 'boolean' ||
          totalItems !== undefined && page.totalItems !== totalItems) fail('CLOSURE_REGISTER_INVALID')
      totalItems = page.totalItems
      for (const { entry } of list.entries) {
        if (!identifier(entry?.id) || typeof entry.name !== 'string') fail('CLOSURE_REGISTER_INVALID')
        if (!names.has(entry.name)) continue
        if (entries.has(entry.name)) fail('CLOSURE_REGISTER_INVALID')
        entries.set(entry.name, entry)
      }
      skipCount += list.entries.length
      if (skipCount > 50000 || page.hasMoreItems !== (skipCount < totalItems) || skipCount > totalItems ||
          page.hasMoreItems && !list.entries.length) fail('CLOSURE_REGISTER_INVALID')
      if (!page.hasMoreItems) break
    }
    const states = new Map()
    for (const id of ids) {
      const content = async slot => {
        const name = nameFor(id, dependency, slot)
        return entries.has(name) ? readEntry(entries.get(name), name) : null
      }
      try { states.set(id, classify(id, dependency, await content('prepared'), await content('outcome')).state) }
      catch { states.set(id, 'UNCERTAIN') }
    }
    return states
  }
  return {
    read, listStates,
    prepare(record, enableWrite) {
      validatePrepared(record, record.documentId, record.dependency)
      return create(record.documentId, record.dependency, 'prepared', record, enableWrite)
    },
    async finish(prepared, outcome, enableWrite) {
      validatePrepared(prepared, prepared.documentId, prepared.dependency)
      validateOutcome(outcome, prepared)
      const current = await read(prepared.documentId, prepared.dependency)
      if (!current.prepared || evidenceHash(current.prepared) !== outcome.preparationHash) fail('CLOSURE_REGISTER_INVALID', 409)
      if (current.outcome) return current
      if (current.state !== 'PREPARED') fail('CLOSURE_RESULT_UNCERTAIN', 502)
      return create(prepared.documentId, prepared.dependency, 'outcome', outcome, enableWrite)
    },
  }
}
