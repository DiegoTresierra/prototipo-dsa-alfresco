import { publishedResponses } from './finalResponse.js'
import { dependencyForDocumentCode } from './documentIdentity.js'
import { officeKey } from './officeScope.js'
import { randomUUID, createHash } from 'node:crypto'
import { buildAlfrescoUrl } from './alfrescoClient.js'
import { documentMutationQueue } from './documentQueue.js'
import { assertTrialInput, verifyTrialInstitution, verifyTrialStage } from './documentWriteTrial.js'
import { isBoundedWriteProfile } from './documentWriteAcceptance.js'
import { pilotLeaseIsHeld } from './dispatchPilot.js'
import { verifyPilotDocumentScope, verifyAttentionDocumentScope, belongsToFolder } from './dispatchPilotScope.js'
import { findInstitutionalReceipt, listInstitutionalReceipts } from './institutionalReceipt.js'
import { mapConcurrent } from './mapConcurrent.js'
import { assignmentIsActive, canAttendSession, canLinkResponse, ownsAssignment, attentionSummary } from './attentionPolicy.js'
import { documentIdentity } from './documentIdentity.js'
import { allowedRecipientRoles, dispatchRequestMatches, isDispatchUnitId } from './dispatchPolicy.js'
import { validateReviewProcesses, assertReviewResponseLink, reviewHash } from './responseReview.js'
import { decodeEmissionMetadata } from './officialEmissionContract.js'
import { listInstitutionalEmitted } from './emittedDocuments.js'
import { revalidateInstitutionalIdentity } from './institutionalIdentity.js'
import { validateProposalJournal } from './responseProposalJournal.js'
import { assertEnvelopeExtensionsPreserved, validateEnvelopeExtensions } from './envelopeExtensions.js'
import { assertObligationWriteAllowed } from './closedInterventionPolicy.js'
import { beginInstitutionalWriteIntent, verifyInstitutionalWriteIntent } from './institutionalDocumentWrite.js'

import { createDeadlineSnapshot, isValidDeadlineSnapshot } from './assignmentDeadline.js'
import { responseTimesDefaults } from './responseTimesService.js'

export const assignmentProperty = 'gd:asignaciones'
export const responsibleProperty = 'gd:responsablesActuales'
export const dependencyProperty = 'gd:dependenciasResponsablesActuales'
export const maxAssignmentBytes = 256 * 1024 // Application limit; not a claimed repository limit.
const core = '/api/-default-/public/alfresco/versions/1'
const active = (assignment) => ['ASIGNADO', 'DESPACHADO'].includes(assignment.status)
const fail = (code, status = 503) => { throw Object.assign(new Error(code), { status }) }
const text = (value) => typeof value === 'string' && value.trim().length > 0
const date = (value) => text(value) && Number.isFinite(Date.parse(value))
const unitSnapshotMatches = (unit, unitId, dependency) =>
  unit?.id === unitId && unit.dependency === dependency && text(unit.name)
const sameProjection = (actual, expected) => actual === undefined && expected.length === 0 ||
  Array.isArray(actual) && JSON.stringify([...actual].sort()) === JSON.stringify(expected)

export function parseAssignments(raw, documentId) {
  if (raw === undefined) return { schemaVersion: 1, revision: 0, documentId, dispatches: [], history: [] }
  if (typeof raw !== 'string' || Buffer.byteLength(raw) > maxAssignmentBytes) fail('DISPATCH_INVALID_ASSIGNMENTS')
  let value
  try { value = JSON.parse(raw) } catch { fail('DISPATCH_INVALID_ASSIGNMENTS') }
  if (value?.schemaVersion !== 1 || value.documentId !== documentId || !Number.isSafeInteger(value.revision) || value.revision < 0 ||
      !Array.isArray(value.dispatches) || !Array.isArray(value.history) || value.responses !== undefined && !Array.isArray(value.responses)) fail('DISPATCH_INVALID_ASSIGNMENTS')
  const ids = new Set()
  const keys = new Set()
  const assignments = new Map()
  for (const record of value.dispatches) {
    if (!record || typeof record !== 'object') fail('DISPATCH_INVALID_ASSIGNMENTS')
    const key = JSON.stringify([record.senderUserId, record.requestKey])
    if (!text(record.id) || ids.has(record.id) || keys.has(key) || record.documentId !== documentId ||
        !text(record.requestKey) || !text(record.senderUserId) || !officeKey(record.senderDependency) ||
        !['direccion', 'jefe-unidad'].includes(record.senderRole) || !text(record.instruction) || record.instruction.length > 2000 ||
        !['Normal', 'Alta', 'Urgente'].includes(record.priority) || !date(record.createdAt) || record.status !== 'ASIGNADO' ||
        !Array.isArray(record.recipients) || !record.recipients.length ||
        (record.senderRole === 'direccion' ? record.originAssignmentId !== null : !text(record.originAssignmentId))) fail('DISPATCH_INVALID_ASSIGNMENTS')
    if (record.unitId !== undefined && (!isDispatchUnitId(record.unitId) || record.senderRole !== 'direccion')) {
      fail('DISPATCH_INVALID_ASSIGNMENTS')
    }
    ids.add(record.id)
    keys.add(key)
    const users = new Set()
    for (const recipient of record.recipients) {
      if (!recipient || typeof recipient !== 'object') fail('DISPATCH_INVALID_ASSIGNMENTS')
      if (!text(recipient.id) || assignments.has(recipient.id) || !text(recipient.userId) || users.has(recipient.userId) ||
          !['direccion', 'jefe-unidad', 'especialista'].includes(recipient.functionalRole) || recipient.dependency !== record.senderDependency ||
          record.senderRole === 'jefe-unidad' && recipient.functionalRole !== 'especialista' ||
          !['ASIGNADO', 'DESPACHADO', 'ATENDIDO', 'ANULADO'].includes(recipient.status) ||
          recipient.documentId !== documentId || recipient.dispatchId !== record.id || !date(recipient.createdAt) ||
          recipient.senderUserId !== record.senderUserId || recipient.senderRole !== record.senderRole ||
          recipient.senderDependency !== record.senderDependency || recipient.originAssignmentId !== record.originAssignmentId ||
          recipient.instruction !== record.instruction) fail('DISPATCH_INVALID_ASSIGNMENTS')
      if (recipient.unitId !== record.unitId ||
          record.unitId && !unitSnapshotMatches(recipient.unit, record.unitId, record.senderDependency)) {
        fail('DISPATCH_INVALID_ASSIGNMENTS')
      }
      if (recipient.deadlineSnapshot !== undefined && (!isValidDeadlineSnapshot(recipient.deadlineSnapshot, record.priority) ||
          recipient.deadlineSnapshot.startedAt !== (recipient.assignedAt ?? recipient.createdAt))) fail('DISPATCH_INVALID_ASSIGNMENTS')
      users.add(recipient.userId)
      assignments.set(recipient.id, recipient)
      if (recipient.responses !== undefined && !Array.isArray(recipient.responses)) fail('DISPATCH_INVALID_ASSIGNMENTS')
      if (recipient.attendedAt !== undefined && (!date(recipient.attendedAt) || recipient.attendedByUserId !== recipient.userId || recipient.status !== 'ATENDIDO')) fail('DISPATCH_INVALID_ASSIGNMENTS')
      for (const response of recipient.responses || []) {
        if (!text(response.documentId) || response.documentId === documentId || response.originalDocumentId !== documentId ||
            response.linkedByUserId !== recipient.userId || !officeKey(response.emitterDependency) ||
            !text(response.emittedByUserId) || !date(response.linkedAt)) fail('DISPATCH_INVALID_ASSIGNMENTS')
      }
    }
  }
  for (const record of value.dispatches) {
    if (!record.originAssignmentId) continue
    const origin = assignments.get(record.originAssignmentId)
    if (!origin || origin.userId !== record.senderUserId || origin.functionalRole !== 'jefe-unidad' ||
        origin.dependency !== record.senderDependency || origin.dispatchId === record.id ||
        Date.parse(origin.createdAt) > Date.parse(record.createdAt)) fail('DISPATCH_INVALID_ASSIGNMENTS')
  }
  const eventIds = new Set()
  const operationKeys = new Set()
  for (const response of value.responses || []) {
    if (!text(response.documentId) || response.documentId === documentId || response.originalDocumentId !== documentId ||
        !text(response.linkedByUserId) || response.emittedByUserId !== response.linkedByUserId ||
        !officeKey(response.emitterDependency) || !date(response.linkedAt)) fail('DISPATCH_INVALID_ASSIGNMENTS')
  }
  for (const event of value.history) {
    if (!event || typeof event !== 'object') fail('DISPATCH_INVALID_ASSIGNMENTS')
    if (!text(event.id) || eventIds.has(event.id) || !text(event.actorUserId) || !date(event.at) ||
        !['DISPATCH_CREATED', 'ASSIGNMENT_ATTENDED', 'RESPONSE_LINKED', 'DOCUMENT_RESPONSE_LINKED'].includes(event.action) ||
        event.action !== 'DOCUMENT_RESPONSE_LINKED' && !ids.has(event.dispatchId) || !Array.isArray(event.assignmentIds) ||
        event.assignmentIds.some((id) => !assignments.has(id) || assignments.get(id).dispatchId !== event.dispatchId)) fail('DISPATCH_INVALID_ASSIGNMENTS')
    eventIds.add(event.id)
    if (event.action !== 'DISPATCH_CREATED') {
      const key = JSON.stringify([event.actorUserId, event.requestKey])
      if (operationKeys.has(key)) fail('DISPATCH_INVALID_ASSIGNMENTS')
      operationKeys.add(key)
    }
    if (event.action === 'DOCUMENT_RESPONSE_LINKED') {
      if (event.assignmentIds.length || !text(event.requestKey) || !value.responses?.some((response) => response.documentId === event.responseDocumentId && response.linkedByUserId === event.actorUserId && response.linkedAt === event.at)) fail('DISPATCH_INVALID_ASSIGNMENTS')
    } else if (event.action !== 'DISPATCH_CREATED') {
      const assignment = assignments.get(event.assignmentIds[0])
      if (event.assignmentIds.length !== 1 || !text(event.requestKey) || event.actorUserId !== assignment?.userId) fail('DISPATCH_INVALID_ASSIGNMENTS')
      if (event.action === 'ASSIGNMENT_ATTENDED' && (assignment.status !== 'ATENDIDO' || assignment.attendedAt !== event.at || assignment.attendedByUserId !== event.actorUserId)) fail('DISPATCH_INVALID_ASSIGNMENTS')
      if (event.action === 'RESPONSE_LINKED' && !assignment.responses?.some((response) => response.documentId === event.responseDocumentId && response.linkedAt === event.at)) fail('DISPATCH_INVALID_ASSIGNMENTS')
    }
  }
  // Every assignment must have a traceable creation event.
  for (const record of value.dispatches) {
    if (!value.history.some((event) => event.action === 'DISPATCH_CREATED' && event.dispatchId === record.id && event.actorUserId === record.senderUserId &&
      record.recipients.every((recipient) => event.assignmentIds.includes(recipient.id)))) fail('DISPATCH_INVALID_ASSIGNMENTS')
  }
  for (const response of value.responses || []) {
    if (!value.history.some((event) => event.action === 'DOCUMENT_RESPONSE_LINKED' && event.responseDocumentId === response.documentId && event.actorUserId === response.linkedByUserId && event.at === response.linkedAt)) fail('DISPATCH_INVALID_ASSIGNMENTS')
  }
  validateReviewProcesses(value.reviewProcesses, documentId, assignments)
  validateProposalJournal(value.reviewOperations, documentId)
  validateEnvelopeExtensions(value)
  return value
}

export function projections(envelope) {
  const recipients = envelope.dispatches.flatMap((record) => record.recipients).filter(active)
  return {
    [responsibleProperty]: [...new Set(recipients.map((recipient) => recipient.userId))].sort(),
    [dependencyProperty]: [...new Set(recipients.map((recipient) => recipient.dependency))].sort(),
  }
}

function dispatchDocumentSnapshot(node) {
  const mutable = new Set([assignmentProperty, responsibleProperty, dependencyProperty, 'cm:modified', 'cm:modifier'])
  const properties = Object.fromEntries(Object.entries(node.properties || {}).filter(([name]) => !mutable.has(name))
    .sort(([left], [right]) => left.localeCompare(right)))
  const locallySet = (node.permissions?.locallySet || [])
    .map(permission => [permission.authorityId, permission.name, permission.accessStatus])
    .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)))
  const snapshot = JSON.stringify({
    id: node.id,
    parentId: node.parentId,
    content: [node.content?.mimeType, node.content?.sizeInBytes],
    versionId: node.properties?.['cm:versionLabel'] || null,
    properties,
    aspects: (node.aspectNames || []).filter(name => name !== 'gd:tramite').sort(),
    permissions: { inheritanceEnabled: node.permissions?.isInheritanceEnabled, locallySet },
  })
  return createHash('sha256').update(snapshot).digest('hex')
}

export function decodeDispatchNode(node, documentId, verifyProjections = true) {
  if (node?.id !== documentId || !node.isFile || node.content?.mimeType !== 'application/pdf') fail('DISPATCH_INVALID_DOCUMENT', 403)
  const raw = node.properties?.[assignmentProperty]
  if (raw !== undefined && !node.aspectNames?.includes('gd:tramite')) fail('DISPATCH_INVALID_ASSIGNMENTS')
  const envelope = parseAssignments(raw, documentId)
  if (raw !== undefined && verifyProjections && Object.entries(projections(envelope)).some(([name, expected]) =>
    !sameProjection(node.properties?.[name], expected))) fail('DISPATCH_ASSIGNMENTS_PROJECTION_MISMATCH', 409)
  return { node, raw, envelope }
}

export function createAlfrescoDispatchRepository(settings, fetchImpl = (...args) => globalThis.fetch(...args), { readResponseTimes = responseTimesDefaults, trialTransport } = {}) {
  const trial = settings.documentWriteTrial
  let trialWriteUncertain = false
  const withDocument = documentMutationQueue
  const pilot = () => settings.dispatchPilot || {}
  const serviceAuthorization = () => {
    const service = settings.distributionService
    if (!service?.username || !service.password) fail('DISTRIBUTION_SERVICE_NOT_CONFIGURED')
    return `Basic ${Buffer.from(`${service.username}:${service.password}`).toString('base64')}`
  }
  async function request(path, { authorization = serviceAuthorization(), method = 'GET', body, query = '', operation } = {}) {
    let response
    try {
      const url = ['/service/api/classes/gd_tramite', '/service/api/classes/cm_referencing'].includes(path)
        ? `${settings.alfrescoTarget}/alfresco${path}` : buildAlfrescoUrl(settings.alfrescoTarget, path, query)
      const options = {
        method, redirect: 'error', signal: AbortSignal.timeout(15_000),
        headers: { Accept: 'application/json', Authorization: authorization, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }
      if (trial && method === 'PUT') {
        if (!trialTransport || !pilotLeaseIsHeld(settings)) fail('DOCUMENT_WRITE_TRIAL_LEASE_REQUIRED')
        response = await trialTransport.writeEnvelope(url, options, operation)
      } else {
        response = await fetchImpl(url, options)
      }
    } catch { fail(method === 'PUT' ? 'DISPATCH_WRITE_OUTCOME_UNKNOWN' : 'DISPATCH_ALFRESCO_UNAVAILABLE', 502) }
    if (!response.ok) {
      if (method === 'PUT') fail(response.status === 403 ? 'DISPATCH_NODE_UPDATE_DENIED' : 'DISPATCH_WRITE_OUTCOME_UNKNOWN', response.status === 403 ? 403 : 502)
      throw Object.assign(new Error(response.status === 403 ? 'DISPATCH_NODE_READ_DENIED' : 'DISPATCH_ALFRESCO_UNAVAILABLE'), {
        status: response.status === 403 ? 403 : 502, upstreamStatus: response.status,
      })
    }
    try { return await response.json() } catch { fail('DISPATCH_ALFRESCO_INVALID_RESPONSE', 502) }
  }
  async function assertModel() {
    const identity = (await request(`${core}/people/-me-`)).entry
    if (identity?.id !== settings.distributionService.username || identity.enabled !== true || identity.capabilities?.isAdmin !== false) fail('DISPATCH_WRITER_IDENTITY_INVALID')
    const definition = await request('/service/api/classes/gd_tramite')
    const properties = definition.properties
    for (const [name, multiple] of [[assignmentProperty, false], [responsibleProperty, true], [dependencyProperty, true]]) {
      const property = Array.isArray(properties) ? properties.find((item) => item.name === name) : properties?.[name]
      if (!property || property.dataType !== 'd:text' || property.multiValued !== multiple || property.protected === true ||
          property.mandatory === true || name === assignmentProperty && property.indexed !== false) fail('DISPATCH_ALFRESCO_MODEL_NOT_READY')
    }
  }
  async function read(documentId, authorization, verifyProjections = true) {
    const payload = await request(`${core}/nodes/${encodeURIComponent(documentId)}`, { authorization, query: '?include=properties,aspectNames,allowableOperations,permissions' })
    return decodeNode(payload.entry, documentId, verifyProjections)
  }
  async function readInstitutionalReceipt(documentId, session, { assignmentId, includeClosed = false } = {}) {
    const receipt = await findInstitutionalReceipt(settings, session, documentId, fetchImpl, { includeClosed })
    if (!receipt) return null
    return readVerifiedInstitutionalReceipt(documentId, session, receipt, assignmentId)
  }
  async function readVerifiedInstitutionalReceipt(documentId, session, receipt, assignmentId) {
    const value = await read(documentId, receipt.authorization)
    if (session.functionalRole !== 'direccion' && !value.envelope.dispatches.some(dispatch => dispatch.recipients.some(assignment =>
      (!assignmentId || assignment.id === assignmentId) && ownsAssignment(assignment, session) &&
      (assignmentIsActive(assignment) || assignment.status === 'ATENDIDO')))) return null
    return { ...value, ...receipt }
  }
  async function readWorkflowDocument(documentId, session) {
    try { return await read(documentId, session.authorization) } catch (error) {
      if (error.message !== 'DISPATCH_NODE_READ_DENIED' && error.upstreamStatus !== 404) throw error
      const receipt = await readInstitutionalReceipt(documentId, session, { includeClosed: true })
      if (!receipt) throw error
      return receipt
    }
  }
  async function readScopedDocument(documentId, session, verifyScope, operation, assignmentId) {
    try {
      const actor = await read(documentId, session.authorization)
      await verifyScope(settings, session, actor.node, request, operation)
      return actor
    } catch (error) {
      if (!['DISPATCH_NODE_READ_DENIED', 'DISPATCH_DOCUMENT_NOT_ALLOWED'].includes(error.message) && error.upstreamStatus !== 404) throw error
      const receipt = await readInstitutionalReceipt(documentId, session, { assignmentId })
      if (!receipt) throw error
      await verifyScope(settings, session, receipt.node, request, operation, receipt.folderId)
      return receipt
    }
  }
  function decodeNode(node, documentId, verifyProjections = true) {
    if (node?.id !== documentId || !node.isFile || node.content?.mimeType !== 'application/pdf') fail('DISPATCH_INVALID_DOCUMENT', 403)
    const raw = node.properties?.[assignmentProperty]
    if (raw !== undefined && !node.aspectNames?.includes('gd:tramite')) fail('DISPATCH_INVALID_ASSIGNMENTS')
    const envelope = parseAssignments(raw, documentId)
    if (raw !== undefined && verifyProjections && Object.entries(projections(envelope)).some(([name, expected]) =>
      !sameProjection(node.properties?.[name], expected))) fail('DISPATCH_ASSIGNMENTS_PROJECTION_MISMATCH', 409)
    return { node, raw, envelope }
  }
  function assertWriteEnabled(operation = 'dispatch') {
    const enabled = operation === 'attend'
      ? pilot().attentionWritesEnabled
      : operation === 'responseLink'
        ? isBoundedWriteProfile(pilot().writeProfile) ? pilot().responseLinkWritesEnabled : pilot().writesEnabled
        : pilot().writesEnabled
    if (!enabled) {
      fail(operation === 'attend' ? 'ATTENTION_ALFRESCO_WRITES_DISABLED'
        : operation === 'responseLink' ? 'DOCUMENT_RESPONSE_LINK_WRITES_DISABLED' : 'DISPATCH_ALFRESCO_WRITES_DISABLED')
    }
    if (trial && !pilotLeaseIsHeld(settings)) fail('DOCUMENT_WRITE_TRIAL_LEASE_REQUIRED')
    if (isBoundedWriteProfile(pilot().writeProfile) && !pilotLeaseIsHeld(settings)) fail('DOCUMENT_INSTITUTIONAL_WRITER_NOT_READY')
  }
  async function createDispatch(input, session, { resolveDestination, confirmHeadRecipients } = {}) {
    // Caller holds withDocument throughout business authorization and this R/M/W/verify.
    assertWriteEnabled()
    assertTrialInput(trial, 'dispatch', input, session)
    await assertModel()
    if (!session?.authorization || input.senderUserId !== (session.alfresco?.id || session.user?.id)) fail('SESSION_IDENTITY_REQUIRED', 403)
    if (input.senderRole !== session.functionalRole || input.senderDependency !== String(session.dependency).toLowerCase()) fail('DISPATCH_RECIPIENT_NOT_ALLOWED', 403)
    if (input.unitId !== undefined && (!isDispatchUnitId(input.unitId) || input.senderRole !== 'direccion' || typeof resolveDestination !== 'function')) {
      fail('DISPATCH_UNIT_NOT_ALLOWED', 403)
    }
    await readScopedDocument(input.documentId, session, verifyPilotDocumentScope, 'dispatch', input.originAssignmentId)
    const { node, envelope, raw } = await read(input.documentId)
    await assertCurrentDocument(node, session)
    await assertObligationWriteAllowed(settings, input.documentId, envelope, input.senderDependency, fetchImpl, raw)
    if (!node.allowableOperations?.includes('update')) fail('DISPATCH_NODE_UPDATE_DENIED', 403)
    const existing = envelope.dispatches.find((record) => record.senderUserId === input.senderUserId && record.requestKey === input.requestKey)
    if (existing) {
      if (!dispatchRequestMatches(existing, input)) fail('DISPATCH_REQUEST_CONFLICT', 409)
      return existing
    }
    if (input.senderRole === 'jefe-unidad') {
      const origin = envelope.dispatches.flatMap((record) => record.recipients).find((recipient) =>
        recipient.id === input.originAssignmentId && recipient.userId === input.senderUserId &&
        recipient.dependency === input.senderDependency && recipient.functionalRole === 'jefe-unidad' && active(recipient))
      if (!origin) fail('DISPATCH_ATTENTION_ASSIGNMENT_REQUIRED', 403)
    }
    verifyTrialStage(trial, envelope, session.functionalRole === 'direccion' ? 0 : 1, input.originAssignmentId)
    const getRecipients = async () => {
      const recipients = input.unitId ? await resolveDestination() : input.recipients
      if (!Array.isArray(recipients) || !recipients.length || recipients.some((recipient) =>
        !allowedRecipientRoles(session).includes(recipient.functionalRole) || recipient.dependency !== input.senderDependency)) {
        fail('DISPATCH_RECIPIENT_NOT_ALLOWED', 403)
      }
      if (input.unitId && (!Array.isArray(input.recipientUserIds) ||
          JSON.stringify(recipients.map((person) => person.id).sort()) !== JSON.stringify([...input.recipientUserIds].sort()) ||
          recipients.some((person) => !unitSnapshotMatches(person.unit, input.unitId, input.senderDependency)))) {
        fail('DISPATCH_UNIT_RECIPIENT_NOT_ALLOWED', 403)
      }
      return recipients
    }
    const recipients = await getRecipients()
    const id = randomUUID()
    const at = new Date().toISOString()
    let deadlineSnapshot
    try {
      const timeSettings = await readResponseTimes(input.senderDependency)
      deadlineSnapshot = createDeadlineSnapshot({ priority: input.priority, startedAt: at, settings: timeSettings })
    } catch (error) {
      const code = /^(RESPONSE_TIMES_[A-Z_]+|ASSIGNMENT_DEADLINE_CONFIGURATION_INVALID)$/.test(error.code || error.message)
        ? error.code || error.message : 'RESPONSE_TIMES_READ_UNAVAILABLE'
      throw Object.assign(new Error(code, { cause: error }), { status: 503, rejectedBeforeDispatchWrite: true })
    }
    const record = {
      id, requestKey: input.requestKey, documentId: input.documentId, senderUserId: input.senderUserId,
      senderDependency: input.senderDependency, senderRole: input.senderRole, originAssignmentId: input.originAssignmentId || null,
      instruction: input.instruction, priority: input.priority, createdAt: at, status: 'ASIGNADO', assignmentCompletedAt: at,
      ...(input.unitId ? { unitId: input.unitId } : {}),
      recipients: recipients.map((recipient) => ({
        id: randomUUID(), dispatchId: id, documentId: input.documentId, userId: recipient.id,
        displayName: recipient.displayName || recipient.id, functionalRole: recipient.functionalRole, dependency: recipient.dependency,
        unit: recipient.unit || null, status: 'ASIGNADO', createdAt: at, assignedAt: at,
        deadlineSnapshot,
        ...(input.unitId ? { unitId: input.unitId } : {}),
        senderUserId: input.senderUserId, senderRole: input.senderRole, senderDependency: input.senderDependency,
        instruction: input.instruction, originAssignmentId: input.originAssignmentId || null,
      })),
    }
    const next = { ...envelope, revision: envelope.revision + 1, dispatches: [...envelope.dispatches, record],
      history: [...envelope.history, { id: randomUUID(), action: 'DISPATCH_CREATED', at, actorUserId: input.senderUserId,
        dispatchId: id, assignmentIds: record.recipients.map((recipient) => recipient.id) }] }
    const destinationSnapshot = (people) => people.map(({ id, functionalRole, unit }) => [id, functionalRole, unit.id, unit.name, unit.code])
    await persistEnvelope(input.documentId, next, raw, async () => {
      if (confirmHeadRecipients) await confirmHeadRecipients(recipients)
      if (trial) {
        await revalidateInstitutionalIdentity(settings, session, fetchImpl)
        assertTrialInput(trial, 'dispatch', input, session)
        await read(input.documentId, session.authorization)
        await verifyTrialInstitution(settings, session, request, { received: session.functionalRole === 'direccion', supervision: true })
      }
      if (input.unitId && JSON.stringify(destinationSnapshot(await getRecipients())) !== JSON.stringify(destinationSnapshot(recipients))) {
        fail('DISPATCH_HIERARCHY_REVISION_CONFLICT', 409)
      }
    }, 'dispatch')
    return record
  }
  async function persistEnvelope(documentId, next, raw, confirmDestination, operation) {
    const serialized = JSON.stringify(next)
    if (Buffer.byteLength(serialized) > maxAssignmentBytes) fail('DISPATCH_ASSIGNMENTS_SIZE_LIMIT', 413)
    parseAssignments(serialized, documentId)
    if (confirmDestination) await confirmDestination()
    // Best-effort external-change detection, NOT compare-and-swap: a writer can still race after this GET.
    const current = await read(documentId)
    if (current.raw !== raw) fail('DISPATCH_EXTERNAL_MODIFICATION', 409)
    const beforeSnapshot = dispatchDocumentSnapshot(current.node)
    assertEnvelopeExtensionsPreserved(current.envelope, next)
    if (!current.node.allowableOperations?.includes('update')) fail('DISPATCH_NODE_UPDATE_DENIED', 403)
    if (trial) {
      assertWriteEnabled(operation)
      if (trial.expiry <= Date.now()) fail('DOCUMENT_WRITE_TRIAL_WINDOW_EXPIRED', 403)
      if (trialWriteUncertain) fail('DOCUMENT_WRITE_TRIAL_RECONCILIATION_REQUIRED', 409)
    }
    const expected = { [assignmentProperty]: serialized, ...projections(next) }
    await verifyInstitutionalWriteIntent(settings, documentId, current.envelope, undefined, { legacyObserved: current.raw })
    await beginInstitutionalWriteIntent(settings, documentId, next)
    if (trial) trialWriteUncertain = true
    await request(`${core}/nodes/${encodeURIComponent(documentId)}`, { method: 'PUT', operation, body: {
      ...(current.node.aspectNames?.includes('gd:tramite') ? {} : { aspectNames: [...(current.node.aspectNames || []), 'gd:tramite'] }), properties: expected,
    } })
    let verified
    try { verified = await read(documentId, undefined, false) } catch { fail('DISPATCH_WRITE_OUTCOME_UNKNOWN', 502) }
    if (!verified.node.aspectNames?.includes('gd:tramite') || verified.raw !== serialized ||
        Object.entries(projections(next)).some(([key, value]) => !sameProjection(verified.node.properties?.[key], value))) fail('DISPATCH_WRITE_VERIFICATION_FAILED', 409)
    if (dispatchDocumentSnapshot(verified.node) !== beforeSnapshot) fail('DISPATCH_DOCUMENT_CHANGED_DURING_WRITE', 409)
    trialWriteUncertain = false
    await verifyInstitutionalWriteIntent(settings, documentId, verified.envelope)
    return verified.envelope
  }
  async function documentRecords(documentId) {
    await assertModel()
    return (await read(documentId)).envelope.dispatches
  }
  async function prepareAttention(input, session, operation = 'dispatch', reconcileOnly = false) {
    if (!reconcileOnly) assertWriteEnabled(operation)
    if (!canAttendSession(session)) fail('ATTENTION_REQUIRED', 403)
    await assertModel()
    const actor = await readScopedDocument(input.documentId, session, verifyAttentionDocumentScope, operation, input.assignmentId)
    const stored = await read(input.documentId)
    if (!reconcileOnly) {
      await assertObligationWriteAllowed(settings, input.documentId, stored.envelope, String(session.dependency).toLowerCase(), fetchImpl, stored.raw)
      if (!stored.node.allowableOperations?.includes('update')) fail('DISPATCH_NODE_UPDATE_DENIED', 403)
    }
    const record = stored.envelope.dispatches.find((dispatch) => dispatch.recipients.some((recipient) => recipient.id === input.assignmentId))
    const assignment = record?.recipients.find((recipient) => recipient.id === input.assignmentId)
    if (!assignment || !ownsAssignment(assignment, session)) fail('ATTENTION_ASSIGNMENT_NOT_OWNED', 403)
    return { ...stored, record, assignment, actor: actor.node, receiptAuthorization: actor.authorization }
  }
  function previousOperation(value, input, session, action) {
    const event = value.envelope.history.find((entry) => entry.actorUserId === (session.alfresco?.id || session.user?.id) && entry.requestKey === input.requestKey)
    if (event && (event.action !== action || (event.assignmentIds[0] || null) !== (input.assignmentId || null) || (event.responseDocumentId || null) !== input.responseDocumentId)) fail('DISPATCH_REQUEST_CONFLICT', 409)
    return event
  }
  function attentionResult(value, envelope = value.envelope) {
    if (!value.record) return { dispatch: null, assignment: null, documentId: envelope.documentId, summary: attentionSummary(envelope) }
    const record = envelope.dispatches.find((entry) => entry.id === value.record.id)
    return { dispatch: { ...record, documentIdentity: documentIdentity(value.actor, settings) },
      assignment: record.recipients.find((recipient) => recipient.id === value.assignment.id), summary: attentionSummary(envelope) }
  }
  async function referenceTargets(responseId, authorization) {
    let skipCount = 0
    let more, total
    const ids = new Set()
    do {
      const payload = await request(`${core}/nodes/${encodeURIComponent(responseId)}/targets`, { authorization,
        query: `?where=${encodeURIComponent("(assocType='cm:references')")}&maxItems=100&skipCount=${skipCount}` })
      const list = payload?.list
      const p = list?.pagination
      if (!Array.isArray(list?.entries) || list.entries.length > 100 || typeof p?.hasMoreItems !== 'boolean' ||
          p.skipCount !== skipCount || p.count !== list.entries.length || !Number.isSafeInteger(p.totalItems) || p.totalItems < 0 ||
          total !== undefined && total !== p.totalItems) fail('RESPONSE_INVALID_ASSOCIATIONS', 502)
      total = p.totalItems
      for (const { entry } of list.entries) {
        if (!entry?.id || entry.association?.assocType !== 'cm:references') fail('RESPONSE_INVALID_ASSOCIATIONS', 502)
        ids.add(entry.id)
      }
      more = list.pagination.hasMoreItems
      skipCount += list.entries.length
      if (skipCount > total || more !== (skipCount < total) || skipCount > 10_000 || more && !list.entries.length) fail('RESPONSE_INVALID_ASSOCIATIONS', 502)
    } while (more)
    return [...ids]
  }
  async function referenceExists(responseId, originalId, authorization) {
    return (await referenceTargets(responseId, authorization)).includes(originalId)
  }
  async function assertCurrentDocument(node, session) {
    if (!node.aspectNames?.includes('cm:referencing')) return
    for (const originalId of await referenceTargets(node.id, session.authorization)) {
      const original = await readWorkflowDocument(originalId, session)
      if (original.envelope.dispatches.some(d => d.recipients.some(a =>
        a.responses?.some(r => r.documentId === node.id && r.supersededBy)))) fail('RESPONSE_NOT_AVAILABLE', 409)
    }
  }
  async function validateResponse(input, session) {
    if (!canLinkResponse(session) || input.responseDocumentId === input.documentId || !input.responseDocumentId) fail('RESPONSE_EMISSION_NOT_ALLOWED', 403)
    const response = await read(input.responseDocumentId, session.authorization)
    const folder = settings.officeInboxNodeIds?.[String(session.dependency).toUpperCase()]?.emitidos
    if (response.node.nodeType !== 'cm:content' || response.node.createdByUser?.id !== (session.alfresco?.id || session.user?.id) || !folder ||
        !await belongsToFolder(response.node.id, [folder], session.authorization, request)) fail('RESPONSE_NOT_OWN_EMISSION', 403)
    await assertCurrentDocument(response.node, session)
    const properties = response.node.properties || {}
    if (properties['gd:dependenciaDestino'] || properties['gd:destinatario'] ||
        response.envelope.officialEmissions?.some(item => item.recipient || item.specificRecipient) ||
        ['ANULADO', 'ANULADA'].includes(String(properties['gd:estado']).toUpperCase())) fail('RESPONSE_NOT_AVAILABLE', 409)
    const origin = response.node.properties?.['gd:dependenciaOrigen']
    if (origin && String(origin).toLowerCase() !== String(session.dependency).toLowerCase()) fail('RESPONSE_ORIGIN_CONFLICT', 409)
    let official
    try { official = decodeEmissionMetadata(response.node) } catch { fail('RESPONSE_OFFICIAL_DOCUMENT_REQUIRED', 409) }
    if (official.delivery) fail('RESPONSE_NOT_AVAILABLE', 409)
    if (official.actorId !== response.node.createdByUser.id || !response.node.aspectNames?.includes('gd:identificacion') ||
        dependencyForDocumentCode(official.documentCode) !== String(session.dependency).toUpperCase() ||
        !/^\d{4}-\d{2}-\d{2}$/.test(response.node.properties?.['gd:fechaDocumento'] || '')) fail('RESPONSE_OFFICIAL_DOCUMENT_REQUIRED', 409)
    let content
    try {
      content = await fetchImpl(buildAlfrescoUrl(settings.alfrescoTarget, `${core}/nodes/${encodeURIComponent(response.node.id)}/content`), {
        method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15000), headers: { Authorization: session.authorization } })
    } catch { fail('RESPONSE_CONTENT_UNVERIFIED', 502) }
    if (!content.ok) fail('RESPONSE_CONTENT_UNVERIFIED', content.status === 403 ? 403 : 502)
    const bytes = Buffer.from(await content.arrayBuffer())
    if (bytes.length < 5 || bytes.subarray(0, 5).toString() !== '%PDF-') fail('RESPONSE_CONTENT_UNVERIFIED', 409)
    return { node: response.node, contentSha256: reviewHash(bytes), fingerprint: reviewHash(JSON.stringify([official, response.node.properties['gd:fechaDocumento'], reviewHash(bytes)])) }
  }
  function assertResponseApproval(envelope, verified) {
    // Standalone official documents can be attached before review. Emissions produced
    // by the approval engine must still match their original signed-off version.
    if (!envelope.reviewProcesses?.some(p => p.emissionDocumentId === verified.node.id)) return
    assertReviewResponseLink(envelope, verified.node.id)
    const p = envelope.reviewProcesses.find(p => p.state === 'EMITIDA' && p.emissionDocumentId === verified.node.id)
    const receipt = p?.events.find(e => e.action === 'EMIT' && e.emission?.record.documentId === verified.node.id)?.emission
    if (receipt?.contentSha256 !== verified.contentSha256) fail('RESPONSE_APPROVED_CONTENT_CHANGED', 409)
  }
  async function ensureResponseReference(input, session, node, authorization = session.authorization) {
    if (await referenceExists(node.id, input.documentId, authorization)) return
    if (!node.allowableOperations?.includes('update')) fail('RESPONSE_UPDATE_DENIED', 403)
    const model = await request('/service/api/classes/cm_referencing')
    if (model.associations?.['cm:references']?.target?.class !== 'cm:content') fail('RESPONSE_REFERENCE_MODEL_REQUIRED')
    if (!node.aspectNames?.includes('cm:referencing')) {
      try {
        await request(`${core}/nodes/${encodeURIComponent(node.id)}`, { method: 'PUT', authorization: session.authorization,
          body: { aspectNames: [...(node.aspectNames || []), 'cm:referencing'] } })
      } catch (error) { if (error.status === 403) fail('RESPONSE_UPDATE_DENIED', 403); throw error }
    }
    // Existing generic Alfresco association; adds no permissions or document copies.
    try {
      await request(`${core}/nodes/${encodeURIComponent(node.id)}/targets`, { method: 'POST', authorization,
        body: { targetId: input.documentId, assocType: 'cm:references' } })
    } catch (error) {
      if (error.status === 403) fail('RESPONSE_REFERENCE_DENIED', 403)
      // A timeout or duplicate may already have created the association. Prove it by GET.
      if (!await referenceExists(node.id, input.documentId, authorization)) throw error
    }
    if (!await referenceExists(node.id, input.documentId, authorization)) fail('RESPONSE_LINK_PARTIAL', 502)
  }
  async function attendAssignment(input, session) {
    return withDocument(input.documentId, async () => {
      assertTrialInput(trial, 'attend', input, session)
      const value = await prepareAttention(input, session, 'attend')
      if (previousOperation(value, input, session, 'ASSIGNMENT_ATTENDED')) return attentionResult(value)
      if (!assignmentIsActive(value.assignment)) fail('ASSIGNMENT_NOT_ACTIVE', 409)
      verifyTrialStage(trial, value.envelope, 2, input.assignmentId)
      if (input.responseDocumentId) {
        const links = [...(value.envelope.responses || []), ...value.envelope.dispatches.flatMap((dispatch) => dispatch.recipients).flatMap((assignment) => assignment.responses || [])]
        if (!links.some((response) => !response.supersededBy && response.documentId === input.responseDocumentId && response.linkedByUserId === value.assignment.userId)) fail('ATTENTION_RESPONSE_NOT_LINKED', 409)
        await read(input.responseDocumentId, session.authorization)
        if (!await referenceExists(input.responseDocumentId, input.documentId, value.receiptAuthorization || session.authorization)) fail('ATTENTION_RESPONSE_NOT_LINKED', 409)
      }
      const next = structuredClone(value.envelope)
      const assignment = next.dispatches.flatMap((dispatch) => dispatch.recipients).find((entry) => entry.id === input.assignmentId)
      const at = new Date().toISOString()
      assignment.status = 'ATENDIDO'
      assignment.attendedAt = at
      assignment.attendedByUserId = session.alfresco?.id || session.user?.id
      next.revision++
      next.history.push({ id: randomUUID(), action: 'ASSIGNMENT_ATTENDED', at, actorUserId: assignment.userId,
        dispatchId: value.record.id, assignmentIds: [assignment.id], requestKey: input.requestKey,
        responseDocumentId: input.responseDocumentId, mode: input.responseDocumentId ? 'response' : 'direct' })
      await persistEnvelope(input.documentId, next, value.raw, trial ? async () => {
        await revalidateInstitutionalIdentity(settings, session, fetchImpl)
        assertTrialInput(trial, 'attend', input, session)
        await read(input.documentId, session.authorization)
        await verifyTrialInstitution(settings, session, request, { supervision: true })
      } : undefined, 'attend')
      return attentionResult(value, next)
    })
  }
  async function reconcileAttention(input, session) {
    return withDocument(input.documentId, async () => {
      const value = await prepareAttention(input, session, 'attend', true)
      const event = previousOperation(value, input, session, 'ASSIGNMENT_ATTENDED')
      if (!event || value.assignment.status !== 'ATENDIDO' || event.at !== value.assignment.attendedAt ||
          event.actorUserId !== value.assignment.attendedByUserId) return { outcome: 'INDETERMINATE' }
      await verifyInstitutionalWriteIntent(settings, input.documentId, value.envelope, undefined, { legacyObserved: value.raw })
      return { outcome: 'CONFIRMED', ...attentionResult(value) }
    })
  }
  async function linkResponse(input, session) {
    if (trial) fail('DOCUMENT_WRITE_TRIAL_OPERATION_DENIED', 403)
    if (!canLinkResponse(session)) fail('RESPONSE_EMISSION_NOT_ALLOWED', 403)
    if (!input.responseDocumentId || input.responseDocumentId === input.documentId) fail('INVALID_RESPONSE_DOCUMENT', 400)
    // Lock both UUIDs in stable order; never hold the same lock twice.
    const ids = [input.documentId, input.responseDocumentId].sort()
    return withDocument(ids[0], () => withDocument(ids[1], async () => {
      // An Emitidos user supplies the original UUID, never an assignment owner.
      // Resolve only an unambiguous own responsibility from Alfresco, including
      // the original assignment of an idempotent replay after explicit attendance.
      if (!input.assignmentId && session.functionalRole !== 'direccion') {
        const original = await readScopedDocument(input.documentId, session, verifyAttentionDocumentScope, 'responseLink')
        const owned = original.envelope.dispatches.flatMap(d => d.recipients).filter(a => ownsAssignment(a, session))
        const replay = original.envelope.history.find(e => e.action === 'RESPONSE_LINKED' && e.actorUserId === session.alfresco.id && e.requestKey === input.requestKey)
        const candidates = replay ? owned.filter(a => replay.assignmentIds.includes(a.id)) : owned.filter(assignmentIsActive)
        if (candidates.length !== 1) fail(candidates.length ? 'RESPONSE_ASSIGNMENT_AMBIGUOUS' : 'ASSIGNMENT_NOT_OWNED', 403)
        input = { ...input, assignmentId: candidates[0].id }
      }
      let value
      if (input.assignmentId) value = await prepareAttention(input, session, 'responseLink')
      else {
        assertWriteEnabled('responseLink'); await assertModel()
        const actor = await readScopedDocument(input.documentId, session, verifyPilotDocumentScope, 'responseLink')
        value = { ...await read(input.documentId), actor: actor.node, receiptAuthorization: actor.authorization }
        if (!value.node.allowableOperations?.includes('update')) fail('DISPATCH_NODE_UPDATE_DENIED', 403)
      }
      const action = input.assignmentId ? 'RESPONSE_LINKED' : 'DOCUMENT_RESPONSE_LINKED'
      if (previousOperation(value, input, session, action)) {
        assertResponseApproval(value.envelope, await validateResponse(input, session))
        if (!await referenceExists(input.responseDocumentId, input.documentId, value.receiptAuthorization || session.authorization)) fail('RESPONSE_LINK_PARTIAL', 409)
        return attentionResult(value)
      }
      if (value.assignment && !assignmentIsActive(value.assignment)) fail('ASSIGNMENT_NOT_ACTIVE', 409)
      if (value.envelope.reviewOperations?.some(o => o.phase !== 'COMMITTED')) fail('REVIEW_RECONCILIATION_REQUIRED', 409)
      const ownReviews = value.envelope.reviewProcesses?.filter(p => p.assignmentId === input.assignmentId) || []
      if (value.assignment && ownReviews.some(p => !['OBSERVADA', 'BORRADOR'].includes(p.state))) fail('RESPONSE_REVIEW_IN_PROGRESS', 409)
      await assertObligationWriteAllowed(settings, input.documentId, value.envelope, String(session.dependency).toLowerCase(), fetchImpl, value.raw)
      const existing = [...(value.envelope.responses || []), ...value.envelope.dispatches.flatMap((dispatch) => dispatch.recipients).flatMap((assignment) => assignment.responses || [])]
      if (existing.some((response) => response.documentId === input.responseDocumentId)) fail('RESPONSE_ALREADY_LINKED', 409)
      const verified = await validateResponse(input, session)
      assertResponseApproval(value.envelope, verified)
      const response = verified.node
      await assertObligationWriteAllowed(settings, response.id, parseAssignments(response.properties?.[assignmentProperty], response.id),
        String(session.dependency).toLowerCase(), fetchImpl, response.properties?.[assignmentProperty])
      const next = structuredClone(value.envelope)
      const assignment = input.assignmentId ? next.dispatches.flatMap((dispatch) => dispatch.recipients).find((entry) => entry.id === input.assignmentId) : null
      const at = new Date().toISOString()
      const owner = assignment || next
      owner.responses ||= []
      if (assignment && ownReviews.some(p => p.state === 'OBSERVADA')) {
        for (const previous of owner.responses) {
          if (!previous.supersededBy) previous.supersededBy = response.id
        }
      }
      owner.responses.push({ contentSha256: verified.contentSha256, documentId: response.id, originalDocumentId: input.documentId, linkedAt: at,
        linkedByUserId: session.alfresco?.id || session.user?.id, emitterDependency: String(session.dependency).toLowerCase(), emittedByUserId: response.createdByUser.id })
      next.revision++
      next.history.push({ id: randomUUID(), action, at, actorUserId: session.alfresco?.id || session.user?.id,
        dispatchId: value.record?.id || null, assignmentIds: assignment ? [assignment.id] : [], requestKey: input.requestKey, responseDocumentId: response.id })
      const serialized = JSON.stringify(next)
      if (Buffer.byteLength(serialized) > maxAssignmentBytes) fail('DISPATCH_ASSIGNMENTS_SIZE_LIMIT', 413)
      parseAssignments(serialized, input.documentId)
      await revalidateInstitutionalIdentity(settings, session, fetchImpl)
      await ensureResponseReference(input, session, response, value.receiptAuthorization)
      try {
        await revalidateInstitutionalIdentity(settings, session, fetchImpl)
        if ((await validateResponse(input, session)).fingerprint !== verified.fingerprint) fail('RESPONSE_DOCUMENT_CHANGED', 409)
        await persistEnvelope(input.documentId, next, value.raw, undefined, 'responseLink')
      } catch (error) {
        throw Object.assign(new Error('RESPONSE_LINK_PARTIAL'), { status: error.status || 502, responseDocumentId: response.id })
      }
      return attentionResult(value, next)
    }))
  }
  async function listResponseCandidates(session) {
    if (!canLinkResponse(session)) fail('RESPONSE_EMISSION_NOT_ALLOWED', 403)
    const snapshot = await listInstitutionalEmitted(settings, session, fetchImpl)
    if (snapshot.documentErrors.length) fail('RESPONSE_CANDIDATE_COVERAGE_INCOMPLETE', 503)
    const nodes = snapshot.documents.filter(n => n.createdByUser?.id === session.alfresco.id)
    const verified = []
    for (const node of new Map(nodes.map(n => [n.id, n])).values()) {
      try { verified.push((await validateResponse({ responseDocumentId: node.id }, session)).node) }
      catch (e) {
        if (['RESPONSE_NOT_AVAILABLE', 'RESPONSE_OFFICIAL_DOCUMENT_REQUIRED', 'RESPONSE_ORIGIN_CONFLICT', 'RESPONSE_NOT_OWN_EMISSION'].includes(e.message)) continue
        throw e // unavailable content/ACL/paging must not masquerade as an empty official list
      }
    }
    return verified
  }
  async function relatedResponses(documentId, session) {
    const original = await readWorkflowDocument(documentId, session)
    const dependency = String(session.dependency).toLowerCase()
    const origin = String(documentIdentity(original.node, settings).originalDependency || '').toLowerCase()
    const finalResponses = publishedResponses(original.envelope).filter(r => dependency === r.dependency || dependency === origin)
    const links = [...new Map([...(original.envelope.responses || []), ...original.envelope.dispatches.flatMap((dispatch) => dispatch.recipients)
      .flatMap((assignment) => assignment.responses || [])].map((response) => [response.documentId, response])).values()]
    const visible = links.filter(link => dependency === link.emitterDependency ||
      finalResponses.some(r => r.dependency === link.emitterDependency && r.documentIds.includes(link.documentId)))
    const responses = await mapConcurrent(visible, 4, async (link) => {
      try {
        const response = await read(link.documentId, session.authorization)
        const official = decodeEmissionMetadata(response.node)
        if (official.actorId !== link.emittedByUserId || dependencyForDocumentCode(official.documentCode)?.toLowerCase() !== link.emitterDependency) throw new Error('RESPONSE_OFFICIAL_DOCUMENT_REQUIRED')
        if (link.supersededBy) return { ...link, available: false, historical: true }
        const verified = await referenceExists(link.documentId, documentId, original.authorization || session.authorization)
        return { ...link, available: verified, ...(verified ? { node: response.node } : { error: 'RESPONSE_RELATION_NOT_VERIFIED' }) }
      } catch { return { ...link, available: false, error: 'RESPONSE_READ_UNAVAILABLE' } }
    })
    return { responses, finalResponses, summary: attentionSummary(original.envelope), documentIdentity: documentIdentity(original.node, settings) }
  }
  async function relatedOriginals(responseDocumentId, session, authorizeOriginal) {
    const source = await read(responseDocumentId, session.authorization)
    let official
    try { official = decodeEmissionMetadata(source.node) } catch { fail('RESPONSE_OFFICIAL_DOCUMENT_REQUIRED', 409) }
    if (official.actorId !== source.node.createdByUser?.id || !source.node.aspectNames?.includes('gd:identificacion')) fail('RESPONSE_OFFICIAL_DOCUMENT_REQUIRED', 409)
    const originals = [], documentErrors = [], seen = new Set()
    for (const id of await referenceTargets(responseDocumentId, session.authorization)) {
        const entry = { id }
        if (seen.has(entry.id)) continue
        seen.add(entry.id)
        try {
          if (!await authorizeOriginal?.(entry.id)) fail('DOCUMENT_READ_NOT_ALLOWED', 403)
          const target = await readWorkflowDocument(entry.id, session)
          const link = [...(target.envelope.responses || []), ...target.envelope.dispatches.flatMap(d => d.recipients).flatMap(a => a.responses || [])]
            .find(r => r.documentId === responseDocumentId && r.emittedByUserId === official.actorId && r.emitterDependency.toUpperCase() === dependencyForDocumentCode(official.documentCode))
          if (!link) fail('RESPONSE_RELATION_NOT_VERIFIED', 409)
          originals.push({ ...link, relationType: 'response', direction: 'response-to-original', originalDocumentId: entry.id, node: target.node })
        } catch { documentErrors.push({ error: 'ORIGINAL_RESPONSE_RELATION_UNAVAILABLE' }) }
    }
    return { responseDocumentId, originals, documentErrors, complete: !documentErrors.length }
  }
  async function readSnapshot(session, { tolerateOwnFolderFailure = false, includeReceivedAssignmentState = false } = {}) {
    await assertModel()
    if (!session?.authorization) fail('SESSION_IDENTITY_REQUIRED', 403)
    const folders = [...new Set(Object.values(settings.officeInboxNodeIds || {}).flatMap((office) => Object.values(office)).filter(Boolean))]
    if (!folders.length) fail('DISPATCH_DISCOVERY_FOLDERS_REQUIRED')
    const ids = new Set()
    // Request-scoped only: these nodes are proven readable by THIS actor.
    const actorNodes = new Map()
    const institutionalMemberships = new Map()
    const discoveryErrors = []
    const office = settings.officeInboxNodeIds?.[String(session.dependency).toUpperCase()] || {}
    const ownFolders = Object.values(office).filter(Boolean)
    const receiptFolder = includeReceivedAssignmentState && office.porAtender &&
      ![office.emitidos, office.porConocimiento].includes(office.porAtender) ? office.porAtender : null
    const actorReceipts = new Set()
    const receiptEnvelopes = new Map()
    const discoveryCoverage = { foldersConfigured: folders.length, foldersCompleted: 0, hasOwnFolders: ownFolders.length > 0,
      pagesRead: 0, incompletePagination: 0, discoveryFailures: 0, knownNodeOmissions: 0 }
    let scanned = 0
    await mapConcurrent(folders, 4, async (folder) => {
      let skip = 0
      let more
      try {
        let useServiceDiscovery = false
        do {
          let payload
          const options = { authorization: useServiceDiscovery ? serviceAuthorization() : session.authorization,
            query: `?include=properties,aspectNames,association&maxItems=100&skipCount=${skip}` }
          try { payload = await request(`${core}/nodes/${encodeURIComponent(folder)}/children`, options) } catch (error) {
            // Folder enumeration may be denied while individual documents remain readable.
            // Technical discovery is never an actor ACL proof; each such node needs actor GET.
            if (error.message !== 'DISPATCH_NODE_READ_DENIED' || useServiceDiscovery) throw error
            useServiceDiscovery = true
            payload = await request(`${core}/nodes/${encodeURIComponent(folder)}/children`, { ...options, authorization: serviceAuthorization() })
          }
          const list = payload.list
          if (!Array.isArray(list?.entries) || typeof list.pagination?.hasMoreItems !== 'boolean') fail('DISPATCH_ALFRESCO_INVALID_RESPONSE', 502)
          for (const { entry } of list.entries) {
            if (entry?.isFile && entry.content?.mimeType === 'application/pdf' && entry.association?.assocType === 'cm:contains') {
              if (typeof entry.id !== 'string') fail('DISPATCH_ALFRESCO_INVALID_RESPONSE', 502)
              ids.add(entry.id)
              if (!institutionalMemberships.has(entry.id)) institutionalMemberships.set(entry.id, new Set())
              institutionalMemberships.get(entry.id).add(folder)
              if (folder === receiptFolder && !useServiceDiscovery) actorReceipts.add(entry.id)
              if (!useServiceDiscovery && Object.hasOwn(entry, 'properties') && Array.isArray(entry.aspectNames)) {
                const previous = actorNodes.get(entry.id)
                if (!previous || !(Date.parse(previous.modifiedAt) > Date.parse(entry.modifiedAt))) actorNodes.set(entry.id, entry)
              }
            }
          }
          more = list.pagination.hasMoreItems
          skip += list.entries.length
          scanned += list.entries.length
          if (scanned > 10_000 || more && !list.entries.length) fail('DISPATCH_DISCOVERY_LIMIT_EXCEEDED')
          discoveryCoverage.pagesRead++
        } while (more)
        discoveryCoverage.foldersCompleted++
      } catch (error) {
        const ownFolder = ownFolders.includes(folder)
        if (ownFolder && !tolerateOwnFolderFailure) throw error
        if (skip || more) discoveryCoverage.incompletePagination++
        discoveryCoverage.discoveryFailures++
        discoveryErrors.push({ error: 'DISPATCH_DISCOVERY_PARTIAL', scope: ownFolder ? 'own-dependency' : 'other-dependency' })
      }
    })
    // A successful actor folder listing may omit PDFs protected by the original node ACL.
    const verifiedReceipts = new Map()
    try {
      for (const { id, folderId, authorization } of await listInstitutionalReceipts(settings, session, fetchImpl)) {
        ids.add(id)
        if (!institutionalMemberships.has(id)) institutionalMemberships.set(id, new Set())
        institutionalMemberships.get(id).add(folderId)
        if (!verifiedReceipts.has(id)) verifiedReceipts.set(id, { folderId, authorization })
      }
    } catch {
      discoveryCoverage.discoveryFailures++
      discoveryErrors.push({ error: 'DISPATCH_DISCOVERY_PARTIAL', scope: 'own-dependency' })
    }
    const batches = await mapConcurrent([...ids], 4, async (id) => {
      // An ACL-filtered actor snapshot or a verified reception with an owned assignment.
      try {
        if (!actorNodes.has(id)) {
          const payload = await request(`${core}/nodes/${encodeURIComponent(id)}`, { authorization: session.authorization,
            query: '?include=properties,aspectNames,allowableOperations,permissions' })
          if (payload.entry?.id !== id) fail('DISPATCH_ALFRESCO_INVALID_RESPONSE', 502)
          actorNodes.set(id, payload.entry)
        }
        const value = decodeNode(actorNodes.get(id), id)
        actorNodes.set(id, value.node)
        if (includeReceivedAssignmentState && [receiptFolder, office.cerrados].some(folder => folder && institutionalMemberships.get(id)?.has(folder))) {
          receiptEnvelopes.set(id, value.envelope)
        }
        return value.envelope.dispatches.map(record => ({ ...record, history: value.envelope.history }))
      } catch (error) {
        if (error.message === 'DISPATCH_NODE_READ_DENIED' || error.upstreamStatus === 404) {
          const verified = verifiedReceipts.get(id)
          if (verified) {
            try {
              const receipt = await readVerifiedInstitutionalReceipt(id, session, verified)
              if (receipt) {
                const { permissions, allowableOperations, ...document } = receipt.node
                actorNodes.set(id, document)
                if (includeReceivedAssignmentState) {
                  if (receipt.folderId === receiptFolder) actorReceipts.add(id)
                  receiptEnvelopes.set(id, receipt.envelope)
                }
                return receipt.envelope.dispatches.map(record => ({ ...record, history: receipt.envelope.history }))
              }
            } catch {
              discoveryCoverage.discoveryFailures++
              discoveryErrors.push({ error: 'DISPATCH_DISCOVERY_PARTIAL', scope: 'own-dependency' })
              return []
            }
          }
          discoveryCoverage.knownNodeOmissions++
          return []
        }
        discoveryCoverage.discoveryFailures++
        if (actorNodes.has(id)) {
          discoveryErrors.push({ documentId: id, error: 'DISPATCH_DOCUMENT_UNAVAILABLE' })
        } else {
          const diagnosticId = randomUUID()
          discoveryErrors.push({ error: 'DISPATCH_DISCOVERY_NODE_UNAVAILABLE', diagnosticId })
          if (settings.alfrescoDiagnostics) console.warn('[dispatch-discovery]', JSON.stringify({ diagnosticId,
            operation: 'actor-node-read', status: error.upstreamStatus || null, reason: 'READ_NOT_CONFIRMED' }))
        }
        return []
      }
    })
    const receipts = includeReceivedAssignmentState ? { folder: receiptFolder, emittedFolder: office.emitidos,
      knowledgeFolder: office.porConocimiento, closedFolder: office.cerrados, actorId: session.alfresco?.id || session.user?.id, actorReceipts, envelopes: receiptEnvelopes } : undefined
    return { institutionalMemberships, discoveryErrors, discoveryCoverage, receipts, records: batches.flat().map((record) => ({ ...record, documentIdentity: documentIdentity(actorNodes.get(record.documentId), settings) })), actorNodes }
  }
  async function allRecords(session) {
    const snapshot = await readSnapshot(session)
    if (snapshot.discoveryErrors.length) fail('DISPATCH_DISCOVERY_PARTIAL', 503)
    return snapshot.records
  }
  const receivedRecords = (records, userId, role, dependency) => records.filter((record) => role === 'direccion'
    ? record.senderDependency === String(dependency).toLowerCase()
    : record.recipients.some((recipient) => recipient.userId === userId && recipient.functionalRole === role &&
        recipient.dependency === String(dependency).toLowerCase() && ['ASIGNADO', 'DESPACHADO', 'ATENDIDO'].includes(recipient.status)))
  const sentRecords = (records, userId, dependency) => records.filter((record) =>
    record.senderUserId === userId && record.senderDependency === String(dependency).toLowerCase())
  return {
    kind: 'alfresco', withDocument, createDispatch, assertModel, allRecords, readInstitutionalReceipt,
    attendAssignment, reconcileAttention, linkResponse, listResponseCandidates, relatedResponses, relatedOriginals,
    loadInbox: async (session, options) => {
      const snapshot = await readSnapshot(session, options)
      const userId = session.alfresco?.id || session.user?.id
      return { institutionalMemberships: snapshot.institutionalMemberships, discoveryErrors: snapshot.discoveryErrors, discoveryCoverage: snapshot.discoveryCoverage, receipts: snapshot.receipts, dispatches: receivedRecords(snapshot.records, userId, session.functionalRole, session.dependency),
        sentDispatches: sentRecords(snapshot.records, userId, session.dependency), actorNodes: snapshot.actorNodes }
    },
    findDispatch: async (userId, requestKey, documentId) => (await documentRecords(documentId)).find((record) => record.senderUserId === userId && record.requestKey === requestKey) || null,
    findAttentionAssignment: async (userId, documentId, dependency, assignmentId) => (await documentRecords(documentId))
      .flatMap((record) => record.recipients).find((recipient) => recipient.id === assignmentId && recipient.userId === userId &&
        recipient.functionalRole === 'jefe-unidad' && recipient.dependency === String(dependency).toLowerCase() && active(recipient)) || null,
    listDispatchesForUser: async (userId, role, dependency, session) => receivedRecords(await allRecords(session), userId, role, dependency),
    listSentDispatches: async (userId, dependency, session) => sentRecords(await allRecords(session), userId, dependency),
  }
}
