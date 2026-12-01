import { isDispatchUnitId } from './dispatchPolicy.js'
import { belongsToFolder } from './dispatchPilotScope.js'

const core = '/alfresco/api/-default-/public/alfresco/versions/1'
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const roles = ['direccion', 'jefe-unidad', 'especialista']
const dispatchPath = '/api/documents/dispatch'
const attentionPath = '/api/documents/assignments/attend'
const searchPath = '/alfresco/api/-default-/public/search/versions/1/search'
const ticketPath = '/alfresco/api/-default-/public/authentication/versions/1/tickets'
const property = 'gd:asignaciones'
const fail = (message, status = 403) => { throw Object.assign(new Error(message), { status }) }

export function parseDocumentWriteTrial(raw) {
  if (raw === undefined || raw === '') return null
  let value
  try { value = JSON.parse(raw) } catch { fail('DOCUMENT_WRITE_TRIAL_CONFIG_INVALID', 503) }
  const { documentId, unitId, directorId, headId, specialistId, expiresAt } = value || {}
  const users = [directorId, headId, specialistId]
  const expiry = Date.parse(expiresAt)
  if (!uuid.test(documentId || '') || !isDispatchUnitId(unitId) ||
      users.some(id => typeof id !== 'string' || !id || id.trim() !== id) || new Set(users).size !== 3 ||
      !Number.isFinite(expiry) || new Date(expiry).toISOString() !== expiresAt) fail('DOCUMENT_WRITE_TRIAL_CONFIG_INVALID', 503)
  return { documentId, unitId, users, expiry }
}

export function trialActorAllowed(trial, operation, session) {
  if (!trial) return true
  const index = roles.indexOf(session?.functionalRole)
  return trial.expiry > Date.now() && String(session?.dependency).toLowerCase() === 'dsa' &&
    session.authorizationStatus === 'active' && trial.users[index] === session.alfresco?.id &&
    (operation === 'dispatch' ? index === 0 || index === 1 : index === 2)
}

export function assertTrialInput(trial, operation, input, session) {
  if (!trial) return
  if (!trialActorAllowed(trial, operation, session) || input.documentId !== trial.documentId) fail('DOCUMENT_WRITE_TRIAL_SCOPE_DENIED')
  if (operation === 'attend') {
    if (input.responseDocumentId != null) fail('DOCUMENT_WRITE_TRIAL_DIRECT_ATTENTION_REQUIRED')
    return
  }
  const director = session.functionalRole === 'direccion'
  const target = trial.users[director ? 1 : 2]
  const ids = input.recipientUserIds || input.recipients?.map(person => person.id)
  if (ids?.length !== 1 || ids[0] !== target || (director && input.unitId !== trial.unitId)) fail('DOCUMENT_WRITE_TRIAL_RECIPIENT_DENIED')
}

export function trialRecipientAllowed(trial, recipient, session) {
  if (!trial) return true
  const director = session.functionalRole === 'direccion'
  return trialActorAllowed(trial, 'dispatch', session) && recipient.unit?.id === trial.unitId &&
    recipient.id === trial.users[director ? 1 : 2]
}

export function verifyTrialStage(trial, envelope, stage, originId) {
  if (!trial) return
  const { dispatches, history, revision } = envelope
  if (revision !== stage || dispatches.length !== stage || history.length !== stage) fail('DOCUMENT_WRITE_TRIAL_REVISION_CONFLICT', 409)
  for (const [index, record] of dispatches.entries()) {
    const assignment = record.recipients[0]
    if (record.senderUserId !== trial.users[index] || record.senderDependency !== 'dsa' || record.senderRole !== roles[index] ||
        record.recipients.length !== 1 || assignment.userId !== trial.users[index + 1] || assignment.functionalRole !== roles[index + 1] ||
        assignment.unit?.id !== trial.unitId || assignment.status !== 'ASIGNADO' ||
        record.originAssignmentId !== (index ? dispatches[0].recipients[0].id : null) ||
        history[index].action !== 'DISPATCH_CREATED' || history[index].dispatchId !== record.id) fail('DOCUMENT_WRITE_TRIAL_HISTORY_CONFLICT', 409)
  }
  if (stage && dispatches[stage - 1].recipients[0].id !== originId) fail('DOCUMENT_WRITE_TRIAL_ORIGIN_CONFLICT', 409)
}

export async function verifyTrialInstitution(settings, session, request, { received = false, supervision = false } = {}) {
  const trial = settings.documentWriteTrial
  if (!trial) return
  if (received && !await belongsToFolder(trial.documentId, [settings.officeInboxNodeIds.DSA.porAtender], session.authorization, request)) {
    fail('DOCUMENT_WRITE_TRIAL_RECEIPT_NOT_VERIFIED')
  }
  if (supervision) {
    const result = await settings.organizationalHierarchyProvider?.resolveSpecialists?.({ userId: trial.users[1], dependency: 'dsa' })
    if (result?.verified !== true || result.source !== 'alfresco' || result.unit?.id !== trial.unitId ||
        !result.members?.some(member => member.userId === trial.users[2])) fail('DOCUMENT_WRITE_TRIAL_SUPERVISION_NOT_VERIFIED')
  }
}

export function documentTrialHttpGate(trial, request, response, next) {
  if (!trial || ['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return next()
  const auth = ['/api/auth/basic', '/api/auth/login', '/api/auth/logout']
  if (request.method === 'POST' && [...auth, dispatchPath, attentionPath, '/api' + searchPath].includes(request.path)) return next()
  return response.status(403).json({ error: 'DOCUMENT_WRITE_TRIAL_OPERATION_DENIED' })
}

// The restricted writer is injected only into the document repository.
export function documentTrialTransport(trial, target, fetchImpl) {
  const origin = new URL(target).origin
  const node = core + '/nodes/' + trial.documentId
  const read = async (input, options = {}) => {
    const url = new URL(input)
    const method = options.method || 'GET'
    if (['GET', 'HEAD'].includes(method) || method === 'POST' && url.origin === origin &&
        [ticketPath, searchPath].includes(url.pathname) && !url.search && !url.hash) {
      return fetchImpl(input, { ...options, redirect: 'error' })
    }
    fail('DOCUMENT_WRITE_TRIAL_OUTBOUND_DENIED')
  }
  const writeEnvelope = (input, options, operation) => {
    const url = new URL(input)
    const body = JSON.parse(options.body)
    const allowedProperties = [property, 'gd:responsablesActuales', 'gd:dependenciasResponsablesActuales']
    const propertyNames = Object.keys(body?.properties || {})
    if (!['dispatch', 'attend'].includes(operation) || trial.expiry <= Date.now() ||
        options.method !== 'PUT' || url.origin !== origin || url.pathname !== node || url.search || url.hash ||
        url.username || url.password || Object.keys(body).some(key => !['properties', 'aspectNames'].includes(key)) ||
        operation === 'attend' && Object.hasOwn(body, 'aspectNames') ||
        propertyNames.some(key => !allowedProperties.includes(key)) || typeof body.properties?.[property] !== 'string') {
      fail('DOCUMENT_WRITE_TRIAL_OUTBOUND_DENIED')
    }
    return fetchImpl(input, { ...options, redirect: 'error' })
  }
  return { read, writeEnvelope }
}
