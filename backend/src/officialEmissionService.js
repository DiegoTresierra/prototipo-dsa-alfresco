import { institutionalAcknowledgements } from './institutionalPolicy.js'
import { officeCode } from './officeScope.js'
import { assertDescriptiveModel, descriptiveMetadata, emissionDate, verifyDescriptiveMetadata } from './emissionDescriptiveMetadata.js'
import fs from 'node:fs'
import { createAlfrescoNumberedIssuer, createInstitutionalEmissionReader, enumerateIssuedRecords, numberingSeriesKey, nextOfficialNumber } from './alfrescoNumbering.js'
import { decodeEmissionMetadata, encodeEmissionMetadata, assertEmissionModel, canonicalSequenceType, parseOfficialNumber, validOrganizationalSequence } from './officialEmissionContract.js'
import { numberingScope } from './numberingStore.js'
import { createDocumentQueue, documentMutationQueue } from './documentQueue.js'
import { validatePilotEnvironment, acquirePilotLease, pilotLeaseIsHeld } from './dispatchPilot.js'
import { isServiceIdentity, revalidateInstitutionalIdentity } from './institutionalIdentity.js'
import { stableJson, sha256, validateReconciliation } from './emissionReconciliation.js'
import { parseAssignments } from './alfrescoDispatchRepository.js'
import { assertObligationWriteAllowed } from './closedInterventionPolicy.js'
import { resolveDocumentIssuerWithService } from './documentIssuer.js'
import { assertNoPendingDraftVersion, readOfficialDraft, verifyOfficialDraft, fileOfficialDraft, officialDraftPolicy } from './officialDrafts.js'
import { createOfficialNumberingIntent, validLegacyNumberingHolds } from './officialNumberingIntent.js'
import { continuousEmissionProfile, isBoundedWriteProfile, isEmissionCodeAllowed } from './documentWriteAcceptance.js'
import { assertDocumentType, readInstitutionalDocumentTypeModel } from './documentTypeCatalog.js'
import { officeReceiptTarget } from './recipientDirectory.js'
import { resolveOfficialEmissionRecipients, officialEmissionDeliveryRecord } from './officialEmissionRecipients.js'
import { proposalMetadataHash, verifyProposalPdf } from './responseReview.js'
import { resolveProposalFolder } from './proposalFolder.js'

const core = '/alfresco/api/-default-/public/alfresco/versions/1'
const fail = (code, status = 503) => Object.assign(new Error(code), { status })
function emissionForm(file, name, properties) {
  const form = new FormData()
  form.set('filedata', new Blob([file], { type: 'application/pdf' }), name)
  form.set('name', name)
  form.set('nodeType', 'cm:content')
  form.set('aspectnames', 'gd:identificacion,gd:clasificacion')
  form.set('autoRename', 'false')
  form.set('overwrite', 'false')
  for (const [key, value] of Object.entries(properties)) form.set(key, String(value))
  return form
}
export const officialEmissionAck = 'owner-authorized-dev-scoped-official-emission'
export const officialInstitutionalEmissionAck = institutionalAcknowledgements.emission
export const officialEmissionMetadataWarnings = Object.freeze(['DOCUMENT_PRIORITY_NOT_PERSISTED', 'ACADEMIC_PERIOD_NOT_PERSISTED'])
export const officialEmissionName = (actorId, requestKey) => `emission-${sha256(stableJson({ actorId, requestKey }))}.pdf`
export const reviewedEmissionKey = (originalId, processId, approvalEventId) => `review-${sha256(stableJson([originalId, processId, approvalEventId]))}`
export function officialEmissionPayload(actorId, code, input, review = null) {
  return { version: 1, actorId, code, title: input.title.trim(), description: input.description.trim(), documentType: input.documentType.trim(),
    documentPeriod: input.documentPeriod.trim(), priority: input.priority, recipientDependency: String(input.recipientDependency || '').toUpperCase(),
    receiptCategory: input.receiptCategory || '', pdfSha256: sha256(input.file), ...(review ? { review } : {}) }
}
export const officialEmissionPayloadHash = (actorId, code, input, review = null) => sha256(stableJson(officialEmissionPayload(actorId, code, input, review)))

export function createOfficialEmissionService(settings, fetchImpl = (...args) => globalThis.fetch(...args), clock = () => new Date(), withDocument = documentMutationQueue, readDirectory, readOfficeCatalog) {
  const pilot = settings.officialEmission || {}
  let active = 0
  const uncertain = new Set()
  // Runtime liveness only, never numbering/authorization truth. After restart,
  // unconfirmed journals are not considered active and block new allocations.
  const reviewRequests = new Map()
  let releaseLease = () => {}
  const continuous = settings.dispatchPilot.writeProfile === continuousEmissionProfile
  const scopedEmission = continuous || settings.dispatchPilot.writeProfile === 'dev-acceptance'
  let writerUnavailable
  let exclusion = async () => false
  function configureWriter() {
    validatePilotEnvironment(settings, 'emit')
    if (settings.documentWriteTrial) throw fail('DOCUMENT_WRITE_TRIAL_OPERATION_DENIED', 403)
    const acknowledgement = { dev: officialEmissionAck, institutional: officialInstitutionalEmissionAck }[settings.dispatchPilot.environment]
    if (!continuous && (!acknowledgement || pilot.expectedTarget !== settings.alfrescoTarget || pilot.acknowledgement !== acknowledgement)) throw fail('OFFICIAL_ENVIRONMENT_CONFIRMATION_REQUIRED')
    if (pilot.reconciliationPath || pilot.reconciliationSha256) {
      let raw
      try { raw = fs.readFileSync(pilot.reconciliationPath) } catch { throw fail('OFFICIAL_RECONCILIATION_APPROVAL_REQUIRED') }
      if (sha256(raw) !== pilot.reconciliationSha256) throw fail('OFFICIAL_RECONCILIATION_APPROVAL_REQUIRED')
      exclusion = validateReconciliation(JSON.parse(raw), settings, async (id) => {
        const account = settings.distributionService
        const response = await fetchImpl(settings.alfrescoTarget + core + `/nodes/${encodeURIComponent(id)}/content`, {
          method: 'GET', redirect: 'error', signal: AbortSignal.timeout(20000),
          headers: { Authorization: `Basic ${Buffer.from(`${account.username}:${account.password}`).toString('base64')}` },
        })
        if (!response.ok) throw fail('OFFICIAL_RECONCILIATION_CONTENT_REQUIRED')
        return Buffer.from(await response.arrayBuffer())
      })
    }
    if (continuous) {
      if (!pilotLeaseIsHeld(settings)) throw fail('DOCUMENT_INSTITUTIONAL_WRITER_NOT_READY')
      if (!validLegacyNumberingHolds(pilot.legacyNumberingHolds)) throw fail('OFFICIAL_LEGACY_NUMBERING_INVENTORY_REQUIRED')
      // Fence previous releases that still use a separate emission lease.
      if (pilot.leasePath === settings.dispatchPilot.leasePath) return
    }
    releaseLease = acquirePilotLease({ ...settings, dispatchPersistence: 'alfresco', dispatchPilot: { ...settings.dispatchPilot, leasePath: pilot.leasePath } }, 'emit')
  }

  if (pilot.writesEnabled) {
    try { configureWriter() }
    catch (error) {
      if (!continuous) throw error
      writerUnavailable = error
      console.warn('[official-emission] writes unavailable', { code: error.message })
    }
  }
  const writerEnabled = () => Boolean(pilot.writesEnabled && !writerUnavailable &&
    (!continuous || pilotLeaseIsHeld(settings)) && pilotLeaseIsHeld({ dispatchPilot: pilot }))
  function assertWriter() {
    if (!writerEnabled()) throw writerUnavailable || fail('OFFICIAL_EMISSION_WRITES_DISABLED')
  }
  const withRequest = createDocumentQueue()
  const withSequence = createDocumentQueue()
  const pending = pilot.writesEnabled && !writerUnavailable
    ? createOfficialNumberingIntent(settings.alfrescoTarget, pilot.leasePath, pilot.legacyNumberingHolds || [])
    : undefined
  // One issuer/queue shared by ALL sessions. Context is supplied in payload.
  const issuer = createAlfrescoNumberedIssuer({
    pending,
    assertReady: async () => {}, // per-request model/ACL/preflight below, no activation bypass
    reconcile: async ({ payload, requestKey }) => {
      const { context } = payload
      const entry = await context.lookup()
      await pending.assertAttempt(requestKey, context, entry?.id)
      if (!entry) return { state: 'absent' }
      const record = decodeEmissionMetadata(entry)
      if (record.actorId !== context.actorId || record.requestKey !== requestKey || record.payloadHash !== context.hash || record.documentCode !== context.code) throw fail('NUMBERING_RETRY_CONFLICT', 409)
      return { state: 'completed', record }
    },
    list: (scope, payload) => payload.context.reader.list(scope),
    emit: async (allocation, payload) => {
      const c = payload.context
      await c.assertReview?.()
      c.expectDescriptiveFields = true
      uncertain.add(c.name)
      const properties = encodeEmissionMetadata({ ...allocation, actorId: c.actorId, payloadHash: c.hash })
      properties['gd:identidadEmision'] = JSON.stringify({
        ...JSON.parse(properties['gd:identidadEmision']), priority: payload.priority, documentPeriod: payload.documentPeriod,
        ...(c.selection ? { delivery: officialEmissionDeliveryRecord({ requestKey: allocation.requestKey,
          actorId: c.actorId, selection: c.selection, createdAt: c.createdAt }) } : {}),
      })
      if (c.draft) {
        const current = await c.verifyDraft()
        if (['gd:numero', 'gd:cicloDocumental', 'gd:identidadEmision', 'gd:codigoDocumental'].some(key => current.properties?.[key] != null)) throw fail('NUMBERING_RETRY_CONFLICT', 409)
        await c.request('/nodes/' + encodeURIComponent(c.draft.id), c.authorization, {
          method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
            aspectNames: [...new Set([...c.draft.aspectNames, 'gd:identificacion', 'gd:clasificacion'])],
            properties: { ...properties, ...c.descriptive },
          }),
        })
        const stored = await c.verifyDraft()
        const record = decodeEmissionMetadata(stored)
        if (record.actorId !== c.actorId || record.requestKey !== allocation.requestKey || record.payloadHash !== c.hash) throw fail('NUMBERING_RETRY_CONFLICT', 409)
        return record
      }
      const form = emissionForm(payload.file, c.name, {
        'cm:title': payload.title, 'cm:description': payload.description, ...properties, ...c.descriptive,
      })
      let entry
      try { entry = (await c.request(`/nodes/${encodeURIComponent(c.folder)}/children?autoRename=false`, c.authorization, { method: 'POST', body: form })).entry }
      catch (error) {
        if (error.status !== 409) throw error
        entry = await c.lookup() // deterministic name dedup; never another name
      }
      const record = decodeEmissionMetadata(entry)
      if (record.actorId !== c.actorId || record.requestKey !== allocation.requestKey || record.payloadHash !== c.hash) throw fail('NUMBERING_RETRY_CONFLICT', 409)
      return record
    },
    finalize: async (record, payload) => {
      const context = payload.context
      if (context.draft) {
        await context.assertReview()
        await context.verifyDraft()
        await fileOfficialDraft(context.request, context.authorization, context.folder, record.documentId)
      }
      await context.distribute(record)
    },
    verify: async (record, payload) => {
      await payload.context.assertReview?.()
      await payload.context.reader.verify(record)
      const node = (await payload.context.request(`/nodes/${encodeURIComponent(record.documentId)}?include=properties`, payload.context.authorization)).entry
      verifyDescriptiveMetadata(node, payload.context.descriptive)
      const identity = JSON.parse(node.properties['gd:identidadEmision'])
      if ((payload.context.expectDescriptiveFields || identity.priority !== undefined) && identity.priority !== payload.priority ||
          (payload.context.expectDescriptiveFields || identity.documentPeriod !== undefined) && identity.documentPeriod !== payload.documentPeriod ||
          payload.context.selection && !deliveryMatches(identity.delivery, payload.context.selection, record)) {
        throw fail('OFFICIAL_DESCRIPTIVE_METADATA_MISMATCH', 409)
      }
      await payload.context.verifyContent(record)
    },
  })
  function deliveryMatches(delivery, selection, record) {
    return delivery?.state === 'EMITIDA' && delivery.requestKey === record.requestKey &&
      delivery.sender?.userId === record.actorId && delivery.mode === selection.mode &&
      delivery.recipient?.dependency === selection.recipientDependency &&
      delivery.recipient?.userId === selection.recipient.userId && delivery.recipient.role === selection.recipient.role &&
      delivery.recipient.unitId === selection.recipient.unitId &&
      (delivery.specificRecipient?.userId || '') === (selection.specificRecipient?.userId || '')
  }

  async function directRequest(path, authorization, options = {}) {
    let response
    try {
      response = await fetchImpl(settings.alfrescoTarget + core + path, {
        ...options, redirect: 'error', signal: AbortSignal.timeout(20000),
        headers: { Accept: 'application/json', Authorization: authorization, ...options.headers },
      })
    } catch { throw fail('OFFICIAL_UPSTREAM_UNCERTAIN', 502) }
    const body = await response.json().catch(() => null)
    if (!response.ok) {
      const error = fail('OFFICIAL_ALFRESCO_REJECTED', response.status)
      error.alfrescoError = body?.error?.briefSummary || body?.error?.errorKey
      error.upstreamRejected = true
      error.officialMethod = options.method || 'GET'
      throw error
    }
    return body
  }

  async function findEmission(name, actorId, requestKey, get, draftNode) {
    const matches = new Map()
    if (draftNode) matches.set(draftNode.id, draftNode)
    const roots = new Set(Object.values(settings.officeInboxNodeIds || {}).map(office => office.emitidos).filter(Boolean))
    for (const root of roots) {
      try {
        const entry = (await get(`/nodes/${encodeURIComponent(root)}?relativePath=${encodeURIComponent(name)}&include=properties`)).entry
        if (!entry?.id) throw fail('OFFICIAL_INVALID_RESPONSE', 502)
        matches.set(entry.id, entry)
      } catch (error) { if (error.status !== 404) throw error }
    }
    if (!matches.size) {
      const records = await enumerateIssuedRecords({ rootIds: [...roots], get, decode: node => {
        let identity
        try { identity = JSON.parse(node.properties?.['gd:identidadEmision']) } catch { return null }
        return identity?.actorId === actorId && identity.requestKey === requestKey ? decodeEmissionMetadata(node) : null
      } })
      for (const record of records) {
        const node = (await get(`/nodes/${encodeURIComponent(record.documentId)}?include=properties`)).entry
        if (node?.id !== record.documentId) throw fail('OFFICIAL_INVALID_RESPONSE', 502)
        matches.set(node.id, node)
      }
    }
    if (matches.size > 1) throw fail('NUMBERING_RETRY_CONFLICT', 409)
    return [...matches.values()][0] || null
  }

  async function directDestination(session, recipientDependency, { verifyFolders = true } = {}) {
    assertWriter()
    const sourceDependency = String(session?.dependency || '').toUpperCase()
    if (session?.authorizationStatus !== 'active' || session.functionalRole !== 'direccion' ||
        !officeCode(sourceDependency) || !session.authorization || !session.alfresco?.id ||
        isServiceIdentity(settings, session.alfresco.id) ||
        !session.capabilities?.includes('documents:read') || !session.capabilities.includes('documents:write')) {
      throw fail('OFFICIAL_DIRECTION_REQUIRED', 403)
    }
    if (isBoundedWriteProfile(settings.dispatchPilot.writeProfile) && pilot.draftFolders?.[sourceDependency] && pilot.directWritesEnabled !== true) {
      throw fail('OFFICIAL_DRAFT_REQUIRED', 409)
    }
    if (scopedEmission && !isEmissionCodeAllowed(settings.documentWriteAcceptance, sourceDependency, sourceDependency)) {
      throw fail('OFFICIAL_EMISSION_SCOPE_NOT_ALLOWED', 403)
    }
    const target = officeReceiptTarget(settings, sourceDependency, recipientDependency)
    if (!target) throw fail('DIRECTOR_RECIPIENT_NOT_ALLOWED', 403)
    const service = settings.distributionService
    if (!service?.username || !service.password || /^(admin|administrator)$/i.test(service.username)) {
      throw fail('DISTRIBUTION_SERVICE_NOT_CONFIGURED')
    }
    await revalidateInstitutionalIdentity(settings, session, fetchImpl)
    if (readOfficeCatalog) {
      const office = (await readOfficeCatalog()).find(item => item.id.toUpperCase() === target.dependency)
      if (!office || office.officeActive === false) throw fail('DIRECTOR_RECIPIENT_NOT_ALLOWED', 403)
    }
    const serviceAuthorization = 'Basic ' + Buffer.from(service.username + ':' + service.password).toString('base64')
    const identity = (await directRequest('/people/-me-', serviceAuthorization))?.entry
    if (identity?.id !== service.username || identity.enabled !== true || identity.capabilities?.isAdmin !== false) {
      throw fail('OFFICIAL_SERVICE_IDENTITY_REJECTED', 403)
    }
    if (verifyFolders) {
      const [sourceFolder, destinationFolder] = await Promise.all([
        directRequest('/nodes/' + encodeURIComponent(target.source) + '?include=allowableOperations', session.authorization),
        directRequest('/nodes/' + encodeURIComponent(target.destination) + '?include=allowableOperations', serviceAuthorization),
      ])
      if (sourceFolder.entry?.id !== target.source || sourceFolder.entry.isFolder !== true ||
          !sourceFolder.entry.allowableOperations?.includes('create')) throw fail('OFFICIAL_EMITIDOS_CREATE_FORBIDDEN', 403)
      if (destinationFolder.entry?.id !== target.destination || destinationFolder.entry.isFolder !== true ||
          !destinationFolder.entry.allowableOperations?.includes('create')) throw fail('DIRECTOR_MULTIFILING_PERMISSION_REQUIRED', 403)
    }
    return { ...target, serviceAuthorization }
  }

  async function ensureReceipt(documentId, destination, request) {
    async function contains() {
      for (let skip = 0; ;) {
        const { list } = await request(`/nodes/${encodeURIComponent(destination)}/children?where=%28assocType%3D%27cm%3Acontains%27%29&include=association&maxItems=100&skipCount=${skip}`)
        if (!Array.isArray(list?.entries) || list.entries.length > 100 ||
            typeof list.pagination?.hasMoreItems !== 'boolean') throw fail('OFFICIAL_INVALID_RESPONSE', 502)
        if (list.entries.some(({ entry }) => entry?.id === documentId && entry.association?.assocType === 'cm:contains')) return true
        if (!list.pagination.hasMoreItems) return false
        skip += list.entries.length
        if (!list.entries.length || skip >= 10000) throw fail('OFFICIAL_INVALID_RESPONSE', 502)
      }
    }

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        if (await contains()) return
        try {
          await request(`/nodes/${encodeURIComponent(destination)}/secondary-children`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ childId: documentId, assocType: 'cm:contains' }),
          })
        } catch (error) {
          // A conflict or a lost response can mean Alfresco already linked this UUID.
          if (error.status !== 409 && error.status !== 408 && error.status !== 429 && error.status < 500) throw error
        }
        if (await contains()) return
        throw fail('DIRECTOR_MULTIFILING_PARTIAL', 502)
      } catch (error) {
        if (attempt || error.status !== 408 && error.status !== 429 && error.status < 500) throw error
      }
    }
  }

  async function directDistribution(entry, target) {
    const result = { officialEmission: true, emissionConfirmed: true, emittedEntry: entry,
      number: parseOfficialNumber(entry.properties?.['gd:numero']), metadataWarnings: [...officialEmissionMetadataWarnings] }
    try {
      await withDocument(entry.id, async () => {
        if (continuous && settings.documentWriteAcceptance.readOnlyDocumentIds.has(entry.id)) {
          throw fail('OFFICIAL_CONTINUOUS_DOCUMENT_READ_ONLY', 403)
        }
        const current = (await directRequest('/nodes/' + encodeURIComponent(entry.id) + '?include=properties', target.serviceAuthorization))?.entry
        if (current?.id !== entry.id || current.parentId !== target.source ||
            current.properties?.['gd:identidadEmision'] !== entry.properties?.['gd:identidadEmision']) {
          throw fail('OFFICIAL_CREATED_NODE_SCOPE_REJECTED', 403)
        }
        await assertObligationWriteAllowed(settings, entry.id, parseAssignments(current.properties?.['gd:asignaciones'], entry.id),
          target.dependency.toLowerCase(), fetchImpl)
        await ensureReceipt(entry.id, target.destination, (path, options) => directRequest(path, target.serviceAuthorization, options))
      })
      return { ...result, distributed: true, receivedEntry: entry }
    } catch (error) {
      return { ...result, distributed: false, distributionPending: true, receivedEntry: null,
        distributionError: error.alfrescoError || error.message, distributionStatus: error.status || 502 }
    }
  }

  async function issueDirect(session, input, canonical) {
    const target = await directDestination(session, canonical.recipientDependency, { verifyFolders: !input.reconcileOnly })
    const { actorId, code, documentType } = canonical
    const name = officialEmissionName(actorId, input.requestKey)
    const hash = sha256(stableJson(canonical))
    const context = { actorId, hash }
    const payload = { context, requestKey: input.requestKey }
    const sourcePath = '/nodes/' + encodeURIComponent(target.source)
    const lookup = () => findEmission(name, actorId, input.requestKey, (path) => directRequest(path, target.serviceAuthorization))
    const now = clock()
    const prospectiveScope = numberingScope(code, documentType, now)
    const entry = await withSequence(numberingSeriesKey({ ...prospectiveScope, cycle: 0 }), async () => {
      assertWriter()
      assertDocumentType(await readInstitutionalDocumentTypeModel(settings, fetchImpl), documentType)
      const modelResponse = await fetchImpl(settings.alfrescoTarget + '/alfresco/service/api/classes/gd_identificacion', {
        method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { Accept: 'application/json', Authorization: target.serviceAuthorization },
      })
      if (!modelResponse.ok) throw fail('OFFICIAL_MODEL_REQUIRED')
      const reader = createInstitutionalEmissionReader({ folderId: target.source,
        get: (path) => directRequest(path, target.serviceAuthorization), modelProperties: (await modelResponse.json()).properties,
        decode: async node => await exclusion(node) ? null : decodeEmissionMetadata(node) })
      const reconcile = async (node, created = false) => {
        const record = decodeEmissionMetadata(node)
        if (record.actorId !== actorId || record.requestKey !== input.requestKey || record.payloadHash !== hash ||
            record.documentCode !== code || record.documentType !== documentType || node.parentId !== target.source) {
          throw fail('NUMBERING_RETRY_CONFLICT', 409)
        }
        await pending.check(record, payload, record)
        await reader.verify(record)
        nextOfficialNumber(await reader.list(record), record)
        const content = await fetchImpl(settings.alfrescoTarget + core + '/nodes/' + encodeURIComponent(record.documentId) + '/content', {
          method: 'GET', redirect: 'error', signal: AbortSignal.timeout(20000), headers: { Authorization: session.authorization },
        })
        if (!content.ok || sha256(Buffer.from(await content.arrayBuffer())) !== canonical.pdfSha256) {
          throw fail('OFFICIAL_CONTENT_VERIFICATION_FAILED', 502)
        }
        const identity = JSON.parse(node.properties['gd:identidadEmision'])
        if ((created || identity.priority !== undefined) && identity.priority !== canonical.priority ||
            (created || identity.documentPeriod !== undefined) && identity.documentPeriod !== canonical.documentPeriod) {
          throw fail('OFFICIAL_DESCRIPTIVE_METADATA_MISMATCH', 409)
        }
        verifyDescriptiveMetadata(node, descriptiveMetadata({ ...canonical, dependency: code }, node.properties?.['gd:fechaDocumento']))
        await pending.confirm(record, payload, record)
        return node
      }
      const existing = await lookup()
      try { await pending.assertAttempt(input.requestKey, context, existing?.id) }
      catch (error) { throw Object.assign(error, { uncertain: true }) }
      if (existing) return reconcile(existing)
      if (input.reconcileOnly) throw Object.assign(fail('NUMBERING_RESULT_UNCERTAIN', 409), { uncertain: true })
      const scope = prospectiveScope
      await pending.check(scope, payload)
      const records = await reader.list(scope)
      await pending.assertCoverage(scope, records)
      const allocation = { ...scope, number: nextOfficialNumber(records, scope).next, requestKey: input.requestKey }
      const properties = { 'cm:title': canonical.title, 'cm:description': canonical.description,
        ...encodeEmissionMetadata({ ...allocation, actorId, payloadHash: hash }),
        ...descriptiveMetadata({ ...canonical, dependency: code }, emissionDate(now)) }
      const emissionIdentity = JSON.parse(properties['gd:identidadEmision'])
      properties['gd:identidadEmision'] = JSON.stringify({ ...emissionIdentity, deliveryFolder: target.destination,
        priority: canonical.priority, documentPeriod: canonical.documentPeriod })
      const form = emissionForm(input.file, name, properties)
      await pending.begin(scope, payload, allocation)
      let node
      try {
        const created = (await directRequest(sourcePath + '/children?autoRename=false&include=properties,permissions', session.authorization, {
          method: 'POST', body: form,
        }))?.entry
        if (!created?.id) throw fail('OFFICIAL_INVALID_RESPONSE', 502)
        node = (await directRequest('/nodes/' + encodeURIComponent(created.id) + '?include=properties,permissions', session.authorization))?.entry
      } catch (error) {
        if (error.upstreamRejected && [400, 401, 403, 404, 413, 415, 422].includes(error.status)) {
          // A GET can fail after the POST succeeded. Only a rejection of the POST
          // itself proves that it did not create the PDF.
          if (error.officialMethod === 'POST') {
            await pending.abort(scope, payload, allocation)
            throw error
          }
        }
        try { node = await lookup() }
        catch { throw Object.assign(error, { uncertain: true }) }
        if (!node) throw Object.assign(error, { uncertain: true })
      }
      try {
        if (parseOfficialNumber(node?.properties?.['gd:numero']) !== allocation.number) throw fail('NUMBERING_EMISSION_MISMATCH')
        return await reconcile(node, true)
      } catch (error) { throw Object.assign(error, { uncertain: true }) }
    })
    return directDistribution(entry, target)
  }

  async function retryDirectDistribution(session, { nodeId, requestKey }) {
    assertWriter()
    const sourceDependency = String(session?.dependency || '').toUpperCase()
    if (session?.authorizationStatus !== 'active' || session.functionalRole !== 'direccion' ||
        !officeCode(sourceDependency) || !session.authorization || !session.alfresco?.id ||
        isServiceIdentity(settings, session.alfresco.id) ||
        !session.capabilities?.includes('documents:read') || !session.capabilities.includes('documents:write')) {
      throw fail('OFFICIAL_DIRECTION_REQUIRED', 403)
    }
    if (nodeId != null && (typeof nodeId !== 'string' || !/^[A-Za-z0-9-]{1,250}$/.test(nodeId)) ||
        typeof requestKey !== 'string' || !/^[A-Za-z0-9:_-]{1,200}$/.test(requestKey)) throw fail('OFFICIAL_INVALID_REQUEST', 400)
    await revalidateInstitutionalIdentity(settings, session, fetchImpl)
    if (scopedEmission && !isEmissionCodeAllowed(settings.documentWriteAcceptance, sourceDependency, sourceDependency)) {
      throw fail('OFFICIAL_EMISSION_SCOPE_NOT_ALLOWED', 403)
    }
    const service = settings.distributionService
    if (!service?.username || !service.password || /^(admin|administrator)$/i.test(service.username)) {
      throw fail('DISTRIBUTION_SERVICE_NOT_CONFIGURED')
    }
    const serviceAuthorization = 'Basic ' + Buffer.from(service.username + ':' + service.password).toString('base64')
    const identity = (await directRequest('/people/-me-', serviceAuthorization))?.entry
    if (identity?.id !== service.username || identity.enabled !== true || identity.capabilities?.isAdmin !== false) {
      throw fail('OFFICIAL_SERVICE_IDENTITY_REJECTED', 403)
    }
    const actorId = session.alfresco.id
    const name = officialEmissionName(actorId, requestKey)
    return withRequest(name, async () => {
      active++
      try {
        const located = nodeId ? { id: nodeId } : await findEmission(name, actorId, requestKey, path => directRequest(path, serviceAuthorization))
        if (!located) throw fail('NUMBERING_RESULT_UNCERTAIN', 409)
        const entry = (await directRequest('/nodes/' + encodeURIComponent(located.id) + '?include=properties', session.authorization))?.entry
        const record = decodeEmissionMetadata(entry)
        const metadata = JSON.parse(entry.properties['gd:identidadEmision'])
        const dependency = entry.properties['gd:dependenciaDestino']
        const target = officeReceiptTarget(settings, sourceDependency, dependency)
        if (!target || entry.id !== located.id || entry.parentId !== target.source || entry.name !== name ||
            record.actorId !== actorId || record.requestKey !== requestKey || record.documentCode !== sourceDependency) {
          throw fail('OFFICIAL_CREATED_NODE_SCOPE_REJECTED', 403)
        }
        const { source, destination } = target
        if (metadata.delivery) {
          const recipient = metadata.delivery.recipient
          if (recipient?.role !== 'direccion' || metadata.delivery.specificRecipient) throw fail('OFFICIAL_CREATED_NODE_SCOPE_REJECTED', 403)
          const selection = await resolveOfficialEmissionRecipients({
            input: { recipientDependency: dependency, receiptCategory: 'por-atender', recipientUserId: recipient.userId,
              recipientRole: recipient.role, recipientUnitId: recipient.unitId },
            session, settings, readDirectory,
          })
          if (selection.officeFolderId !== destination || !deliveryMatches(metadata.delivery, selection, record)) {
            throw fail('OFFICIAL_CREATED_NODE_SCOPE_REJECTED', 403)
          }
          // The earlier general route may have left its numbering intention when filing failed.
          // Reconstruct the original selection and PDF hash from the existing node only.
          const content = await fetchImpl(settings.alfrescoTarget + core + '/nodes/' + encodeURIComponent(entry.id) + '/content', {
            method: 'GET', redirect: 'error', signal: AbortSignal.timeout(20000), headers: { Authorization: session.authorization },
          })
          if (!content.ok) throw fail('OFFICIAL_CONTENT_VERIFICATION_FAILED', 502)
          const canonical = officialEmissionPayload(actorId, sourceDependency, {
            title: entry.properties['cm:title'], description: entry.properties['cm:description'] || '',
            documentType: record.documentType, documentPeriod: metadata.documentPeriod, priority: metadata.priority,
            recipientDependency: dependency, receiptCategory: 'por-atender', file: Buffer.from(await content.arrayBuffer()),
          })
          const hash = sha256(stableJson({ ...canonical, delivery: { office: destination, principal: recipient.userId,
            role: recipient.role, unit: recipient.unitId, specific: '', targets: [] } }))
          if (hash !== record.payloadHash) throw fail('NUMBERING_RETRY_CONFLICT', 409)
          const payload = { context: { actorId, hash }, requestKey }
          const model = await fetchImpl(settings.alfrescoTarget + '/alfresco/service/api/classes/gd_identificacion', {
            method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
            headers: { Accept: 'application/json', Authorization: serviceAuthorization },
          })
          if (!model.ok) throw fail('OFFICIAL_MODEL_REQUIRED')
          const reader = createInstitutionalEmissionReader({ folderId: source, get: path => directRequest(path, serviceAuthorization),
            modelProperties: (await model.json()).properties, decode: async node => await exclusion(node) ? null : decodeEmissionMetadata(node) })
          await withSequence(numberingSeriesKey({ ...record, cycle: 0 }), async () => {
            await pending.check(record, payload, record)
            await reader.verify(record)
            nextOfficialNumber(await reader.list(record), record)
            await pending.confirm(record, payload, record)
          })
        } else {
          if (metadata.deliveryFolder !== destination) {
            throw fail('OFFICIAL_CREATED_NODE_SCOPE_REJECTED', 403)
          }
          await directDestination(session, dependency, { verifyFolders: false })
        }
        return await directDistribution(entry, { source, destination, dependency, serviceAuthorization })
      } finally { active-- }
    })
  }

  async function issue(session, input, reviewed = null, draftInput = null) {
    if (session?.authorizationStatus !== 'active' || !['direccion', 'jefe-unidad', 'especialista'].includes(session.functionalRole) ||
        !session.capabilities?.includes('documents:write') || !session.capabilities?.includes('documents:read')) throw fail('OFFICIAL_DIRECTION_REQUIRED', 403)
    assertWriter()
    if (
        !draftInput &&
        !reviewed &&
        isBoundedWriteProfile(settings.dispatchPilot.writeProfile) &&
        pilot.draftFolders?.[session.dependency] &&
        pilot.directWritesEnabled !== true
      ) {
        throw fail('OFFICIAL_DRAFT_REQUIRED', 409)
      }
    if (!reviewed && Object.keys(input).some((k) => /review|approv|proposal|originalDocument|responseDocument/i.test(k))) throw fail('OFFICIAL_REVIEW_SERVICE_REQUIRED', 403)
    const selectionKeys = ['recipientUserId', 'recipientRole', 'recipientUnitId', 'specificRecipientUserId', 'deliveryMode']
    const acceptedKeys = ['requestKey', 'title', 'description', 'documentType', 'documentPeriod', 'priority', 'recipientDependency', 'receiptCategory', 'file', 'reconcileOnly',
      ...selectionKeys]
    if (Object.keys(input).some(k => !acceptedKeys.includes(k))) throw fail('OFFICIAL_INVALID_REQUEST', 400)
    const institutionalOfficeOnly = ['INTER_OFFICE', 'INTERNAL'].includes(input.deliveryMode) &&
      !selectionKeys.some(key => key !== 'deliveryMode' && Boolean(input[key]))
    const hasIndividualSelection = !institutionalOfficeOnly && selectionKeys.some(key => Boolean(input[key]))
    const sourceOffice = String(session.dependency || '').toUpperCase()
    if (institutionalOfficeOnly && (draftInput || reviewed || session.functionalRole !== 'direccion' ||
        !input.recipientDependency || input.receiptCategory !== 'por-atender' ||
        (String(input.recipientDependency).toUpperCase() === sourceOffice) !== (input.deliveryMode === 'INTERNAL'))) {
      throw fail('DIRECTOR_RECIPIENT_NOT_ALLOWED', 403)
    }
    const actorId = session.alfresco?.id
    if (!actorId || !session.authorization) throw fail('OFFICIAL_DIRECTION_REQUIRED', 403)
    if (!Buffer.isBuffer(input.file) || input.file.length < 5 || input.file.length > 20 * 1024 * 1024 || input.file.subarray(0, 5).toString() !== '%PDF-') throw fail('PDF_UPLOAD_REQUIRED', 400)
    if (!/^[A-Za-z0-9:_-]{1,200}$/.test(input.requestKey || '') || typeof input.title !== 'string' || !input.title.trim() || input.title.length > 500 ||
        typeof input.description !== 'string' || input.description.length > 10000 || typeof input.documentType !== 'string' || !input.documentType.trim() || input.documentType.length > 100 ||
        typeof input.documentPeriod !== 'string' || !input.documentPeriod.trim() || input.documentPeriod.length > 40 || !['Normal', 'Alta', 'Urgente'].includes(input.priority)) throw fail('OFFICIAL_INVALID_REQUEST', 400)
    if (!reviewed && !draftInput && !hasIndividualSelection && session.functionalRole === 'direccion' &&
        input.receiptCategory === 'por-atender' && (institutionalOfficeOnly ||
          sourceOffice === 'DTI' && String(input.recipientDependency).toUpperCase() === 'DSA')) {
      active++
      try {
        return await withRequest(officialEmissionName(actorId, input.requestKey), () =>
          issueDirect(session, input, officialEmissionPayload(actorId, sourceOffice, input)))
      }
      finally { active-- }
    }
    const authorization = session.authorization
    const service = settings.distributionService
    if (!service?.username || !service.password) throw fail('DISTRIBUTION_SERVICE_NOT_CONFIGURED')
    const serviceAuthorization = `Basic ${Buffer.from(`${service.username}:${service.password}`).toString('base64')}`
    const request = async (path, auth, options = {}) => {
      let result
      try { result = await fetchImpl(settings.alfrescoTarget + core + path, { method: 'GET', ...options,
        redirect: 'error', signal: AbortSignal.timeout(20000), headers: { Accept: 'application/json', Authorization: auth, ...options.headers } }) }
      catch { throw fail('OFFICIAL_UPSTREAM_UNCERTAIN', 502) }
           if (!result.ok) {
        console.error('[official-alfresco] upstream rejected', {
          method: options.method || 'GET',
          operation:
            options.method === 'POST' && path.includes('/children')
              ? 'create-node'
              : 'other',
          status: result.status,
        })

        throw fail('OFFICIAL_ALFRESCO_REJECTED', result.status)
      }
      try { return await result.json() } catch { throw fail('OFFICIAL_INVALID_RESPONSE', 502) }
    }
    const identity = await revalidateInstitutionalIdentity(settings, session, fetchImpl)
    const serviceMe = (await request('/people/-me-', serviceAuthorization)).entry
    if (serviceMe?.id !== service.username || serviceMe.enabled !== true || serviceMe.capabilities?.isAdmin !== false ||
        ['admin', 'administrator'].includes(service.username.toLowerCase())) throw fail('OFFICIAL_SERVICE_IDENTITY_REJECTED', 403)
    const dependency = String(session.dependency || '').toUpperCase()
    if (identity.authorizationStatus !== 'active' || identity.dependency !== dependency || !officeCode(dependency)) throw fail('OFFICIAL_DIRECTION_REQUIRED', 403)
    if (input.documentType === 'RESOLUCION' && identity.functionalRole !== 'direccion') {
      throw fail('OFFICIAL_DOCUMENT_TYPE_AUTHORITY_REQUIRED', 403)
    }
    if (reviewed && identity.functionalRole !== 'direccion') throw fail('OFFICIAL_DIRECTION_REQUIRED', 403)
    const issuerIdentity = await resolveDocumentIssuerWithService(settings, identity, fetchImpl)
    const code = issuerIdentity.legacyCode || issuerIdentity.code
    if (scopedEmission &&
        !isEmissionCodeAllowed(settings.documentWriteAcceptance, dependency, code)) {
      throw fail('OFFICIAL_EMISSION_SCOPE_NOT_ALLOWED', 403)
    }
    const folder = settings.officeInboxNodeIds?.[dependency]?.emitidos
    const recipientDependency = String(input.recipientDependency || '').toUpperCase()
    const category = input.receiptCategory
    const recipientFolder = settings.officeInboxNodeIds?.[recipientDependency]?.[category === 'por-atender' ? 'porAtender' : 'porConocimiento']
    const recipientGroup = settings.officeGroupIds?.[recipientDependency]
    const distributing = recipientDependency !== ''
    if (!folder || distributing && (!officeCode(recipientDependency) || !['por-atender', 'por-conocimiento'].includes(category) ||
        !recipientFolder || recipientFolder === folder || !recipientGroup) || !distributing && category) throw fail('DIRECTOR_RECIPIENT_NOT_ALLOWED', 403)
    // Non-Direction own emission does not authorize bypassing the response review circuit.
    if (identity.functionalRole !== 'direccion' && distributing) throw fail('DOCUMENT_DISTRIBUTION_AUTHORITY_PENDING', 403)
    const selection = hasIndividualSelection
      ? await resolveOfficialEmissionRecipients({ input, session, settings, readDirectory })
      : null
    const deliverySelection = selection?.recipient ? selection : null
    const institutionalReceipt = !draftInput && !reviewed && deliverySelection?.recipient.role === 'direccion' &&
      category === 'por-atender' && deliverySelection.userFolderTargets.length === 0
    const scopedOfficeDistribution = continuous && distributing && category === 'por-atender' && !deliverySelection
    if ((institutionalReceipt || scopedOfficeDistribution) && !officeReceiptTarget(settings, dependency, recipientDependency)) {
      throw fail('DIRECTOR_RECIPIENT_NOT_ALLOWED', 403)
    }
    if (scopedOfficeDistribution && readOfficeCatalog) {
      const office = (await readOfficeCatalog()).find(item => item.id.toUpperCase() === recipientDependency)
      if (!office || office.officeActive === false) throw fail('DIRECTOR_RECIPIENT_NOT_ALLOWED', 403)
    }
    if (deliverySelection?.userFolderTargets.some(({ id }) => !settings.documentWriteAcceptance?.folderIds.has(id))) {
      throw fail('OFFICIAL_RECIPIENT_NOT_ALLOWED', 403)
    }

    let draft = null
    let verifyDraft
    const sequence = issuerIdentity.legacyCode ? {
      dependency, unitId: issuerIdentity.unitId, documentType: canonicalSequenceType(input.documentType), period: input.documentPeriod.trim(),
    } : undefined
    if (sequence && !validOrganizationalSequence(sequence, issuerIdentity.code)) throw fail('OFFICIAL_INVALID_REQUEST', 400)
    if (draftInput) {
      const policy = officialDraftPolicy(settings, dependency)
      draft = await readOfficialDraft(settings, session, draftInput.documentId, policy, fetchImpl)
      if (draft.versionId !== draftInput.expectedVersionId || draft.contentSha256 !== sha256(input.file) ||
          draft.title !== input.title || draft.description !== input.description || !policy.directTypes.includes(input.documentType)) {
        throw fail('OFFICIAL_DRAFT_POLICY_OR_VERSION_CHANGED', 409)
      }
      verifyDraft = () => verifyOfficialDraft(settings, session, draft, fetchImpl)
    } else if (reviewed) {
      const proposalFolder = resolveProposalFolder(settings, dependency)
      const proposalId = reviewed.binding?.proposalDocumentId
      if (!proposalFolder || typeof proposalId !== 'string' || !/^[A-Za-z0-9-]{1,250}$/.test(proposalId)) {
        throw fail('OFFICIAL_REVIEW_PROPOSAL_FOLDER_REQUIRED', 503)
      }
      if (continuous && settings.documentWriteAcceptance.readOnlyDocumentIds.has(proposalId)) {
        throw fail('OFFICIAL_CONTINUOUS_DOCUMENT_READ_ONLY', 403)
      }
      const readProposalNode = async () => {
        const { entry } = await request(`/nodes/${encodeURIComponent(proposalId)}?include=properties,permissions,allowableOperations,aspectNames`, authorization)
        const p = entry?.properties
        if (entry?.id !== proposalId || entry.parentId !== proposalFolder || entry.nodeType !== 'cm:content' || entry.isFile !== true ||
            entry.content?.mimeType !== 'application/pdf' || !entry.allowableOperations?.includes('update') ||
            !entry.permissions || !entry.aspectNames?.includes('cm:versionable') ||
            p?.['cm:versionLabel'] !== reviewed.binding.versionId ||
            proposalMetadataHash(entry) !== reviewed.binding.metadataSha256 ||
            p?.['cm:title'] !== input.title || (p?.['cm:description'] || '') !== input.description ||
            p?.['gd:tipoDocumental'] !== input.documentType) throw fail('OFFICIAL_REVIEW_PROPOSAL_CHANGED', 409)
        const readPdf = async suffix => {
          let result
          try {
            result = await fetchImpl(settings.alfrescoTarget + core + `/nodes/${encodeURIComponent(proposalId)}${suffix}`, {
              method: 'GET', redirect: 'error', signal: AbortSignal.timeout(20000),
              headers: { Authorization: authorization, Accept: 'application/pdf' },
            })
          } catch { throw fail('OFFICIAL_REVIEW_PROPOSAL_READ_UNCERTAIN', 502) }
          if (!result.ok) throw fail('OFFICIAL_REVIEW_PROPOSAL_READ_DENIED', result.status)
          const bytes = Buffer.from(await result.arrayBuffer())
          if (bytes.length > 20 * 1024 * 1024) throw fail('OFFICIAL_REVIEW_PROPOSAL_SIZE_LIMIT', 413)
          verifyProposalPdf(bytes, reviewed.binding.contentSha256)
        }
        await readPdf('/content')
        await readPdf(`/versions/${encodeURIComponent(reviewed.binding.versionId)}/content`)
        return entry
      }
      const source = await readProposalNode()
      draft = { id: proposalId, parentId: source.parentId, aspectNames: source.aspectNames,
        binding: { id: proposalId, parentId: source.parentId, versionId: reviewed.binding.versionId,
          contentSha256: reviewed.binding.contentSha256, permissionsHash: sha256(stableJson(source.permissions)) } }
      verifyDraft = async () => {
        const current = await readProposalNode()
        const permissionsHash = sha256(stableJson(current.permissions))
        if (current.parentId !== draft.binding.parentId || permissionsHash !== draft.binding.permissionsHash) {
          throw fail('OFFICIAL_REVIEW_PROPOSAL_CHANGED', 409)
        }
        return current
      }
      if (sha256(input.file) !== reviewed.binding.contentSha256) throw fail('OFFICIAL_REVIEW_PROPOSAL_CHANGED', 409)
    }
    const canonical = { ...officialEmissionPayload(actorId, code, input, reviewed?.binding),
      ...(draft && !reviewed ? { draft: draft.binding } : {}),
      ...(deliverySelection ? { delivery: { office: deliverySelection.officeFolderId, principal: deliverySelection.recipient.userId,
        role: deliverySelection.recipient.role, unit: deliverySelection.recipient.unitId,
        specific: deliverySelection.specificRecipient?.userId || '', targets: deliverySelection.userFolderTargets } } : {}),
    }
    const hash = sha256(stableJson(canonical))
    const name = officialEmissionName(actorId, input.requestKey)
    const runIssue = () => withRequest(name, async () => {
      active++
      try {
        const source = (await request(`/nodes/${encodeURIComponent(folder)}?include=allowableOperations`, authorization)).entry
        if (source?.id !== folder || source.isFolder !== true || !source.allowableOperations?.includes('create')) throw fail('OFFICIAL_EMITIDOS_CREATE_FORBIDDEN', 403)
        if (distributing) {
          const folderIds = new Set([recipientFolder, ...(deliverySelection?.userFolderTargets.map(target => target.id) || [])])
          for (const id of folderIds) {
            const target = (await request(`/nodes/${encodeURIComponent(id)}?include=allowableOperations`, serviceAuthorization)).entry
            if (target?.id !== id || !target.isFolder || !target.allowableOperations?.includes('create')) {
              throw fail('DIRECTOR_MULTIFILING_PERMISSION_REQUIRED', 403)
            }
          }
        }
        let model
        try {
          const result = await fetchImpl(settings.alfrescoTarget + '/alfresco/service/api/classes/gd_identificacion', { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15000), headers: { Accept: 'application/json', Authorization: serviceAuthorization } })
          if (!result.ok) throw fail('OFFICIAL_MODEL_REQUIRED')
          model = await result.json()
        } catch { throw fail('OFFICIAL_MODEL_REQUIRED') }
        assertEmissionModel(model.properties)
        const classificationResponse = await fetchImpl(settings.alfrescoTarget + '/alfresco/service/api/classes/gd_clasificacion', { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15000), headers: { Accept: 'application/json', Authorization: serviceAuthorization } })
        if (!classificationResponse.ok) throw fail('OFFICIAL_DESCRIPTIVE_MODEL_REQUIRED')
        const classification = await classificationResponse.json()
        assertDescriptiveModel(model, classification)

        assertDocumentType(await readInstitutionalDocumentTypeModel(settings, fetchImpl), input.documentType)

        const reader = createInstitutionalEmissionReader({ folderId: folder, get: (path) => request(path, serviceAuthorization), modelProperties: model.properties,
          decode: async (node) => await exclusion(node) ? null : decodeEmissionMetadata(node) })
        const lookup = async () => {
          const node = draft && await verifyDraft()
          const numberedDraft = node && ['gd:numero', 'gd:cicloDocumental', 'gd:identidadEmision', 'gd:codigoDocumental']
            .some(key => node.properties?.[key] != null)
          return findEmission(name, actorId, input.requestKey, (path) => request(path, serviceAuthorization), numberedDraft ? node : null)
        }
        const existing = await lookup()
        await pending.assertAttempt(input.requestKey, { actorId, hash }, existing?.id)
        let previous
        if (existing) {
          previous = decodeEmissionMetadata(existing)
          if (previous.actorId !== actorId || previous.requestKey !== input.requestKey || previous.payloadHash !== hash || ![code, issuerIdentity.code].includes(previous.documentCode)) throw fail('NUMBERING_RETRY_CONFLICT', 409)
        }
        if (input.reconcileOnly && !existing) throw fail('NUMBERING_RESULT_UNCERTAIN', 409)
        if (reviewed?.existingOnly && !existing) throw fail('OFFICIAL_RECONCILIATION_REQUIRED', 409)
        if (!existing) {
          // Direct GETs, never the search index. Unknown/partial coverage fails closed.
          const seen = new Set()
          for (const root of new Set(Object.values(settings.officeInboxNodeIds[dependency]))) {
            let skip = 0
            let total
            const rootSeen = new Set()
            for (;;) {
              const { list } = await request(`/nodes/${encodeURIComponent(root)}/children?include=association&maxItems=100&skipCount=${skip}`, serviceAuthorization)
              const page = list?.pagination
              if (!Array.isArray(list?.entries) || list.entries.length > 100 || typeof page?.hasMoreItems !== 'boolean' ||
                  page.skipCount !== skip || page.count !== list.entries.length || !Number.isSafeInteger(page.totalItems) || page.totalItems < 0 ||
                  total !== undefined && page.totalItems !== total) throw fail('OFFICIAL_REVIEW_CLASSIFICATION_REQUIRED')
              total = page.totalItems
              for (const { entry } of list.entries) {
                if (!entry?.id || entry.association?.assocType !== 'cm:contains' || rootSeen.has(entry.id)) throw fail('OFFICIAL_REVIEW_CLASSIFICATION_REQUIRED')
                rootSeen.add(entry.id)
                if (seen.has(entry.id)) continue
                seen.add(entry.id)
                if (seen.size > 10000) throw fail('OFFICIAL_REVIEW_CLASSIFICATION_REQUIRED')
                const n = (await request(`/nodes/${encodeURIComponent(entry.id)}?include=properties`, serviceAuthorization)).entry
                if (n?.id !== entry.id) throw fail('OFFICIAL_REVIEW_CLASSIFICATION_REQUIRED')
                if (!n.isFile) continue
                const envelope = parseAssignments(n.properties?.['gd:asignaciones'], n.id)
                if (reviewed?.binding.originalDocumentId === n.id) await assertObligationWriteAllowed(settings, n.id, envelope, dependency.toLowerCase(), fetchImpl)
                for (const o of envelope.reviewOperations || []) {
                  if (o.phase === 'COMMITTED') continue
                  if (!reviewed) throw fail('OFFICIAL_REVIEW_CLASSIFICATION_REQUIRED')
                  if (o.action !== 'EMIT') continue
                  const current = n.id === reviewed.binding.originalDocumentId && o.processId === reviewed.binding.processId && o.actorUserId === actorId
                  const p = envelope.reviewProcesses?.find((p) => p.id === o.processId)
                  const liveKey = `${o.actorUserId}:${reviewedEmissionKey(n.id, o.processId, p?.approval?.eventId)}`
                  if (!current && !(o.phase === 'PREPARED' && reviewRequests.has(liveKey))) throw fail('OFFICIAL_REVIEW_RECONCILIATION_REQUIRED', 409)
                }
                const snapshots = [...(envelope.reviewOperations || []).map((o) => o.snapshot), ...(envelope.reviewProcesses || []).flatMap((p) => [p.snapshot, ...p.events.map((e) => e.snapshot || e.review?.snapshot)])]
                if (!reviewed && snapshots.some((s) => s?.contentSha256 === canonical.pdfSha256)) throw fail('OFFICIAL_REVIEW_SERVICE_REQUIRED', 403)
                // A different hash is not evidence that an uploaded PDF is
                // unrelated: changing one byte cannot exempt it from review.
                // Existing emission retries were reconciled above and remain usable.
                if (!reviewed && (envelope.reviewProcesses?.length || envelope.reviewOperations?.length)) throw fail('OFFICIAL_REVIEW_CLASSIFICATION_REQUIRED', 409)
              }
              skip += list.entries.length
              if (skip > total || page.hasMoreItems !== (skip < total)) throw fail('OFFICIAL_REVIEW_CLASSIFICATION_REQUIRED')
              if (!list.pagination.hasMoreItems) break
              if (!list.entries.length || skip > 10000) throw fail('OFFICIAL_REVIEW_CLASSIFICATION_REQUIRED')
            }
          }
        }
        if (reviewed && stableJson(await reviewed.authorize()) !== stableJson(reviewed.binding)) throw fail('OFFICIAL_APPROVAL_CHANGED', 409)
        // A single reference instant drives all temporal fields of a new issue.
        // Replays use their persisted cycle/date, never the current clock.
        const referenceTime = previous ? null : clock()
        const context = { actorId, code: previous?.documentCode || issuerIdentity.code, legacyDocumentCode: issuerIdentity.legacyCode, folder, name, hash, authorization, request, reader, lookup, draft, verifyDraft,
          selection: deliverySelection, createdAt: previous ? undefined : referenceTime.toISOString(),
          assertReview: async () => {
            const live = await revalidateInstitutionalIdentity(settings, session, fetchImpl)
            if (stableJson(await resolveDocumentIssuerWithService(settings, live, fetchImpl)) !== stableJson(issuerIdentity)) throw fail('DOCUMENT_ISSUER_CODE_CONFLICT', 409)
            if (reviewed && stableJson(await reviewed.authorize()) !== stableJson(reviewed.binding)) throw fail('OFFICIAL_APPROVAL_CHANGED', 409)
          },
          descriptive: descriptiveMetadata({ ...canonical, dependency }, previous ? existing.properties?.['gd:fechaDocumento'] : emissionDate(referenceTime)),
          verifyContent: async (record) => {
            let response
            try { response = await fetchImpl(settings.alfrescoTarget + core + `/nodes/${encodeURIComponent(record.documentId)}/content`, {
              method: 'GET', redirect: 'error', signal: AbortSignal.timeout(20000), headers: { Authorization: authorization },
            }) } catch { throw fail('OFFICIAL_CONTENT_VERIFICATION_FAILED', 502) }
            if (!response.ok || sha256(Buffer.from(await response.arrayBuffer())) !== canonical.pdfSha256) throw fail('OFFICIAL_CONTENT_VERIFICATION_FAILED', 502)
          },
          distribute: async (record) => {
            const distribute = async () => {
              if (continuous && settings.documentWriteAcceptance.readOnlyDocumentIds.has(record.documentId)) {
                throw fail('OFFICIAL_CONTINUOUS_DOCUMENT_READ_ONLY', 403)
              }
              const actual = (await request(`/nodes/${encodeURIComponent(record.documentId)}?include=properties,permissions`, authorization)).entry
              if (actual?.id !== record.documentId || actual.parentId !== (draft?.parentId || folder) ||
                  !reviewed && actual.createdByUser?.id !== actorId) throw fail('OFFICIAL_CREATED_NODE_SCOPE_REJECTED', 403)
              await assertObligationWriteAllowed(settings, actual.id, parseAssignments(actual.properties?.['gd:asignaciones'], actual.id), recipientDependency.toLowerCase(), fetchImpl)
              if (deliverySelection && !deliveryMatches(JSON.parse(actual.properties['gd:identidadEmision']).delivery, deliverySelection, record)) {
                throw fail('OFFICIAL_DESCRIPTIVE_METADATA_MISMATCH', 409)
              }
              if (scopedOfficeDistribution) {
                await ensureReceipt(record.documentId, recipientFolder, (path, options) => directRequest(path, serviceAuthorization, options))
                return
              }
              const personalTargets = deliverySelection?.userFolderTargets || []
              const requiredReaders = [recipientGroup, ...personalTargets.map(target => target.userId)]
              if (!requiredReaders.every(reader => hasInstitutionalRead(actual.permissions, reader))) {
                throw Object.assign(fail('OFFICIAL_RECIPIENT_NODE_READ_REQUIRED', 409), { emittedNodeId: record.documentId })
              }
              const contains = async folderId => {
                let count = 0
                for (;;) {
                  const list = (await request(`/nodes/${encodeURIComponent(folderId)}/children?where=%28assocType%3D%27cm%3Acontains%27%29&include=association&maxItems=100&skipCount=${count}`, serviceAuthorization)).list
                  if (!Array.isArray(list?.entries) || typeof list.pagination?.hasMoreItems !== 'boolean') throw fail('OFFICIAL_INVALID_RESPONSE', 502)
                  if (list.entries.some(({ entry }) => entry.id === record.documentId && entry.association?.assocType === 'cm:contains')) return true
                  if (!list.pagination.hasMoreItems) return false
                  if (!list.entries.length) throw fail('OFFICIAL_INVALID_RESPONSE', 502)
                  count += list.entries.length
                }
              }
              for (const folderId of new Set([recipientFolder, ...personalTargets.map(target => target.id)])) {
                if (!await contains(folderId)) {
                  try { await request(`/nodes/${encodeURIComponent(folderId)}/secondary-children`, serviceAuthorization, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ childId: record.documentId, assocType: 'cm:contains' }) }) }
                  catch (error) { if (error.status !== 409) throw error }
                }
                if (!await contains(folderId)) throw fail('DIRECTOR_MULTIFILING_PARTIAL', 502)
              }
            }
            if (!distributing || institutionalReceipt) return
            if (!draft) return withDocument(record.documentId, distribute, { wait: false })
            // Proposal updates and emission share the original document queue.
            return distribute()
          } }
        const payload = { ...canonical, file: input.file, context, requestKey: input.requestKey }
        // Replays retain their recorded cycle even across the January 2 boundary.
        const scope = { documentCode: context.code, documentType: input.documentType, sequence: previous ? previous.sequence : sequence }
        const result = await withSequence(numberingSeriesKey({ ...scope, cycle: 0 }), () =>
          issuer({ ...scope, requestKey: input.requestKey, payload,
            now: previous ? new Date(Date.UTC(previous.cycle, 6, 1)) : referenceTime }))
        const entry = (await request(`/nodes/${encodeURIComponent(result.documentId)}?include=properties`, authorization)).entry
        uncertain.delete(name)
        if (institutionalReceipt) return directDistribution(entry, {
          source: folder, destination: recipientFolder, dependency: recipientDependency, serviceAuthorization,
        })
        return { emittedEntry: entry, receivedEntry: distributing ? entry : null, distributed: distributing, officialEmission: true, metadataWarnings: [...officialEmissionMetadataWarnings] }
      } catch (error) {
        if (error.cause?.message === 'OFFICIAL_RECIPIENT_NODE_READ_REQUIRED') {
          error.message = error.cause.message
          error.emittedNodeId = error.cause.emittedNodeId
          error.status = 409
        }
        if (error.message === 'OFFICIAL_RECIPIENT_NODE_READ_REQUIRED') uncertain.add(name)
        if (uncertain.has(name) || error.message === 'NUMBERING_RESULT_UNCERTAIN') { error.uncertain = true; error.status = error.status === 409 ? 409 : 502 }
        throw error
      } finally { active-- }
    })
    // The review transaction already holds the original. Never wait for a
    // second document while another workflow could be waiting for that original.
    return reviewed && draft ? withDocument(draft.id, runIssue, { wait: false }) : runIssue()
  }
  return { issue: (session, input) => issue(session, input), retryDirectDistribution,
    officeReceiptAvailable: async (session, dependency) => {
      try { await directDestination(session, dependency); return true }
      catch { return false }
    },
    formalizeDraft: async (session, input) => {
      assertWriter()
      if (!withDocument || !input?.documentId) throw fail('OFFICIAL_DRAFT_WRITE_REQUIRES_SHARED_QUEUE')
      if (continuous && settings.documentWriteAcceptance.readOnlyDocumentIds.has(input.documentId)) {
        throw fail('OFFICIAL_CONTINUOUS_DOCUMENT_READ_ONLY', 403)
      }
      return withDocument(input.documentId, async () => {
        await assertNoPendingDraftVersion(settings, input.documentId)
        const policy = officialDraftPolicy(settings, session.dependency)
        const draft = await readOfficialDraft(settings, session, input.documentId, policy, fetchImpl)
        return issue(session, { requestKey: input.requestKey, title: draft.title, description: draft.description,
          documentType: draft.documentType, documentPeriod: input.documentPeriod, priority: input.priority,
          recipientDependency: input.recipientDependency || '', receiptCategory: input.receiptCategory || '', file: draft.bytes }, null, input)
      })
    },
    // Internal function capability, never a JSON flag or HTTP argument.
    issueReviewed: async (session, input, authorize, { existingOnly = false } = {}) => {
      if (typeof authorize !== 'function') throw fail('OFFICIAL_REVIEW_SERVICE_REQUIRED', 403)
      const key = `${session?.alfresco?.id}:${input.requestKey}`
      reviewRequests.set(key, (reviewRequests.get(key) || 0) + 1)
      try {
        const binding = await authorize()
        if (!binding || Object.keys(binding).sort().join(',') !== 'approvalEventId,contentSha256,metadataSha256,originalDocumentId,processId,proposalDocumentId,versionId' || binding.contentSha256 !== sha256(input.file) ||
            input.requestKey !== reviewedEmissionKey(binding.originalDocumentId, binding.processId, binding.approvalEventId)) throw fail('OFFICIAL_APPROVAL_CHANGED', 409)
        return await issue(session, input, { binding, authorize, existingOnly })
      } finally {
        const count = reviewRequests.get(key) - 1
        if (count) reviewRequests.set(key, count); else reviewRequests.delete(key)
      }
    }, release: () => {
      if (!active && (continuous || !uncertain.size)) {
        releaseLease()
        releaseLease = () => {}
      }
    },
    status: () => ({ enabled: writerEnabled(), uncertain: uncertain.size, active }) }
}

export function hasInstitutionalRead(permissions, groupId) {
  if (!permissions || typeof permissions.isInheritanceEnabled !== 'boolean') return false
  const entries = [...(permissions.locallySet || []), ...(permissions.isInheritanceEnabled ? permissions.inherited || [] : [])].filter((p) => p.authorityId === groupId)
  return !entries.some((p) => p.accessStatus === 'DENIED') && entries.some((p) => p.accessStatus === 'ALLOWED' && ['Consumer', 'Contributor', 'Collaborator', 'Editor', 'Coordinator'].includes(p.name))
}
