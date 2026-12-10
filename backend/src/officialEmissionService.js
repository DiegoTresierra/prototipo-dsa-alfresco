import { assertDescriptiveModel, descriptiveMetadata, emissionDate, verifyDescriptiveMetadata } from './emissionDescriptiveMetadata.js'
import fs from 'node:fs'
import { createAlfrescoNumberedIssuer, createInstitutionalEmissionReader } from './alfrescoNumbering.js'
import { decodeEmissionMetadata, encodeEmissionMetadata, assertEmissionModel, parseOfficialNumber } from './officialEmissionContract.js'
import { numberingScope } from './numberingStore.js'
import { createDocumentQueue } from './documentQueue.js'
import { validatePilotEnvironment, acquirePilotLease } from './dispatchPilot.js'
import { isServiceIdentity, revalidateInstitutionalIdentity } from './institutionalIdentity.js'
import { stableJson, sha256, validateReconciliation } from './emissionReconciliation.js'
import { parseAssignments } from './alfrescoDispatchRepository.js'
import { assertObligationWriteAllowed } from './closedInterventionPolicy.js'
import { resolveDocumentIssuerWithService } from './documentIssuer.js'
import { assertNoPendingDraftVersion, readOfficialDraft, verifyOfficialDraft, fileOfficialDraft, officialDraftPolicy } from './officialDrafts.js'
import { createOfficialNumberingIntent } from './officialNumberingIntent.js'
import { continuousEmissionProfile, isBoundedWriteProfile, isEmissionCodeAllowed } from './documentWriteAcceptance.js'
import { createSharedOfficialNumbering } from './sharedOfficialNumbering.js'
import { assertDocumentType } from './documentTypeCatalog.js'
import { proposalMetadataHash, verifyProposalPdf } from './responseReview.js'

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
export const officialInstitutionalEmissionAck = 'exclusive-writer-institutional-official-emission'
export const officialEmissionMetadataWarnings = Object.freeze(['DOCUMENT_PRIORITY_NOT_PERSISTED', 'ACADEMIC_PERIOD_NOT_PERSISTED'])
export const officialEmissionName = (actorId, requestKey) => `emission-${sha256(stableJson({ actorId, requestKey }))}.pdf`
export const reviewedEmissionKey = (originalId, processId, approvalEventId) => `review-${sha256(stableJson([originalId, processId, approvalEventId]))}`
export function officialEmissionPayload(actorId, code, input, review = null) {
  return { version: 1, actorId, code, title: input.title.trim(), description: input.description.trim(), documentType: input.documentType.trim(),
    documentPeriod: input.documentPeriod.trim(), priority: input.priority, recipientDependency: String(input.recipientDependency || '').toUpperCase(),
    receiptCategory: input.receiptCategory || '', pdfSha256: sha256(input.file), ...(review ? { review } : {}) }
}
export const officialEmissionPayloadHash = (actorId, code, input, review = null) => sha256(stableJson(officialEmissionPayload(actorId, code, input, review)))

export function createOfficialEmissionService(settings, fetchImpl = (...args) => globalThis.fetch(...args), clock = () => new Date(), withDocument, sharedCoordinator) {
  const pilot = settings.officialEmission || {}
  let active = 0
  const uncertain = new Set()
  // Runtime liveness only, never numbering/authorization truth. After restart,
  // unconfirmed journals are not considered active and block new allocations.
  const reviewRequests = new Map()
  let releaseLease = () => {}
  const continuous = settings.dispatchPilot.writeProfile === continuousEmissionProfile
  const scopedEmission = continuous || settings.dispatchPilot.writeProfile === 'dev-acceptance'
  let shared
  let exclusion = async () => false
  if (pilot.writesEnabled) {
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
      const pendingPath = pilot.leasePath + '.pending-numbering'
      if (fs.existsSync(pilot.leasePath) || fs.existsSync(pendingPath) && fs.readdirSync(pendingPath).length) {
        throw fail('OFFICIAL_LEGACY_WRITER_OR_INTENT_PRESENT')
      }
      shared = sharedCoordinator || createSharedOfficialNumbering(settings.alfrescoTarget, pilot.sharedDatabase)
      if (!sharedCoordinator) releaseLease = shared.close
    } else {
      releaseLease = acquirePilotLease({ ...settings, dispatchPersistence: 'alfresco', dispatchPilot: { ...settings.dispatchPilot, leasePath: pilot.leasePath } }, 'emit')
    }
  }
  const withRequest = shared ? (key, run) => shared.withClaim('request', key, run) : createDocumentQueue()
  const withSequence = shared ? (key, run) => shared.withClaim('sequence', key, run) : createDocumentQueue()
  const pending = shared || (pilot.writesEnabled ? createOfficialNumberingIntent(settings.alfrescoTarget, pilot.leasePath) : undefined)
  // One issuer/queue shared by ALL sessions. Context is supplied in payload.
  const issuer = createAlfrescoNumberedIssuer({
    pending,
    assertReady: async () => {}, // per-request model/ACL/preflight below, no activation bypass
    reconcile: async ({ payload, requestKey }) => {
      const { context } = payload
      const entry = await context.lookup()
      shared?.assertAttempt(requestKey, context, entry?.id)
      if (!entry) return { state: 'absent' }
      const record = decodeEmissionMetadata(entry)
      if (record.actorId !== context.actorId || record.requestKey !== requestKey || record.payloadHash !== context.hash || record.documentCode !== context.code) throw fail('NUMBERING_RETRY_CONFLICT', 409)
      return { state: 'completed', record }
    },
    list: (scope, payload) => payload.context.reader.list(scope),
    emit: async (allocation, payload) => {
      const c = payload.context
      await c.assertReview?.()
      uncertain.add(c.name)
      const properties = encodeEmissionMetadata({ ...allocation, actorId: c.actorId, payloadHash: c.hash })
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
      await payload.context.verifyContent(record)
    },
  })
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
      throw error
    }
    return body
  }

  async function directDestination(session) {
    if (!pilot.writesEnabled) throw fail('OFFICIAL_EMISSION_WRITES_DISABLED')
    if (session?.authorizationStatus !== 'active' || session.functionalRole !== 'direccion' ||
        String(session.dependency).toUpperCase() !== 'DTI' || !session.authorization || !session.alfresco?.id ||
        isServiceIdentity(settings, session.alfresco.id) ||
        !session.capabilities?.includes('documents:read') || !session.capabilities.includes('documents:write')) {
      throw fail('OFFICIAL_DIRECTION_REQUIRED', 403)
    }
    if (isBoundedWriteProfile(settings.dispatchPilot.writeProfile) && pilot.draftFolders?.DTI && pilot.directWritesEnabled !== true) {
      throw fail('OFFICIAL_DRAFT_REQUIRED', 409)
    }
    if (scopedEmission && !isEmissionCodeAllowed(settings.documentWriteAcceptance, 'DTI', 'DTI')) {
      throw fail('OFFICIAL_EMISSION_SCOPE_NOT_ALLOWED', 403)
    }
    const source = settings.officeInboxNodeIds?.DTI?.emitidos
    const destination = settings.officeInboxNodeIds?.DSA?.porAtender
    const group = settings.officeGroupIds?.DSA
    if (!source || !destination || !group || source === destination) throw fail('OFFICE_INBOX_MAPPING_REQUIRED')
    const service = settings.distributionService
    if (!service?.username || !service.password || /^(admin|administrator)$/i.test(service.username)) {
      throw fail('DISTRIBUTION_SERVICE_NOT_CONFIGURED')
    }
    await revalidateInstitutionalIdentity(settings, session, fetchImpl)
    return { source, destination, group, serviceAuthorization: `Basic ${Buffer.from(`${service.username}:${service.password}`).toString('base64')}` }
  }

  async function directDistribution(entry, target, retrying) {
    const nodePath = '/nodes/' + encodeURIComponent(entry.id)
    const send = async () => {
      if (shared && settings.documentWriteAcceptance.readOnlyDocumentIds.has(entry.id)) {
        throw fail('OFFICIAL_CONTINUOUS_DOCUMENT_READ_ONLY', 403)
      }
      if (retrying) {
        await assertObligationWriteAllowed(settings, entry.id, parseAssignments(entry.properties?.['gd:asignaciones'], entry.id), 'dsa', fetchImpl)
      }
      try {
        const association = await directRequest('/nodes/' + encodeURIComponent(target.destination) + '/secondary-children', target.serviceAuthorization, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ childId: entry.id, assocType: 'cm:contains' }),
        })
        if (association?.entry?.childId && association.entry.childId !== entry.id) throw fail('DIRECTOR_MULTIFILING_PARTIAL', 502)
      } catch (error) {
        if (error.status !== 409) throw error
        for (let skip = 0; ;) {
          const parents = (await directRequest(nodePath + `/parents?include=association&maxItems=100&skipCount=${skip}`, target.serviceAuthorization)
            .catch(() => null))?.list
          if (!Array.isArray(parents?.entries)) throw error
          if (parents.entries.some(({ entry: parent }) => parent.id === target.destination &&
              parent.association?.assocType === 'cm:contains' && parent.association.isPrimary === false)) return
          if (!parents.pagination?.hasMoreItems || !parents.entries.length) throw error
          skip += parents.entries.length
        }
      }
    }
    const result = { officialEmission: true, emissionConfirmed: true, emittedEntry: entry,
      number: parseOfficialNumber(entry.properties?.['gd:numero']), metadataWarnings: [...officialEmissionMetadataWarnings] }
    try {
      if (withDocument && (shared || settings.documentClosure?.independentFolderId)) await withDocument(entry.id, send)
      else await send()
      return { ...result, distributed: true, receivedEntry: entry }
    } catch (error) {
      return { ...result, distributed: false, distributionPending: true, receivedEntry: null,
        distributionError: error.alfrescoError || error.message, distributionStatus: error.status || 502 }
    }
  }

  async function issueDirect(session, input, canonical) {
    const target = await directDestination(session)
    const { actorId, code, documentType } = canonical
    const name = officialEmissionName(actorId, input.requestKey)
    const hash = sha256(stableJson(canonical))
    const context = { actorId, hash }
    const sourcePath = '/nodes/' + encodeURIComponent(target.source)
    const lookup = async () => {
      try {
        const result = await directRequest(sourcePath + '?relativePath=' + encodeURIComponent(name) + '&include=properties,permissions', session.authorization)
        if (!result?.entry?.id) throw fail('OFFICIAL_INVALID_RESPONSE', 502)
        return result.entry
      } catch (error) {
        if (error.status !== 404) throw error
        return null
      }
    }
    const entry = await withSequence(stableJson([code, documentType]), async () => {
      const reconcile = async (node) => {
        const record = decodeEmissionMetadata(node)
        if (record.actorId !== actorId || record.requestKey !== input.requestKey || record.payloadHash !== hash ||
            record.documentCode !== code || record.documentType !== documentType || node.parentId !== target.source) {
          throw fail('NUMBERING_RETRY_CONFLICT', 409)
        }
        try { await pending.confirm(record, { context }, record) }
        catch { return { ...node, numberingCleanupPending: true } }
        return node
      }
      const existing = await lookup()
      shared?.assertAttempt(input.requestKey, context, existing?.id)
      if (existing) return reconcile(existing)
      if (input.reconcileOnly) throw Object.assign(fail('NUMBERING_RESULT_UNCERTAIN', 409), { uncertain: true })
      const now = clock()
      const scope = numberingScope(code, documentType, now)
      try { await pending.check(scope, { context }) }
      catch (error) { throw Object.assign(error, { uncertain: true }) }
      let maximum = shared?.maximum(scope) || 0
      let total
      if (shared) {
        const reader = (await directRequest('/people/-me-', target.serviceAuthorization))?.entry
        if (reader?.id !== settings.distributionService.username || reader.enabled !== true || reader.capabilities?.isAdmin !== false) {
          throw fail('OFFICIAL_SERVICE_IDENTITY_REJECTED', 403)
        }
      }
      for (let skip = 0; ;) {
        const list = (await directRequest(sourcePath + `/children?include=properties&maxItems=100&skipCount=${skip}`,
          shared ? target.serviceAuthorization : session.authorization))?.list
        const page = list?.pagination
        if (!Array.isArray(list?.entries) || page?.skipCount !== skip || page.count !== list.entries.length ||
            !Number.isSafeInteger(page.totalItems) || total !== undefined && page.totalItems !== total ||
            skip + page.count > page.totalItems || page.hasMoreItems !== (skip + page.count < page.totalItems) ||
            page.hasMoreItems && page.count === 0) {
          throw fail('NUMBERING_INVALID_REPOSITORY_RESPONSE', 502)
        }
        total = page.totalItems
        for (const { entry: node } of list.entries) {
          if (!node?.isFile) throw fail('NUMBERING_COVERAGE_NOT_VERIFIED', 409)
          const properties = node.properties || {}
          const type = properties['gd:tipoDocumental'], issuerCode = properties['gd:codigoDocumental'], cycle = properties['gd:cicloDocumental']
          if (type && issuerCode && Number.isSafeInteger(cycle) && (type !== documentType || issuerCode !== code || cycle !== scope.cycle)) continue
          if (type !== documentType || issuerCode !== code || cycle !== scope.cycle) {
            throw fail('OFFICIAL_NUMBER_RECONCILIATION_REQUIRED', 409)
          }
          maximum = Math.max(maximum, parseOfficialNumber(properties['gd:numero']))
        }
        if (!page.hasMoreItems) break
        skip += page.count
      }
      const allocation = { ...scope, number: maximum + 1, requestKey: input.requestKey }
      const properties = { 'cm:title': canonical.title, 'cm:description': canonical.description,
        ...encodeEmissionMetadata({ ...allocation, actorId, payloadHash: hash }),
        ...descriptiveMetadata({ ...canonical, dependency: 'DTI' }, emissionDate(now)) }
      const identity = JSON.parse(properties['gd:identidadEmision'])
      properties['gd:identidadEmision'] = JSON.stringify({ ...identity, deliveryFolder: target.destination })
      const form = emissionForm(input.file, name, properties)
      await pending.begin(scope, { context }, allocation)
      let created
      try {
        created = (await directRequest(sourcePath + '/children?autoRename=false&include=properties,permissions', session.authorization, {
          method: 'POST', body: form,
        }))?.entry
        if (!created?.id) throw fail('OFFICIAL_INVALID_RESPONSE', 502)
      } catch (error) {
        const rejected = error.upstreamRejected && error.status < 500 && error.status !== 408
        if (!rejected || error.status === 409) {
          let found
          try { found = await lookup() }
          catch { if (!rejected) throw Object.assign(error, { uncertain: true }) }
          if (found) return reconcile(found)
        }
        if (rejected) {
          try {
            if (shared) shared.abort(scope, { context }, allocation)
            else await pending.confirm(scope, { context }, allocation)
          }
          catch { error.numberingCleanupPending = true }
        }
        else error.uncertain = true
        throw error
      }
      try { await pending.confirm(scope, { context }, { ...allocation, documentId: created.id }) }
      catch { created = { ...created, numberingCleanupPending: true } }
      return { ...created, properties: { ...created.properties, ...properties } }
    })
    return directDistribution(entry, target, false)
  }

  async function retryDirectDistribution(session, { nodeId, requestKey }) {
    const target = await directDestination(session)
    if (typeof nodeId !== 'string' || !/^[a-zA-Z0-9-]{1,250}$/.test(nodeId) ||
        typeof requestKey !== 'string' || !/^[A-Za-z0-9:_-]{1,200}$/.test(requestKey)) throw fail('OFFICIAL_INVALID_REQUEST', 400)
    active++
    try {
      const entry = (await directRequest('/nodes/' + encodeURIComponent(nodeId) + '?include=properties,permissions', session.authorization))?.entry
      const record = decodeEmissionMetadata(entry)
      const actorId = session.alfresco.id
      const identity = JSON.parse(entry.properties['gd:identidadEmision'])
      if (entry.id !== nodeId || entry.parentId !== target.source || entry.name !== officialEmissionName(actorId, requestKey) ||
          record.actorId !== actorId || record.requestKey !== requestKey || record.documentCode !== 'DTI' ||
          identity.deliveryFolder !== target.destination || entry.properties['gd:dependenciaDestino'] !== 'DSA') {
        throw fail('OFFICIAL_CREATED_NODE_SCOPE_REJECTED', 403)
      }
      return await directDistribution(entry, target, true)
    } finally { active-- }
  }

  async function issue(session, input, reviewed = null, draftInput = null) {
    if (session?.authorizationStatus !== 'active' || !['direccion', 'jefe-unidad', 'especialista'].includes(session.functionalRole) ||
        !session.capabilities?.includes('documents:write') || !session.capabilities?.includes('documents:read')) throw fail('OFFICIAL_DIRECTION_REQUIRED', 403)
    if (!pilot.writesEnabled) throw fail('OFFICIAL_EMISSION_WRITES_DISABLED')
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
    const acceptedKeys = ['requestKey', 'title', 'description', 'documentType', 'documentPeriod', 'priority', 'recipientDependency', 'receiptCategory', 'file', 'reconcileOnly',
      'recipientUserId', 'recipientName', 'recipientRole', 'recipientUnit', 'recipientUnitId', 'recipientPositionId', 'recipientInboxNodeId', 'specificRecipientUserId', 'deliveryMode']
    if (Object.keys(input).some(k => !acceptedKeys.includes(k)) ||
        ['recipientUserId', 'recipientName', 'recipientRole', 'recipientUnit', 'recipientUnitId', 'recipientPositionId', 'recipientInboxNodeId', 'specificRecipientUserId']
        .some(k => input[k] != null && input[k] !== '') ||
        input.deliveryMode != null && !['', 'NO_RECIPIENT'].includes(input.deliveryMode)) throw fail('OFFICIAL_INVALID_REQUEST', 400)
    const actorId = session.alfresco?.id
    if (!actorId || !session.authorization) throw fail('OFFICIAL_DIRECTION_REQUIRED', 403)
    if (!Buffer.isBuffer(input.file) || input.file.length < 5 || input.file.length > 20 * 1024 * 1024 || input.file.subarray(0, 5).toString() !== '%PDF-') throw fail('PDF_UPLOAD_REQUIRED', 400)
    if (!/^[A-Za-z0-9:_-]{1,200}$/.test(input.requestKey || '') || typeof input.title !== 'string' || !input.title.trim() || input.title.length > 500 ||
        typeof input.description !== 'string' || input.description.length > 10000 || typeof input.documentType !== 'string' || !input.documentType.trim() || input.documentType.length > 100 ||
        typeof input.documentPeriod !== 'string' || !input.documentPeriod.trim() || input.documentPeriod.length > 40 || !['Normal', 'Alta', 'Urgente'].includes(input.priority)) throw fail('OFFICIAL_INVALID_REQUEST', 400)
    if (!reviewed && !draftInput && session.functionalRole === 'direccion' && String(session.dependency).toUpperCase() === 'DTI' &&
        String(input.recipientDependency).toUpperCase() === 'DSA' && input.receiptCategory === 'por-atender') {
      active++
      try {
        return await withRequest(officialEmissionName(actorId, input.requestKey), () =>
          issueDirect(session, input, officialEmissionPayload(actorId, 'DTI', input)))
      }
      finally { active-- }
    }
    if (input.reconcileOnly) throw fail('OFFICIAL_INVALID_REQUEST', 400)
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
    if (identity.authorizationStatus !== 'active' || identity.dependency !== dependency || !['DTI', 'DSA'].includes(dependency)) throw fail('OFFICIAL_DIRECTION_REQUIRED', 403)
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
    if (!folder || distributing && (!['DTI', 'DSA'].includes(recipientDependency) || recipientDependency === dependency || !['por-atender', 'por-conocimiento'].includes(category) || !recipientFolder || !recipientGroup) || !distributing && category) throw fail('DIRECTOR_RECIPIENT_NOT_ALLOWED', 403)
    // Non-Direction own emission does not authorize bypassing the response review circuit.
    if (identity.functionalRole !== 'direccion' && distributing) throw fail('DOCUMENT_DISTRIBUTION_AUTHORITY_PENDING', 403)
    let draft = null
    let verifyDraft
    if (draftInput) {
      const policy = officialDraftPolicy(settings, dependency)
      draft = await readOfficialDraft(settings, session, draftInput.documentId, policy, fetchImpl)
      if (draft.versionId !== draftInput.expectedVersionId || draft.contentSha256 !== sha256(input.file) ||
          draft.title !== input.title || draft.description !== input.description || !policy.directTypes.includes(input.documentType)) {
        throw fail('OFFICIAL_DRAFT_POLICY_OR_VERSION_CHANGED', 409)
      }
      verifyDraft = () => verifyOfficialDraft(settings, session, draft, fetchImpl)
    } else if (reviewed) {
      const proposalFolder = settings.proposalFolderNodeIds?.[dependency]
      const proposalId = reviewed.binding?.proposalDocumentId
      if (!proposalFolder || typeof proposalId !== 'string' || !/^[A-Za-z0-9-]{1,250}$/.test(proposalId)) {
        throw fail('OFFICIAL_REVIEW_PROPOSAL_FOLDER_REQUIRED', 503)
      }
      if (shared && settings.documentWriteAcceptance.readOnlyDocumentIds.has(proposalId)) {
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
      ...(draft && !reviewed ? { draft: draft.binding } : {}) }
    const hash = sha256(stableJson(canonical))
    const name = officialEmissionName(actorId, input.requestKey)
    return withRequest(name, async () => {
      active++
      try {
        const source = (await request(`/nodes/${encodeURIComponent(folder)}?include=allowableOperations`, authorization)).entry
        if (source?.id !== folder || source.isFolder !== true || !source.allowableOperations?.includes('create')) throw fail('OFFICIAL_EMITIDOS_CREATE_FORBIDDEN', 403)
        if (distributing) {
          const target = (await request(`/nodes/${encodeURIComponent(recipientFolder)}?include=allowableOperations`, serviceAuthorization)).entry
          if (target?.id !== recipientFolder || !target.isFolder || !target.allowableOperations?.includes('create')) throw fail('DIRECTOR_MULTIFILING_PERMISSION_REQUIRED', 403)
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

        const catalogResponse = await fetchImpl(
          settings.alfrescoTarget + '/alfresco/api/-default-/private/alfresco/versions/1/cmm/gd_uac/aspects/clasificacion',
          {
            method: 'GET',
            redirect: 'error',
            signal: AbortSignal.timeout(15000),
            headers: {
              Accept: 'application/json',
              Authorization: serviceAuthorization,
            },
          }
        )

        if (!catalogResponse.ok) {
          throw fail('DOCUMENT_TYPE_CATALOG_UNAVAILABLE')
        }

        const catalogAspect = (await catalogResponse.json()).entry
        const typeProperties = catalogAspect?.properties?.filter(
          property => property.name === 'tipoDocumental'
        )

        if (typeProperties?.length !== 1) {
          throw fail('DOCUMENT_TYPE_MODEL_REQUIRED')
        }

        try {
          assertDocumentType({
            properties: {
              'gd:tipoDocumental': typeProperties[0],
            },
          }, input.documentType)
        } catch (error) {
          if (error.message.startsWith('DOCUMENT_TYPE_')) {
            throw fail(error.message, error.status)
          }
          throw error
        }

        const reader = createInstitutionalEmissionReader({ folderId: folder, get: (path) => request(path, serviceAuthorization), modelProperties: model.properties,
          decode: async (node) => await exclusion(node) ? null : decodeEmissionMetadata(node) })
        const lookup = async () => {
          const matches = new Map()
          if (draft) {
            const node = await verifyDraft()
            if (['gd:numero', 'gd:cicloDocumental', 'gd:identidadEmision', 'gd:codigoDocumental'].some(key => node.properties?.[key] != null)) matches.set(node.id, node)
          }
          // Actor/key identity is global to institutional Emitidos, even if the
          // actor later changes dependency. Any failed GET blocks reconciliation.
          for (const dep of ['DTI', 'DSA']) {
            const root = settings.officeInboxNodeIds[dep].emitidos
            try {
              const entry = (await request(`/nodes/${encodeURIComponent(root)}?relativePath=${encodeURIComponent(name)}&include=properties`, serviceAuthorization)).entry
              if (!entry?.id) throw fail('OFFICIAL_INVALID_RESPONSE', 502)
              matches.set(entry.id, entry)
            } catch (error) { if (error.status !== 404) throw error }
          }
          if (matches.size > 1) throw fail('NUMBERING_RETRY_CONFLICT', 409)
          return [...matches.values()][0] || null
        }
        const existing = await lookup()
        let previous
        if (existing) {
          previous = decodeEmissionMetadata(existing)
          if (previous.actorId !== actorId || previous.requestKey !== input.requestKey || previous.payloadHash !== hash || previous.documentCode !== code) throw fail('NUMBERING_RETRY_CONFLICT', 409)
        }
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
        const context = { actorId, code, folder, name, hash, authorization, request, reader, lookup, draft, verifyDraft,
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
              if (shared && settings.documentWriteAcceptance.readOnlyDocumentIds.has(record.documentId)) {
                throw fail('OFFICIAL_CONTINUOUS_DOCUMENT_READ_ONLY', 403)
              }
              const actual = (await request(`/nodes/${encodeURIComponent(record.documentId)}?include=properties,permissions`, authorization)).entry
              if (actual?.id !== record.documentId || actual.parentId !== (draft?.parentId || folder) ||
                  !reviewed && actual.createdByUser?.id !== actorId) throw fail('OFFICIAL_CREATED_NODE_SCOPE_REJECTED', 403)
              await assertObligationWriteAllowed(settings, actual.id, parseAssignments(actual.properties?.['gd:asignaciones'], actual.id), recipientDependency.toLowerCase(), fetchImpl)
              if (!hasInstitutionalRead(actual.permissions, recipientGroup)) throw Object.assign(fail('OFFICIAL_RECIPIENT_NODE_READ_REQUIRED', 409), { emittedNodeId: record.documentId })
              const contains = async () => {
                let count = 0
                for (;;) {
                  const list = (await request(`/nodes/${encodeURIComponent(recipientFolder)}/children?where=%28assocType%3D%27cm%3Acontains%27%29&include=association&maxItems=100&skipCount=${count}`, serviceAuthorization)).list
                  if (!Array.isArray(list?.entries) || typeof list.pagination?.hasMoreItems !== 'boolean') throw fail('OFFICIAL_INVALID_RESPONSE', 502)
                  if (list.entries.some(({ entry }) => entry.id === record.documentId && entry.association?.assocType === 'cm:contains')) return true
                  if (!list.pagination.hasMoreItems) return false
                  if (!list.entries.length) throw fail('OFFICIAL_INVALID_RESPONSE', 502)
                  count += list.entries.length
                }
              }
              if (!await contains()) {
                try { await request(`/nodes/${encodeURIComponent(recipientFolder)}/secondary-children`, serviceAuthorization, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ childId: record.documentId, assocType: 'cm:contains' }) }) }
                catch (error) { if (error.status !== 409) throw error }
              }
              if (!await contains()) throw fail('DIRECTOR_MULTIFILING_PARTIAL', 502)
            }
            if (!distributing) return
            if ((shared || settings.documentClosure?.independentFolderId) && withDocument && !reviewed && !draft) return withDocument(record.documentId, distribute)
            // Proposal updates and emission share the original document queue.
            return distribute()
          } }
        const payload = { ...canonical, file: input.file, context }
        // Replays retain their recorded cycle even across the January 2 boundary.
        const allocate = () => withSequence(stableJson([code, input.documentType]), () =>
          issuer({ documentCode: code, documentType: input.documentType, requestKey: input.requestKey, payload,
            now: previous ? new Date(Date.UTC(previous.cycle, 6, 1)) : referenceTime }))
        const result = shared && reviewed && draft && withDocument ? await withDocument(draft.id, allocate) : await allocate()
        const entry = (await request(`/nodes/${encodeURIComponent(result.documentId)}?include=properties`, authorization)).entry
        uncertain.delete(name)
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
  }
  return { issue: (session, input) => issue(session, input), retryDirectDistribution,
    formalizeDraft: async (session, input) => {
      if (!withDocument || !input?.documentId) throw fail('OFFICIAL_DRAFT_WRITE_REQUIRES_SHARED_QUEUE')
      if (shared && settings.documentWriteAcceptance.readOnlyDocumentIds.has(input.documentId)) {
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
      if (!active && (shared || !uncertain.size)) {
        releaseLease()
        releaseLease = () => {}
      }
    },
    status: () => ({ enabled: Boolean(pilot.writesEnabled), shared: Boolean(shared), uncertain: uncertain.size, active }) }
}

export function hasInstitutionalRead(permissions, groupId) {
  if (!permissions || typeof permissions.isInheritanceEnabled !== 'boolean') return false
  const entries = [...(permissions.locallySet || []), ...(permissions.isInheritanceEnabled ? permissions.inherited || [] : [])].filter((p) => p.authorityId === groupId)
  return !entries.some((p) => p.accessStatus === 'DENIED') && entries.some((p) => p.accessStatus === 'ALLOWED' && ['Consumer', 'Contributor', 'Collaborator', 'Editor', 'Coordinator'].includes(p.name))
}
