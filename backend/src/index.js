import { publicNodeProperty } from './finalResponse.js'
import { createHierarchyResponsibilityGuard } from './hierarchyResponsibilityGuard.js'
import { assertClosureWritesEnabled } from './alfrescoClosureStore.js'
import { acquireHierarchyPilotLease, hierarchyPilotConfigurationReady, hierarchyOperationReady, hierarchyPilotLeaseIsHeld, hierarchyPilotPendingOperation } from './hierarchyPilot.js'
import { createInstitutionalHierarchyProvider, readPendingHierarchyOperations } from './institutionalHierarchyProvider.js'
import express from 'express'
import { assertTrialInput, documentTrialHttpGate, documentTrialTransport, trialActorAllowed, trialRecipientAllowed } from './documentWriteTrial.js'
import { installResponseProposalWrites } from './responseProposalRoutes.js'
import { installApprovedResponseEmissionRoutes } from './approvedResponseEmissionRoutes.js'
import { canWriteResponseProposals } from './proposalWritePolicy.js'
import { createResponseProposalReader } from './responseProposalReader.js'
import { createAlfrescoProposalAdapter } from './alfrescoProposalAdapter.js'
import { createApprovedResponseEmission } from './approvedResponseEmission.js'
import { getDistributionAuthorization, invalidateDistributionAuthorization } from './distributionService.js'
import crypto from 'node:crypto'
import * as cookie from 'cookie'
import { Issuer, generators } from 'openid-client'
import { Buffer } from 'node:buffer'
import { config } from './config.js'
import { authenticateBasic, authenticateBearer, buildAlfrescoUrl, getAlfrescoIdentity } from './alfrescoClient.js'
import { createDispatchRepository } from './dispatchRepository.js'
import { annotateWorkloadClosures, buildDirectorWorkload } from './directorWorkload.js'
import { acquirePilotLease, closureSettingsForLease, dispatchWritesAvailable, pilotLeaseIsHeld, validatePilotEnvironment } from './dispatchPilot.js'
import { continuousEmissionProfile, isBoundedWriteProfile, isEmissionCodeAllowed } from './documentWriteAcceptance.js'
import { allowedRecipientRoles, canDispatch, dispatchDirectoryRoles, dispatchIdentity, dispatchRequestMatches, parseDispatchRequest, requiresDispatchUnit, validateDispatchRequest } from './dispatchPolicy.js'
import { reserveDocumentNumber } from './numberingStore.js'
import { isForbiddenRetentionMutation } from './emittedRetentionPolicy.js'
import { createOidcTransaction, createSession, consumeOidcTransaction, deleteSession, getSession } from './sessionStore.js'
import { loadDispatchDirectory, loadInstitutionalDirectory } from './dispatchDirectory.js'
import { loadUnitDispatchDirectory, resolveManagedRecipients, resolveUnitDispatchRecipients } from './organizationalHierarchy.js'
import { authorizeNodeRead, filterDocumentCollection, validateDocumentReadRequest } from './documentReadPolicy.js'
import { canAttendSession, canIssueResponse, canLinkResponse, validateAttentionInput } from './attentionPolicy.js'
import { resolveManagedPersonnel } from './managedPersonnel.js'
import { isServiceIdentity, readInstitutionalGroups, revalidateInstitutionalIdentity } from './institutionalIdentity.js'
import { resolveDocumentIssuerWithService } from './documentIssuer.js'
import { buildGenericPdfForm } from './pdfCreation.js'
import { documentTypesForRole, readInstitutionalDocumentTypeModel } from './documentTypeCatalog.js'
import { genericActorGet, verifyGenericRecipient } from './genericCreation.js'
import { createOfficialDrafts, officialDraftPolicy } from './officialDrafts.js'
import { createOfficialEmissionService, hasInstitutionalRead } from './officialEmissionService.js'
import { listInstitutionalEmitted } from './emittedDocuments.js'
import { createHierarchyDirectory } from './hierarchyDirectory.js'
import { createHierarchyRepository } from './hierarchyRepository.js'
import { createHierarchyAuditRepository } from './hierarchyAuditRepository.js'
import { createHierarchyAuditReadService } from './hierarchyAuditReadService.js'
import { createHierarchyUnitCreationService } from './hierarchyUnitCreationService.js'
import { createHierarchyUnitEditService } from './hierarchyUnitEditService.js'
import { createHierarchyHeadAssignmentService } from './hierarchyHeadAssignmentService.js'
import { createHierarchySpecialistAssignmentService } from './hierarchySpecialistAssignmentService.js'
import { createHierarchyHeadChangeService } from './hierarchyHeadChangeService.js'
import { createHierarchySpecialistReassignmentService } from './hierarchySpecialistReassignmentService.js'
import { createDirectionMembersService } from './directionMembersService.js'
import { createResponseTimesService, responseTimesDependency, responseTimesReadAllowed, responseTimesWriteAllowed } from './responseTimesService.js'
import { createResponseTimesAlfrescoRepository, responseTimesAlfrescoConfigurationReady } from './responseTimesAlfrescoRepository.js'
import { acquireResponseTimesPilotLease, responseTimesPilotLeaseIsHeld, setResponseTimesPilotPendingOperation } from './responseTimesPilot.js'
import { assertHierarchyReadConfiguration, createHierarchyReadService, hierarchyStorageMode, safeHierarchyReadError } from './hierarchyReadService.js'
import { installClosureRoutes } from './closureRoutes.js'
import { assertObligationWriteAllowed } from './closedInterventionPolicy.js'
import { independentClosureRepository } from './independentClosureRepository.js'
import { parseAssignments } from './alfrescoDispatchRepository.js'
import { listRecipientDependencies, officeReceiptTarget, readRecipientDirectory } from './recipientDirectory.js'
import { resolveAuthenticatedApplicationRole, revalidateAdminGeneralSession, verifyAdminGeneralIdentity } from './adminGeneralAuthority.js'
import { readAdminGeneralDirectory } from './adminGeneralDirectory.js'
import { createAdminGeneralService } from './adminGeneralService.js'
import { listAdminGeneralInFlight, trackAdminGeneralInFlight } from './adminGeneralInFlight.js'
import { resumeLocalRegistration, adminGeneralPilotBlockReason, adminGeneralWriteReady, inspectAdminGeneralPilotLeaseOwner, recoverAdminGeneralPilotLease, setAdminGeneralPilotPendingOperation } from './adminGeneralPilot.js'
import { checkRemovalAttempt, sameRemovalIdentity, validRemovalLogin, adminOfficeRemovalAssessmentFingerprint, consumeAdminOfficeRemovalAuthorization, issueAdminOfficeRemovalAuthorization } from './adminGeneralRemovalReauth.js'
import { createLeaseLifecycle } from './leaseLifecycle.js'
import { acquireOptionalPilotLease } from './optionalPilotLease.js'

import { responsibilityReaders } from './hierarchyResponsibilities.js'
import { officeMiddleware } from './officeCatalog.js'
import { officeContext } from './officeScope.js'
import { createAdminGeneralWriterReservation } from './adminGeneralWriterReservation.js'

const app = express()
app.set('json replacer', publicNodeProperty)
const trial = config.documentWriteTrial
const leaseLifecycle = createLeaseLifecycle(error => console.error('[pilot-leases] release failed', { code: error?.code || 'LEASE_RELEASE_FAILED' }))
process.once('exit', () => leaseLifecycle.releaseAll())
let server
let shutdownRequested = false
function shutdownBackend() {
  if (shutdownRequested) return
  shutdownRequested = true
  if (!server?.listening) {
    leaseLifecycle.releaseAll()
    return process.exit(0)
  }
  server.close(error => {
    if (error) process.exitCode = 1
    leaseLifecycle.releaseAll()
    process.exit(process.exitCode || 0)
  })
  server.closeIdleConnections?.()
}
process.once('SIGINT', shutdownBackend)
process.once('SIGTERM', shutdownBackend)
const adminWriterReservation = createAdminGeneralWriterReservation(config.alfrescoTarget, config.adminGeneral.writerKey,
  { localLeasePath: config.adminGeneral.leasePath })
let adminRecoveryInProgress = false
let lastAdminRecoveryError = null

function adminWriterConfigurationError() {
  return adminGeneralPilotBlockReason(config) ||
    (!adminWriterReservation.configured ? 'ADMIN_GENERAL_WRITER_KEY_REQUIRED' : null)
}

async function adminWriterBlockReason(authorization) {
  const configurationError = adminWriterConfigurationError()
  if (configurationError) return configurationError
  if (!adminGeneralWriteReady(config)) return lastAdminRecoveryError || 'ADMIN_GENERAL_RESERVATION_REQUIRED'
  try { await adminWriterReservation.assertHeld(authorization); return null }
  catch (error) { return error.code || 'ADMIN_GENERAL_RESERVATION_UNAVAILABLE' }
}

const trialTransport = trial && documentTrialTransport(trial, config.alfrescoTarget, globalThis.fetch)
if (trialTransport) {
  globalThis.fetch = trialTransport.read
  config.officialEmission.writesEnabled = false
  config.documentClosure.writesEnabled = false
  config.hierarchyPilot.enabled = false
  config.responseTimes.writesEnabled = false
}
app.use((request, response, next) => documentTrialHttpGate(trial, request, response, next))
const hierarchyContainerIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const hierarchyServiceConfigurationReady = (() => {
  const service = config.hierarchyService
  const containerIds = [service.containerNodeId, service.labContainerNodeId, service.auditContainerNodeId]
  return hierarchyPilotConfigurationReady(config) &&
    containerIds.every((id) => hierarchyContainerIdPattern.test(id || '')) &&
    new Set(containerIds.map((id) => id.toLowerCase())).size === containerIds.length
})()
let releaseHierarchyPilotLease = () => {}
try { releaseHierarchyPilotLease = acquireHierarchyPilotLease(config) } catch (error) {
  console.warn('[hierarchy-pilot] read-only: writer lease unavailable', { code: error.causeCode || error.code || 'HIERARCHY_PILOT_LEASE_UNAVAILABLE' })
}
leaseLifecycle.register(releaseHierarchyPilotLease)
const institutionalWriteReadiness = (operation, dependency) => hierarchyServiceConfigurationReady &&
  (dependency ? hierarchyOperationReady(config, operation, dependency) :
    Object.keys(config.officeInboxNodeIds).some(code => hierarchyOperationReady(config, operation, code)))
const hierarchyUnitWritesAvailable = institutionalWriteReadiness('createUnits') && config.hierarchyService.unitWritesEnabled === true
const hierarchyUnitEditsAvailable = institutionalWriteReadiness('editUnits') && config.hierarchyService.unitEditsEnabled === true
const hierarchyHeadWritesAvailable = institutionalWriteReadiness('assignHeads') && config.hierarchyService.headWritesEnabled === true
const hierarchySpecialistWritesAvailable = institutionalWriteReadiness('assignSpecialists') && config.hierarchyService.specialistWritesEnabled === true
const hierarchyHeadChangesAvailable = institutionalWriteReadiness('changeHeads') && config.hierarchyService.headChangesEnabled === true
const hierarchySpecialistReassignmentsAvailable = institutionalWriteReadiness('reassignSpecialists') && config.hierarchyService.specialistReassignmentsEnabled === true
const hierarchyAnyWritesAvailable = hierarchyUnitWritesAvailable || hierarchyUnitEditsAvailable || hierarchyHeadWritesAvailable || hierarchySpecialistWritesAvailable || hierarchyHeadChangesAvailable || hierarchySpecialistReassignmentsAvailable
app.use(officeMiddleware(config, sessionFromRequest))
const hierarchyDirectory = createHierarchyDirectory(config)
config.institutionalGroupReader = hierarchyDirectory.getConfiguredGroupsForPerson
const hierarchyReadService = createHierarchyReadService({
  repository: createHierarchyRepository(config),
  directory: hierarchyDirectory,
  groupMappings: config.groupMappings,
})
const hierarchyRepository = createHierarchyRepository(config, {
  allowWrites: () => hierarchyAnyWritesAvailable && hierarchyPilotLeaseIsHeld(config),
  validateAssignmentCandidate: hierarchyDirectory.validateAssignmentCandidate,
})
const hierarchyAuditRepository = createHierarchyAuditRepository(config, { allowWrites: () => hierarchyAnyWritesAvailable && hierarchyPilotLeaseIsHeld(config) })
const directionMembersService = createDirectionMembersService({
  settings: config,
  auditRepository: hierarchyAuditRepository,
  resolveOffice: async code => officeContext()?.registry?.get(code) || null,
  listAvailableUsers: async code => {
    const serviceAuthorization = 'Basic ' + Buffer.from(`${config.hierarchyService.username}:${config.hierarchyService.password}`).toString('base64')
    const office = officeContext()?.registry?.get(code)
    if (!office) return []
    return createAdminGeneralService({ settings: config, authorization: serviceAuthorization })
      .unassignedOfficeMembers(code, office.directorOficina)
  },
  isDirector: async (actorId, office) => Boolean(actorId && office?.directorOficina === actorId && office.oficinaActiva),
  hasIncompatibleAssignment: async (userId, dependency) => {
    const { assignments } = await hierarchyRepository.listAssignments({ includeInactive: false })
    if (assignments.some(item => item.userId === userId)) return true
    const groups = await hierarchyDirectory.getConfiguredGroupsForPerson(userId, Object.values(config.groupMappings.functions || {}).flat())
    return Object.values(config.groupMappings.functions || {}).flat().some(group => groups.includes(group))
  },
  writesEnabled: () => hierarchyAnyWritesAvailable && hierarchyPilotLeaseIsHeld(config) &&
    config.hierarchyService.directionMembersWritesEnabled === true,
})
app.locals.directionMembersService = directionMembersService
const hierarchyAuditReadService = createHierarchyAuditReadService(hierarchyAuditRepository)
const hierarchyUnitCreationService = createHierarchyUnitCreationService({
  repository: hierarchyRepository,
  auditRepository: hierarchyAuditRepository,
  writesEnabled: hierarchyUnitWritesAvailable,
})
const hierarchyUnitEditService = createHierarchyUnitEditService({
  repository: hierarchyRepository,
  auditRepository: hierarchyAuditRepository,
  writesEnabled: hierarchyUnitEditsAvailable,
})
const hierarchyHeadAssignmentService = createHierarchyHeadAssignmentService({
  repository: hierarchyRepository,
  auditRepository: hierarchyAuditRepository,
  writesEnabled: hierarchyHeadWritesAvailable,
})
const hierarchySpecialistAssignmentService = createHierarchySpecialistAssignmentService({
  repository: hierarchyRepository,
  auditRepository: hierarchyAuditRepository,
  writesEnabled: hierarchySpecialistWritesAvailable,
})
const responsibilityGuard = createHierarchyResponsibilityGuard(responsibilityReaders(config, hierarchyRepository))
const hierarchyHeadChangeService = createHierarchyHeadChangeService({
  responsibilityCheck: responsibilityGuard.checkHead,
  repository: hierarchyRepository,
  directory: hierarchyDirectory,
  auditRepository: hierarchyAuditRepository,
  writesEnabled: hierarchyHeadChangesAvailable,
})
const hierarchySpecialistReassignmentService = createHierarchySpecialistReassignmentService({
  responsibilityCheck: responsibilityGuard.checkSpecialist,
  repository: hierarchyRepository,
  directory: hierarchyDirectory,
  auditRepository: hierarchyAuditRepository,
  writesEnabled: hierarchySpecialistReassignmentsAvailable,
})
const institutionalHierarchyProvider = createInstitutionalHierarchyProvider({
  repository: hierarchyRepository, directory: hierarchyDirectory, groupMappings: config.groupMappings,
  pendingOperations: dependency => readPendingHierarchyOperations(hierarchyAuditRepository, dependency),
  registeredOffice: dependency => officeContext()?.registry?.get(dependency),
})
// Provisional JSON can render an organigram, but can never resolve authority.
if (config.hierarchyReadStorage === 'alfresco' && config.hierarchyService.storage === 'alfresco') config.organizationalHierarchyProvider = institutionalHierarchyProvider

if (config.hierarchyReadStorage === 'alfresco' && config.hierarchyService.storage === 'alfresco') {
  config.institutionalPersonReader = hierarchyDirectory.getInstitutionalPerson
  if (config.adminGeneral.documentRootId && config.hierarchyService.username && config.hierarchyService.password) {
    config.isManagedGeneralUser = async userId => {
      const { username, password } = config.hierarchyService
      const authorization = 'Basic ' + Buffer.from(username + ':' + password).toString('base64')
      const { users } = await createAdminGeneralService({ settings: config, authorization }).generalUsersMembership()
      return users.has(userId)
    }
  }
  config.canUseManagedHierarchy = code => {
    const office = officeContext()?.registry?.get(code)
    return Boolean(office?.oficinaActiva && config.officeGroupIds[code] === office.grupoOficina &&
      config.officeInboxNodeIds[code])
  }
  config.hasPersistedHierarchyAssignment = async (userId, dependency, functionalRole) => {
    const { assignments } = await hierarchyRepository.listAssignments({ includeInactive: false })
    const own = assignments.filter(item => item.userId === userId)
    if (own.length !== 1 || own[0].role !== functionalRole || own[0].dependency.toUpperCase() !== dependency) return false
    const unit = await hierarchyRepository.getUnit(own[0].unitId)
    return unit.status === 'ACTIVA' && unit.dependency.toUpperCase() === dependency
  }
  config.resolveManagedPersonnel = (person, groups, mapped) => resolveManagedPersonnel({
    settings: config, registry: officeContext()?.registry, directory: hierarchyDirectory, repository: hierarchyRepository,
    person, groups, mapped,
  })
  config.resolveActiveUnit = async identity => {
    const { assignments } = await hierarchyRepository.listAssignments({ includeInactive: false })
    const own = assignments.filter(a => a.userId === identity.userId)
    if (own.length !== 1 || own[0].role !== identity.functionalRole ||
        own[0].dependency.toUpperCase() !== identity.dependency ||
        (await readPendingHierarchyOperations(hierarchyAuditRepository, identity.dependency)).length) return null
    const unit = await hierarchyRepository.getUnit(own[0].unitId)
    if (unit.status !== 'ACTIVA' || unit.dependency.toUpperCase() !== identity.dependency ||
        assignments.filter(a => a.unitId === unit.id && a.role === 'jefe-unidad').length !== 1) return null
    return unit
  }
}

const responseTimesAlfrescoReady = responseTimesAlfrescoConfigurationReady(config)
const responseTimesPersistenceConfigured = config.responseTimes.writesEnabled === true || Boolean(config.responseTimes.storage || config.responseTimes.username ||
  config.responseTimes.password || config.responseTimes.containerNodeId)
let releaseResponseTimesPilotLease = () => {}
let responseTimesPilotLeaseReady = false
try {
  releaseResponseTimesPilotLease = acquireResponseTimesPilotLease(config)
  responseTimesPilotLeaseReady = responseTimesPilotLeaseIsHeld(config)
} catch (error) {
  console.warn('[response-times-pilot] writer lease unavailable; response-time API remains read-only', {
    code: error.causeCode || error.code || 'RESPONSE_TIMES_PILOT_LEASE_UNAVAILABLE',
  })
}
leaseLifecycle.register(releaseResponseTimesPilotLease)
const responseTimesWritesAvailable = responseTimesAlfrescoReady && config.responseTimes.writesEnabled === true &&
  responseTimesPilotLeaseReady
const responseTimesRepository = responseTimesAlfrescoReady
  ? createResponseTimesAlfrescoRepository(config, {
    allowWrites: responseTimesWritesAvailable ? () => responseTimesPilotLeaseIsHeld(config) : false,
  })
  : undefined
const responseTimesService = createResponseTimesService({
  writesEnabled: responseTimesWritesAvailable,
  repository: responseTimesRepository,
  persistenceConfigurationInvalid: responseTimesPersistenceConfigured && !responseTimesAlfrescoReady,
  onPendingOperation: (operation) => setResponseTimesPilotPendingOperation(config, operation),
})
const continuous = config.dispatchPilot.writeProfile === continuousEmissionProfile
const dispatchLease = acquireOptionalPilotLease(() => acquirePilotLease(config), error => {
  console.warn('[dispatch-pilot] read-only: writer lease unavailable', { code: error.causeCode || error.code || error.message || 'DISPATCH_PILOT_LEASE_UNAVAILABLE' })
})
const releasePilotLease = dispatchLease.release
leaseLifecycle.register(releasePilotLease)
const dispatchRepository = createDispatchRepository(config, undefined, {
  readResponseTimes: (dependency) => responseTimesService.read(dependency, { includeEdit: false }),
  trialTransport,
})
const officialEmissionService = createOfficialEmissionService(config, undefined, undefined, dispatchRepository.withDocument, readOfficialRecipientDirectory, loadRecipientDependencyCatalog)
leaseLifecycle.register(officialEmissionService.release)
const officialDrafts = createOfficialDrafts(config, undefined, dispatchRepository.withDocument)
function draftCapability(session) {
  if (!canAttendSession(session)) return false
  try { officialDraftPolicy(config, session.dependency) } catch { return false }
  return true
}
const { createDispatch, findAttentionAssignment, findDispatch } = dispatchRepository
function createReadContext(session) {
  let pending
  const snapshot = () => pending ||= dispatchRepository.loadInbox(session)
  return { session, settings: config,
    listDispatches: async () => (await snapshot()).dispatches,
    resolveMemberships: async () => (await snapshot()).institutionalMemberships,
    readInstitutionalReceipt: id => dispatchRepository.readInstitutionalReceipt?.(id, session, { includeClosed: true }) }
}
const SESSION_COOKIE = 'gd_session'
const OIDC_COOKIE = 'gd_oidc_transaction'
let keycloakClientPromise

app.use(express.json({ limit: '1mb' }))

function cookieOptions(maxAge) {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure || config.keycloak.redirectUri.startsWith('https://'),
    path: '/',
    ...(maxAge === undefined ? {} : { maxAge }),
  }
}

function setCookie(response, name, value, options) {
  response.append('Set-Cookie', cookie.stringifySetCookie({ name, value, ...options }))
}

function clearCookie(response, name, options) {
  setCookie(response, name, '', { ...options, maxAge: 0 })
}

function logAuthDiagnostic(phase, category) {
  if (config.alfrescoDiagnostics) {
    console.info(`[auth] phase=${phase} category=${category}`)
  }
}

function signedSessionId(id) {
  const signature = crypto.createHmac('sha256', config.sessionSecret).update(id).digest('base64url')
  return `${id}.${signature}`
}

function sessionIdFromRequest(request) {
  const value = request.headers.cookie?.match(/(?:^|;\s*)gd_session=([^;]+)/)?.[1]
  if (!value) return null
  const [id, signature] = value.split('.')
  if (!id || !signature) return null
  const expected = crypto.createHmac('sha256', config.sessionSecret).update(id).digest('base64url')
  if (signature.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null
  return id
}

function isolatedDraftWriteAvailable(operation, session) {
  if (trial || !draftCapability(session) || !pilotLeaseIsHeld(config)) return false
  if (operation === 'formalize' && !officialEmissionService.status().enabled) return false
  try { validatePilotEnvironment(config, operation); return true } catch { return false }
}

function directorDeliveryRetryAvailable(session) {
  if (!config.directorDeliveryRetryWritesEnabled || !pilotLeaseIsHeld(config) ||
      session.authorizationStatus !== 'active' || session.functionalRole !== 'direccion' ||
      !session.capabilities?.includes('documents:write')) return false
  try { validatePilotEnvironment(config, 'deliveryRetry'); return true } catch { return false }
}

async function sessionDocumentIssuer(session) {
  if (!session || session.authorizationStatus !== 'active' ||
      !['direccion', 'jefe-unidad', 'especialista'].includes(session.functionalRole)) return null
  try {
    const identity = await revalidateInstitutionalIdentity(config, session)
    return await resolveDocumentIssuerWithService(config, identity)
  } catch (error) {
    return { error: /^[A-Z_]+$/.test(error.message) ? error.message : 'DOCUMENT_ISSUER_DIRECTORY_UNAVAILABLE' }
  }
}

function officialEmissionScopeAllows(session, issuer) {
  const code = issuer?.legacyCode || issuer?.code
  if (issuer?.code && !['dev-acceptance', continuousEmissionProfile].includes(config.dispatchPilot.writeProfile)) return true
  return Boolean(code && isEmissionCodeAllowed(config.documentWriteAcceptance, session.dependency, code))
}

function publicSession(session, issuer) {
  const holdsWriterLease = pilotLeaseIsHeld(config)
  const dispatchWritesEnabled = config.dispatchPilot.writesEnabled === true && holdsWriterLease &&
    canDispatch(session) && trialActorAllowed(trial, 'dispatch', session)
  const attentionWritesEnabled = config.dispatchPilot.attentionWritesEnabled === true && holdsWriterLease && trialActorAllowed(trial, 'attend', session)
  const officialWritesAvailable =
    officialEmissionService.status().enabled &&
    officialEmissionScopeAllows(session, issuer) &&
    (
      !isBoundedWriteProfile(config.dispatchPilot.writeProfile) ||
      !config.officialEmission.draftFolders?.[session.dependency] ||
      config.officialEmission.directWritesEnabled === true
    )
  return {
    authenticated: true,
    provider: session.provider,
    user: session.user,
    alfresco: session.alfresco,
    groups: session.groups,
    dependency: session.dependency,
    unit: session.unit,
    userInboxNodeId: session.userInboxNodeId,
    functionalRole: session.functionalRole,
    functionalIdentity: session.functionalIdentity,
    roleId: session.roleId,
    authorizationStatus: session.authorizationStatus,
    pendingAssignment: session.functionalIdentity?.pendingAssignment || null,
    capabilities: session.capabilities,
    dispatchWritesEnabled,
    dispatchDirectoryReadEnabled: dispatchDirectoryRoles(session).length > 0,
    attentionWritesEnabled,
    genericCreationAvailable: !trial && (!continuous || holdsWriterLease) && session.authorizationStatus === 'active' &&
      session.capabilities?.includes('documents:write') === true && Object.values(config.userInboxNodeIds).some(inboxAllowsGenericCreation),
    directorDeliveryRetryAvailable: directorDeliveryRetryAvailable(session),
    documentWriteTrialActive: Boolean(trial),
    ...(trial && (dispatchWritesEnabled || attentionWritesEnabled) ? { writeTrialDocumentId: trial.documentId } : {}),
    officialWritesEnabled: officialWritesAvailable,
    officialDraftsAvailable: draftCapability(session),
    officialDraftWritesEnabled: isolatedDraftWriteAvailable('draft', session),
    officialFormalizationEnabled: isolatedDraftWriteAvailable('formalize', session) && Boolean(issuer?.code),
    distributionDependencies: session.authorizationStatus === 'active' && session.functionalRole === 'direccion' &&
      session.capabilities?.includes('documents:read') && session.capabilities.includes('documents:write')
      ? Object.keys(config.officeInboxNodeIds).filter(code => officeReceiptTarget(config, session.dependency, code))
      : [],
    institutionalDocumentCode: issuer?.code || '',
    documentIssuerError: issuer?.error || '',
    unitVerified: false,
    dispatchRecipientRoles: allowedRecipientRoles(session),
    canReviewOwnAttention: canAttendSession(session),
    canAttendAssignments: attentionWritesEnabled && canAttendSession(session),
    canIssueInstitutionalResponse: officialWritesAvailable && canIssueResponse(session),
    canLinkOfficialResponse: !trial && responseLinkEnabled() && holdsWriterLease && canLinkResponse(session),
    csrfToken: session.csrfToken,
    expiresAt: session.expiresAt,
  }
}
function approvedResponseEmissionAvailable(session, issuer) {
  return session.authorizationStatus === 'active' && session.capabilities?.includes('documents:write') &&
    session.functionalRole === 'direccion' && canIssueResponse(session) &&
    publicSession(session, issuer).officialWritesEnabled && canWriteResponseProposals(config, session)
}

async function getKeycloakClient() {
  if (!keycloakClientPromise) {
    keycloakClientPromise = Issuer.discover(config.keycloak.issuer).then((issuer) => new issuer.Client({
      client_id: config.keycloak.clientId,
      client_secret: config.keycloak.clientSecret,
      redirect_uris: [config.keycloak.redirectUri],
      response_types: ['code'],
    }))
  }
  return keycloakClientPromise
}

function applicationSessionFields(role, userId) {
  return {
    roleId: role.roleId, dependency: role.dependency, functionalRole: role.functionalRole,
    unitDispatchRequired: config.groupMappings.dynamicGroups?.includes(role.dependency) ||
      Boolean(role.unit) || hierarchyOperationReady(config, 'createUnits', role.dependency),
    functionalIdentity: role, authorizationStatus: role.authorizationStatus, unit: role.unit || null,
    userInboxNodeId: config.userInboxNodeIds?.[userId] || '',
    capabilities: role.roleId === 'admin-general' ? ['admin:general'] :
      role.authorizationStatus === 'active' && role.roleId ? ['documents:read', 'documents:write'] : [],
  }
}

async function createAlfrescoSession(provider, authentication, user) {
  if (authentication.identity?.enabled !== true || isServiceIdentity(config, authentication.identity.id)) {
    throw Object.assign(new Error('INSTITUTIONAL_IDENTITY_REJECTED'), { status: 403, category: 'authorization' })
  }
  const role = await resolveAuthenticatedApplicationRole(config, authentication.identity, authentication.groups)
  const userId = authentication.identity.id
  return createSession({
    provider,
    user,
    alfresco: authentication.identity,
    groups: authentication.groups,
    ...applicationSessionFields(role, userId),
    authorization: authentication.authorization,
    ticket: authentication.ticket,
    accessToken: authentication.accessToken,
    refreshToken: authentication.refreshToken,
    tokenExpiresAt: authentication.tokenExpiresAt,
  })
}

async function getConfiguredRecipients(_session, { requireInbox = true } = {}) {
  const { recipients } = await loadInstitutionalDirectory(config)
  return recipients.map((recipient) => {
    const folderId = config.userInboxNodeIds?.[recipient.id]
    return { ...recipient, inboxNodeId: inboxAllowsGenericCreation(folderId) ? folderId : '' }
  })
    .filter((recipient) => !requireInbox || recipient.inboxNodeId)
}

async function requireAdminGeneral(request, response, next) {
  try {
    await revalidateAdminGeneralSession(config, request.session)
    request.adminWriteBlockReason = await adminWriterBlockReason(request.session.authorization)
    return next()
  } catch (error) {
    return response.status(error.status || 403).json({ error: error.code || 'ADMIN_GENERAL_FORBIDDEN' })
  }
}

async function requireAdminGeneralWrite(request, response, next) {
  const error = await adminWriterBlockReason(request.session.authorization)
  if (listAdminGeneralInFlight().length) return response.status(409).json({ error: 'ADMIN_GENERAL_OPERATION_PENDING' })
  if (error) return response.status(503).json({ error })
  return next()
}

function releaseAdminGeneralInFlight(request) {
  request.adminGeneralOperationRelease?.()
  delete request.adminGeneralOperationRelease
}

function trackAdminGeneralOperation(action) {
  return (request, response, next) => {
    const candidate = request.body?.operationId
    const operationId = typeof candidate === 'string' && /^[A-Za-z0-9._:-]{1,200}$/.test(candidate)
      ? candidate : crypto.randomUUID()
    let journaled = false
    request.beforeAdminWrite = async () => {
      const code = await adminWriterBlockReason(request.session.authorization)
      if (code) throw Object.assign(new Error(code), { code, status: 503 })
      if (!journaled) {
        setAdminGeneralPilotPendingOperation(config, { operationId, action })
        journaled = true
      }
    }
    const startedAt = new Date().toISOString()
    request.adminGeneralOperationRelease = trackAdminGeneralInFlight({ operationId, action, startedAt })
    let settled = false
    response.once('finish', () => {
      if (!journaled || settled || response.statusCode === 202 || response.statusCode >= 500) return
      settled = true
      try { setAdminGeneralPilotPendingOperation(config, null) }
      catch (error) { console.error('[admin-general-pilot] operation completion remains pending', { code: error.code || 'ADMIN_GENERAL_PILOT_LEASE_UNAVAILABLE' }) }
    })
    next()
  }
}

function adminGeneralServiceFor(request, { writeBlockReason = request.adminWriteBlockReason, beforeWrite = request.beforeAdminWrite } = {}) {
  let closureReady = false
  try {
    assertClosureWritesEnabled(config)
    closureReady = true
  } catch { /* Keep administration available for inspection and recovery. */ }
  return createAdminGeneralService({ settings: config, authorization: request.session.authorization,
    beforeWrite: beforeWrite || (() => { throw Object.assign(new Error('ADMIN_GENERAL_WRITES_NOT_READY'), { code: 'ADMIN_GENERAL_WRITES_NOT_READY', status: 503 }) }),
    writeBlockReason,
    writesReady: writeBlockReason === null && adminGeneralWriteReady(config),
    provisioningReady: Boolean(config.adminGeneral.documentRootId && continuous && pilotLeaseIsHeld(config) &&
      config.hierarchyPilot.dependency.toUpperCase() === 'REGISTERED' && hierarchyPilotLeaseIsHeld(config) &&
      hierarchyUnitWritesAvailable && hierarchyHeadWritesAvailable && hierarchySpecialistWritesAvailable &&
      officialEmissionService.status().enabled && config.dispatchPilot.writesEnabled && config.officialEmission.directWritesEnabled &&
      config.dispatchPilot.attentionWritesEnabled && closureReady && config.officialEmission.draftWritesEnabled &&
      config.dispatchPilot.proposalWritesEnabled && config.dispatchPilot.responseLinkWritesEnabled &&
      responseTimesWritesAvailable && responseTimesPilotLeaseIsHeld(config)),
    readAssignments: async () => (await hierarchyRepository.listAssignments({ includeInactive: false })).assignments,
    readUnits: async dependency => (await hierarchyRepository.listUnits({ dependency, includeInactive: false })).units,
    readDispatches: async () => dispatchRepository.allRecords(request.session) })
}

async function loadRecipientDependencyCatalog() {
  const configured = await hierarchyDirectory.listDependencyCatalog()
  if (!config.adminGeneral?.officesContainerNodeId || !config.hierarchyService?.username || !config.hierarchyService?.password) return configured
  const authorization = `Basic ${Buffer.from(`${config.hierarchyService.username}:${config.hierarchyService.password}`).toString('base64')}`
  const persisted = officeContext()?.registry ? [...officeContext().registry.values()] :
    await createAdminGeneralService({ settings: config, authorization }).listOffices()
  const byCode = new Map(configured.map(office => [String(office.id).toUpperCase(), office]))
  for (const office of persisted) {
    const code = office.codigoOficina.toUpperCase()
    const configuredGroup = config.groupMappings.dependencies?.[code]
    const groups = (Array.isArray(configuredGroup) ? configuredGroup : [configuredGroup]).filter(Boolean)
    if (!groups.includes(office.grupoOficina) || config.officeGroupIds?.[code] !== office.grupoOficina) continue
    byCode.set(code, { id: code, acronym: office.siglaOficina, name: office.nombreOficina,
      description: office.descripcionOficina || '', officeActive: office.oficinaActiva })
  }
  return [...byCode.values()]
}

function inboxAllowsGenericCreation(folderId) {
  return Boolean(folderId && (!continuous || config.documentWriteAcceptance?.folderIds.has(folderId)))
}

function sessionFromRequest(request) {
  return getSession(sessionIdFromRequest(request))
}

async function refreshSessionIfNeeded(session) {
  if (session.provider !== 'keycloak-oidc' || !session.refreshToken || !session.tokenExpiresAt || session.tokenExpiresAt > Math.floor(Date.now() / 1000) + 60) return
  const client = await getKeycloakClient()
  const tokens = await client.refresh(session.refreshToken)
  session.accessToken = tokens.access_token
  session.refreshToken = tokens.refresh_token || session.refreshToken
  session.tokenExpiresAt = tokens.expires_at
  session.authorization = `Bearer ${tokens.access_token}`
}

async function requireSession(request, response, next) {
  const session = sessionFromRequest(request)
  if (!session) return response.status(401).json({ error: 'SESSION_REQUIRED' })
  try {
    await refreshSessionIfNeeded(session)
    if (config.groupMappings.dynamicGroups?.includes(session.dependency) || officeContext()?.registry?.has(session.dependency)) {
      try { request.institutionalIdentity = await revalidateInstitutionalIdentity(config, session) }
      catch (error) { return response.status(error.status || 503).json({ error: 'INSTITUTIONAL_IDENTITY_REJECTED' }) }
    }
    request.session = session
    return next()
  } catch {
    deleteSession(session.id)
    clearCookie(response, SESSION_COOKIE, cookieOptions())
    return response.status(401).json({ error: 'SESSION_EXPIRED' })
  }
}

function requireCsrf(request, response, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return next()
  if (request.get('x-csrf-token') !== request.session.csrfToken) {
    return response.status(403).json({ error: 'CSRF_VALIDATION_FAILED' })
  }
  return next()
}

async function requireInstitutionalIdentity(request, response, next) {
  try {
    request.institutionalIdentity ??= await revalidateInstitutionalIdentity(config, request.session)
    return next()
  } catch (error) {
    return response.status(error.status || 503).json({ error: error.message })
  }
}

const closureSettings = closureSettingsForLease(config, pilotLeaseIsHeld(config))
installClosureRoutes(app, closureSettings, { repository: dispatchRepository, requireSession, requireCsrf })

app.get('/api/auth/login', async (request, response) => {
  try {
    const client = await getKeycloakClient()
    const codeVerifier = generators.codeVerifier()
    const transaction = {
      state: generators.state(),
      nonce: generators.nonce(),
      codeVerifier,
    }
    const stateId = createOidcTransaction(transaction)
    setCookie(response, OIDC_COOKIE, stateId, cookieOptions(10 * 60))
    return response.redirect(client.authorizationUrl({
      scope: 'openid profile email',
      response_mode: 'query',
      state: transaction.state,
      nonce: transaction.nonce,
      code_challenge: generators.codeChallenge(codeVerifier),
      code_challenge_method: 'S256',
    }))
  } catch {
    return response.status(503).json({ error: 'SSO_UNAVAILABLE' })
  }
})

app.get('/api/auth/callback', async (request, response) => {
  try {
    const transactionId = request.headers.cookie?.match(/(?:^|;\s*)gd_oidc_transaction=([^;]+)/)?.[1]
    const transaction = consumeOidcTransaction(transactionId)
    if (!transaction || request.query.state !== transaction.state) return response.status(400).send('Invalid authentication transaction.')
    const client = await getKeycloakClient()
    const tokens = await client.callback(config.keycloak.redirectUri, request.query, {
      state: transaction.state,
      nonce: transaction.nonce,
      code_verifier: transaction.codeVerifier,
    })
    const user = await client.userinfo(tokens.access_token)
    const authentication = config.ssoAuthMode === 'bearer'
      ? await authenticateBearer(config.alfrescoTarget, tokens.access_token, config.institutionalGroupReader)
      : null
    if (!authentication) return response.status(503).send('Alfresco SSO integration is not configured.')
    if (transaction.removal) {
      const session = sessionFromRequest(request)
      const challenge = transaction.removal
      clearCookie(response, OIDC_COOKIE, cookieOptions())
      response.set('Cache-Control', 'no-store')
      if (!validRemovalLogin(session, challenge, tokens.claims()) ||
          !sameRemovalIdentity(session, authentication.identity) ||
          session.removalChallenge?.state !== transaction.state ||
          !await verifyAdminGeneralIdentity(config, authentication.identity)) {
        return response.status(403).send('No se pudo confirmar tu identidad.')
      }
      await revalidateAdminGeneralSession(config, session)
      if (session.removalChallenge?.state !== transaction.state) return response.sendStatus(403)
      session.removalChallenge.confirmedAt = Date.now()
      return response.send('Identidad confirmada. Puedes cerrar esta ventana y volver a Oficinas.')
    }
    const session = await createAlfrescoSession('keycloak-oidc', {
      ...authentication,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      tokenExpiresAt: tokens.expires_at,
    }, user)
    clearCookie(response, OIDC_COOKIE, cookieOptions())
    setCookie(response, SESSION_COOKIE, signedSessionId(session.id), cookieOptions())
    return response.redirect('/')
  } catch (error) {
    return response.status(error.status === 401 || error.status === 403 ? error.status : 502).send('No se pudo vincular la identidad institucional con Alfresco.')
  }
})

app.post(['/api/auth/basic', '/api/auth/login'], async (request, response) => {
  if (!config.basicAuthEnabled) return response.status(404).json({ error: 'BASIC_AUTH_DISABLED' })
  const username = String(request.body?.username || '').trim()
  const password = String(request.body?.password || '')
  if (!username || !password) return response.status(400).json({ error: 'CREDENTIALS_REQUIRED' })
  try {
    logAuthDiagnostic('basic-authentication', 'started')
    const authentication = await authenticateBasic(config.alfrescoTarget, username, password, config.institutionalGroupReader)
    logAuthDiagnostic('basic-authentication', 'alfresco-identity-verified')
    const session = await createAlfrescoSession('alfresco-basic', authentication, {
      id: authentication.identity.id,
      name: authentication.identity.displayName || authentication.identity.id,
      username: authentication.identity.id,
    })
    logAuthDiagnostic('basic-authentication', 'session-created')
    setCookie(response, SESSION_COOKIE, signedSessionId(session.id), cookieOptions())
    logAuthDiagnostic('basic-authentication', 'cookie-created')
    return response.json(publicSession(session, await sessionDocumentIssuer(session)))
  } catch (error) {
    logAuthDiagnostic('basic-authentication', `failed-${error.category || 'internal'}`)
    if (error.category === 'authorization' && error.status === 401) {
      return response.status(401).json({ error: 'INVALID_CREDENTIALS' })
    }
    if (error.category === 'authorization' && error.status === 403) {
      return response.status(403).json({ error: 'ALFRESCO_FORBIDDEN' })
    }
    if (error.category === 'network' || error.category === 'upstream') {
      return response.status(503).json({ error: 'ALFRESCO_UNAVAILABLE' })
    }
    return response.status(502).json({ error: 'ALFRESCO_AUTHENTICATION_ERROR' })
  }
})

app.get('/api/auth/me', async (request, response) => {
  const session = sessionFromRequest(request)
  if (!session) return response.status(401).json({ authenticated: false })
  return response.json(publicSession(session, await sessionDocumentIssuer(session)))
})

app.post('/api/auth/verify-assignment', requireSession, requireCsrf, async (request, response) => {
  response.set('Cache-Control', 'no-store')
  const { session } = request
  if (session.authorizationStatus === 'active') return response.status(409).json({ error: 'SESSION_ALREADY_ACTIVE' })
  try {
    const person = await getAlfrescoIdentity(config.alfrescoTarget, session.authorization)
    if (person.id !== session.alfresco?.id || person.enabled !== true || isServiceIdentity(config, person.id)) {
      return response.status(403).json({ error: 'INSTITUTIONAL_IDENTITY_REJECTED' })
    }
    const groups = await readInstitutionalGroups(config.alfrescoTarget, person.id, session.authorization, undefined, config.institutionalGroupReader)
    const role = await resolveAuthenticatedApplicationRole(config, person, groups)
    Object.assign(session, applicationSessionFields(role, person.id), { alfresco: person, groups })
    return response.json(publicSession(session, await sessionDocumentIssuer(session)))
  } catch (error) {
    return response.status(error.status || 503).json({ error: 'ASSIGNMENT_VERIFICATION_UNAVAILABLE' })
  }
})

app.get('/api/document-types', requireSession, requireInstitutionalIdentity, async (request, response) => {
  try {
    const model = await readInstitutionalDocumentTypeModel(config)
    return response.json({ documentTypes: documentTypesForRole(model, request.institutionalIdentity) })
  } catch (error) {
    const code = error.message.startsWith('DOCUMENT_TYPE_') ? error.message : 'DOCUMENT_TYPE_CATALOG_UNAVAILABLE'
    return response.status(error.status || 503).json({ error: code })
  }
})

app.get('/api/directory/recipients', requireSession, requireInstitutionalIdentity, async (request, response) => {
  if (request.session.authorizationStatus !== 'active') return response.status(403).json({ error: 'ROLE_NOT_CONFIGURED' })
  if (!Object.keys(config.groupMappings.dependencies || {}).length || !Object.keys(config.groupMappings.functions || {}).length) {
    return response.status(503).json({ error: 'GROUP_MAPPINGS_REQUIRED' })
  }
  try {
    const recipients = await getConfiguredRecipients(request.session, { requireInbox: false })
    return response.json({ recipients })
  } catch {
    return response.status(502).json({ error: 'RECIPIENT_DIRECTORY_UNAVAILABLE' })
  }
})

async function readOfficialRecipientDirectory(session, dependency, dependencyCatalog) {
  return readRecipientDirectory({ dependency, session, settings: config,
    hierarchyReadService, directory: hierarchyDirectory, dependencyCatalog: dependencyCatalog || await loadRecipientDependencyCatalog() })
}

app.get('/api/documents/recipient-directory', requireSession, requireInstitutionalIdentity, async (request, response) => {
  response.set('Cache-Control', 'no-store')
  try {
    if (request.query.purpose === 'personal') {
      if (!request.session.capabilities?.includes('documents:write')) return response.status(403).json({ error: 'RECIPIENT_DIRECTORY_FORBIDDEN' })
      const recipients = await getConfiguredRecipients(request.session)
      return response.json({ recipients: recipients.filter(recipient => inboxAllowsGenericCreation(recipient.inboxNodeId)) })
    }
    const dependencyCatalog = await loadRecipientDependencyCatalog()
    const dependencies = listRecipientDependencies(request.session, config, dependencyCatalog)
    const dependency = request.query.dependency
    if (!dependency) {
      const verified = await Promise.all(dependencies.map(async item => ({
        ...item,
        officeReceiptAvailable: item.available && await officialEmissionService.officeReceiptAvailable(request.session, item.id),
      })))
      return response.json({ source: 'institutional-configuration', dependencies: verified })
    }
    return response.json(await readOfficialRecipientDirectory(request.session, dependency, dependencyCatalog))
  } catch (error) {
    const status = error.status || 503
    const known = ['RECIPIENT_DIRECTORY_FORBIDDEN', 'RECIPIENT_DEPENDENCY_NOT_ALLOWED'].includes(error.code)
    return response.status(status).json({ error: known ? error.code : 'RECIPIENT_DIRECTORY_UNAVAILABLE' })
  }
})

app.get('/api/admin/general/capabilities', requireSession, requireAdminGeneral, async (request, response) => {
  response.set('Cache-Control', 'no-store')
  try {
    return response.json({ role: 'admin-general', capabilities: await adminGeneralServiceFor(request).capabilities() })
  }
  catch (error) { return response.status(error.status || 503).json({ error: error.code || 'ADMIN_GENERAL_CAPABILITIES_UNAVAILABLE' }) }
})

app.get('/api/admin/general/offices', requireSession, requireAdminGeneral, async (request, response) => {
  response.set('Cache-Control', 'no-store')
  if (Object.keys(request.query).length) return response.status(400).json({ error: 'ADMIN_GENERAL_QUERY_INVALID' })
  try { return response.json({ offices: await adminGeneralServiceFor(request).operationalOffices() }) }
  catch (error) { return response.status(error.status || 503).json({ error: error.code || 'ADMIN_GENERAL_OFFICES_UNAVAILABLE' }) }
})

app.get('/api/admin/general/offices/link-plan', requireSession, requireAdminGeneral, async (request, response) => {
  response.set('Cache-Control', 'no-store')
  if (Object.keys(request.query).length) return response.status(400).json({ error: 'ADMIN_GENERAL_QUERY_INVALID' })
  try { return response.json({ plan: await adminGeneralServiceFor(request).planExistingOfficeLinks() }) }
  catch (error) { return response.status(error.status || 503).json({ error: error.code || 'ADMIN_GENERAL_LINK_PLAN_UNAVAILABLE' }) }
})

app.get('/api/admin/general/directors/candidates', requireSession, requireAdminGeneral, async (request, response) => {
  response.set('Cache-Control', 'no-store')
  if (Object.keys(request.query).some(key => !['search', 'officeCode'].includes(key)) ||
      typeof request.query.search !== 'string' || request.query.search.length > 120 ||
      request.query.officeCode !== undefined && (typeof request.query.officeCode !== 'string' || request.query.officeCode.length > 32)) {
    return response.status(400).json({ error: 'ADMIN_GENERAL_QUERY_INVALID' })
  }
  try {
    return response.json({ candidates: await adminGeneralServiceFor(request).directorCandidates(request.query.search, request.query.officeCode || '') })
  } catch (error) { return response.status(error.status || 503).json({ error: error.code || 'ADMIN_GENERAL_DIRECTOR_CANDIDATES_UNAVAILABLE' }) }
})

app.get('/api/admin/general/audit', requireSession, requireAdminGeneral, async (request, response) => {
  response.set('Cache-Control', 'no-store')
  if (Object.keys(request.query).length) return response.status(400).json({ error: 'ADMIN_GENERAL_QUERY_INVALID' })
  try { return response.json({ events: await adminGeneralServiceFor(request).listAudit(), activeOperations: listAdminGeneralInFlight() }) }
  catch (error) { return response.status(error.status || 503).json({ error: error.code || 'ADMIN_GENERAL_AUDIT_UNAVAILABLE' }) }
})

app.post('/api/admin/general/pilot/recover-lease', requireSession, requireCsrf, requireAdminGeneral, async (request, response) => {
  response.set('Cache-Control', 'no-store')
  const configurationError = adminWriterConfigurationError()
  if (configurationError) return response.status(503).json({ error: configurationError })
  if (adminRecoveryInProgress) return response.status(409).json({ error: 'ADMIN_GENERAL_RESERVATION_BUSY' })
  adminRecoveryInProgress = true
  const authorization = request.session.authorization
  const beforeWrite = () => adminWriterReservation.assertHeld(authorization)
  const readyCapabilities = () => adminGeneralServiceFor(request, { writeBlockReason: null }).capabilities()
  const recoveryRequired = (assessment) => {
    throw Object.assign(new Error('ADMIN_GENERAL_LEGACY_RECOVERY_REQUIRES_REVIEW'), {
      code: 'ADMIN_GENERAL_LEGACY_RECOVERY_REQUIRES_REVIEW', status: 409, assessment,
    })
  }
  try {
    const service = adminGeneralServiceFor(request, { beforeWrite })
    if (await adminWriterBlockReason(authorization) === null) {
      return response.json({ recovered: true, capabilities: await readyCapabilities() })
    }
    // A lost reservation cannot be reacquired by a running local writer.
    if (adminGeneralWriteReady(config)) await beforeWrite()
    if (!(await service.capabilities()).auditAppendAllowed) {
      return response.status(403).json({ error: 'ADMIN_GENERAL_AUDIT_CREATE_FORBIDDEN' })
    }
    const ownerSnapshot = inspectAdminGeneralPilotLeaseOwner(config)
    const reconcileRegistration = request.body?.reconcileRegistration === true
    let assessment
    const verify = async () => {
      const auditAssessment = await service.assessLegacyLeaseRecovery()
      const pending = auditAssessment.pendingOperations[0]
      const canReconcileRegistration = Boolean(ownerSnapshot.pendingRegistrationId && config.dispatchPilot.environment === 'dev' &&
        auditAssessment.auditReadComplete && !auditAssessment.ambiguousOperationCount &&
        (auditAssessment.safeToRecover || (auditAssessment.pendingOperationCount === 1 &&
          pending?.operationId === ownerSnapshot.pendingRegistrationId && pending.action === 'CREAR_USUARIO_LOCAL' &&
          pending.officeCode === 'SIN_DEPENDENCIA' && pending.userState === 'USER_ACTIVE' && pending.membershipState === 'MEMBERSHIP_PRESENT')))
      assessment = { ...auditAssessment, ownerState: ownerSnapshot.state, canReconcileRegistration }
      if (reconcileRegistration ? !canReconcileRegistration : ownerSnapshot.pendingRegistrationId || !assessment.safeToRecover) {
        recoveryRequired(assessment)
      }
    }
    await adminWriterReservation.acquire(authorization, verify)
    if (reconcileRegistration) {
      const { release } = await resumeLocalRegistration(config, process.env, service, request.session.alfresco.id)
      leaseLifecycle.register(release)
      assessment = await service.assessLegacyLeaseRecovery()
    } else {
      leaseLifecycle.register(recoverAdminGeneralPilotLease(config, process.env, { ...assessment, ownerSnapshot }))
    }
    lastAdminRecoveryError = null
    const capabilities = await readyCapabilities()
    return response.json({ recovered: capabilities.pilotLeaseReady === true, assessment, capabilities })
  } catch (error) {
    lastAdminRecoveryError = error.code || 'ADMIN_GENERAL_PILOT_LEASE_UNAVAILABLE'
    return response.status(error.status || 503).json({ error: lastAdminRecoveryError,
      ...(error.assessment ? { assessment: error.assessment } : {}) })
  } finally {
    adminRecoveryInProgress = false
  }
})

app.post('/api/admin/general/offices', requireSession, requireCsrf, requireAdminGeneral, requireAdminGeneralWrite, trackAdminGeneralOperation('CREATE_OFFICE'), async (request, response) => {
  response.set('Cache-Control', 'no-store')
  try { return response.status(201).json({ office: await adminGeneralServiceFor(request).createOffice(request.body, request.session.alfresco.id) }) }
  catch (error) { return response.status(error.status || 502).json({ error: error.code || 'ADMIN_GENERAL_OFFICE_CREATE_FAILED', ...(error.code === 'ADMIN_GENERAL_OFFICE_OUTCOME_UNKNOWN' ? { uncertain: true } : {}) }) }
  finally { releaseAdminGeneralInFlight(request) }
})

app.post('/api/admin/general/offices/link-existing', requireSession, requireCsrf, requireAdminGeneral, requireAdminGeneralWrite, trackAdminGeneralOperation('LINK_EXISTING_OFFICES'), async (request, response) => {
  response.set('Cache-Control', 'no-store')
  try { return response.json({ offices: await adminGeneralServiceFor(request).linkExistingOffices(request.session.alfresco.id, request.body?.codes) }) }
  catch (error) { return response.status(error.status || 502).json({ error: error.code || 'ADMIN_GENERAL_LINK_FAILED', ...(error.code === 'ADMIN_GENERAL_OFFICE_OUTCOME_UNKNOWN' ? { uncertain: true } : {}) }) }
  finally { releaseAdminGeneralInFlight(request) }
})

app.put('/api/admin/general/offices/:officeId', requireSession, requireCsrf, requireAdminGeneral, requireAdminGeneralWrite, trackAdminGeneralOperation('UPDATE_OFFICE'), async (request, response) => {
  response.set('Cache-Control', 'no-store')
  try { return response.json({ office: await adminGeneralServiceFor(request).updateOffice(request.params.officeId, request.body, request.session.alfresco.id) }) }
  catch (error) { return response.status(error.status || 502).json({ error: error.code || 'ADMIN_GENERAL_OFFICE_UPDATE_FAILED', ...(error.code === 'ADMIN_GENERAL_OFFICE_OUTCOME_UNKNOWN' ? { uncertain: true } : {}) }) }
  finally { releaseAdminGeneralInFlight(request) }
})

const officeManagementPath = '/api/admin/general/offices/:code'
function officeManagementResponse(handler) {
  return async (request, response) => {
    response.set('Cache-Control', 'no-store')
    try { return response.json(await handler(adminGeneralServiceFor(request), request)) }
    catch (error) { return response.status(error.status || 503).json({ error: error.code || 'ADMIN_GENERAL_OFFICE_MANAGEMENT_UNAVAILABLE' }) }
    finally { releaseAdminGeneralInFlight(request) }
  }
}

app.post(officeManagementPath + '/provision', requireSession, requireCsrf, requireAdminGeneral, requireAdminGeneralWrite,
  trackAdminGeneralOperation('PROVISION_OFFICE'),
  officeManagementResponse((service, request) => service.provisionOffice(request.params.code, request.body, request.session.alfresco.id)))

app.get(officeManagementPath + '/director-candidates', requireSession, requireAdminGeneral,
  officeManagementResponse(async (service, request) => ({ candidates: await service.directorCandidates(request.query.search, request.params.code) })))
app.post(officeManagementPath + '/director', requireSession, requireCsrf, requireAdminGeneral, requireAdminGeneralWrite,
  trackAdminGeneralOperation('ASSIGN_OFFICE_DIRECTOR'),
  officeManagementResponse((service, request) => service.assignDirector(request.params.code, request.body, request.session.alfresco.id)))

app.get('/api/admin/general/users', requireSession, requireAdminGeneral,
  officeManagementResponse((service, request) => service.listUsers(request.query, async () => {
    const [units, assignments] = await Promise.all([
      hierarchyRepository.listUnits({ includeInactive: false }),
      hierarchyRepository.listAssignments({ includeInactive: false }),
    ])
    return { units: units.units, assignments: assignments.assignments }
  })))
app.get('/api/admin/general/users/group-status', requireSession, requireAdminGeneral,
  officeManagementResponse(service => service.generalUsersGroupStatus()))
app.get('/api/admin/general/users/local/offices', requireSession, requireAdminGeneral,
  officeManagementResponse(async service => ({ offices: await service.localUserOffices() })))
app.post('/api/admin/general/users/local', requireSession, requireCsrf, requireAdminGeneral, requireAdminGeneralWrite, trackAdminGeneralOperation('CREATE_LOCAL_USER'), async (request, response) => {
  response.set('Cache-Control', 'no-store')
  try {
    const result = await adminGeneralServiceFor(request).createLocalUser(request.body, request.session.alfresco.id)
    return response.status(result.result === 'COMPLETADA' ? 201 : 202).json(result)
  } catch (error) { return response.status(error.status || 503).json({ error: error.code || 'ADMIN_GENERAL_USER_OUTCOME_UNKNOWN' }) }
  finally { releaseAdminGeneralInFlight(request) }
})
app.get(officeManagementPath + '/members', requireSession, requireAdminGeneral,
  officeManagementResponse((service, request) => service.officeMembers(request.params.code, { summary: request.query.summary === 'true' })))
app.get(officeManagementPath + '/candidates', requireSession, requireAdminGeneral,
  officeManagementResponse((service, request) => service.participantCandidates(request.params.code, request.query.search)))
app.post(officeManagementPath + '/members', requireSession, requireCsrf, requireAdminGeneral, requireAdminGeneralWrite,
  trackAdminGeneralOperation('ADD_OFFICE_MEMBER'),
  officeManagementResponse((service, request) => service.addParticipant(request.params.code, request.body, request.session.alfresco.id)))
app.delete(officeManagementPath + '/members', requireSession, requireCsrf, requireAdminGeneral, requireAdminGeneralWrite,
  trackAdminGeneralOperation('REMOVE_OFFICE_MEMBER'),
  officeManagementResponse((service, request) => service.removeParticipant(request.params.code, request.body, request.session.alfresco.id)))
app.get(officeManagementPath + '/removal-status', requireSession, requireAdminGeneral,
  officeManagementResponse(async (service, request) => {
    const assessment = await service.officeRemovalStatus(request.params.code, request.query.userId,
      async () => (await hierarchyRepository.listAssignments({ includeInactive: false })).assignments)
    const pending = listAdminGeneralInFlight()
    if (!request.query.userId && pending.length) {
      assessment.allowed = false
      assessment.blockers = [...new Set([...(assessment.blockers || []), 'ADMIN_GENERAL_PENDING_OPERATIONS_EXIST'])]
      assessment.checks = { ...(assessment.checks || {}), pendingOperations: { status: 'BLOCKED', count: pending.length } }
    }
    return assessment
  }))
app.post(officeManagementPath + '/removal-reauth', requireSession, requireCsrf, requireAdminGeneral, requireAdminGeneralWrite, async (request, response) => {
  response.set('Cache-Control', 'no-store')
  const { session } = request
  const { password, operationId, resume } = request.body || {}
  if (request.body) delete request.body.password
  if (typeof operationId !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(operationId)) {
    return response.status(400).json({ error: 'ADMIN_GENERAL_REAUTH_REQUIRED' })
  }
  const sso = session.provider === 'keycloak-oidc'
  if (!(sso && resume === true) && !checkRemovalAttempt(session.alfresco.id)) {
    return response.status(429).json({ error: 'ADMIN_GENERAL_REAUTH_LIMIT' })
  }
  try {
    if (sso && resume !== true) {
      const client = await getKeycloakClient()
      const codeVerifier = generators.codeVerifier()
      const removal = { sessionId: session.id, operationId, code: request.params.code, startedAt: Date.now() }
      const transaction = { state: generators.state(), nonce: generators.nonce(), codeVerifier, removal }
      session.removalChallenge = { ...removal, state: transaction.state }
      setCookie(response, OIDC_COOKIE, createOidcTransaction(transaction), cookieOptions(120))
      return response.json({ url: client.authorizationUrl({
        scope: 'openid profile email', prompt: 'login', max_age: 0, response_mode: 'query',
        state: transaction.state, nonce: transaction.nonce,
        code_challenge: generators.codeChallenge(codeVerifier), code_challenge_method: 'S256',
      }) })
    }
    if (sso) {
      const pending = session.removalChallenge
      if (!pending || pending.operationId !== operationId || pending.code !== request.params.code ||
          Date.now() - pending.startedAt >= 120_000) return response.status(401).json({ error: 'ADMIN_GENERAL_REAUTH_FAILED' })
      if (!pending.confirmedAt) return response.status(202).json({ waiting: true })
      delete session.removalChallenge
    } else {
      if (session.provider !== 'alfresco-basic' || typeof password !== 'string' || !password || password.length > 512) {
        return response.status(400).json({ error: 'ADMIN_GENERAL_REAUTH_REQUIRED' })
      }
      const basic = 'Basic ' + Buffer.from(session.alfresco.id + ':' + password).toString('base64')
      const identity = await getAlfrescoIdentity(config.alfrescoTarget, basic)
      if (!sameRemovalIdentity(session, identity) || !await verifyAdminGeneralIdentity(config, identity)) {
        return response.status(401).json({ error: 'ADMIN_GENERAL_REAUTH_FAILED' })
      }
    }
    const assessment = await adminGeneralServiceFor(request).officeRemovalStatus(request.params.code)
    if (listAdminGeneralInFlight().length) {
      assessment.allowed = false
      assessment.blockers = [...new Set([...(assessment.blockers || []), 'ADMIN_GENERAL_PENDING_OPERATIONS_EXIST'])]
    }
    if (!assessment.allowed) return response.status(409).json({ error: assessment.blockers?.[0] || 'ADMIN_GENERAL_OFFICE_RETIREMENT_BLOCKED', assessment })
    const grant = issueAdminOfficeRemovalAuthorization({ sessionId: request.session.id, userId: session.alfresco.id,
      officeId: assessment.office.id, officeCode: assessment.office.code, operationId,
      assessmentFingerprint: adminOfficeRemovalAssessmentFingerprint(assessment) })
    return response.json(grant)
  } catch (error) {
    return response.status(error.status || 503).json({ error: error.status === 401 || error.status === 403 ? 'ADMIN_GENERAL_REAUTH_FAILED' : error.code || 'ADMIN_GENERAL_REAUTH_UNAVAILABLE' })
  }
})
app.delete(officeManagementPath, requireSession, requireCsrf, requireAdminGeneral, requireAdminGeneralWrite,
  trackAdminGeneralOperation('RETIRE_OFFICE'), async (request, response) => {
    response.set('Cache-Control', 'no-store')
    const { authorizationToken, operationId } = request.body || {}
    try {
      if (!authorizationToken || typeof operationId !== 'string') {
        return response.status(403).json({ error: 'ADMIN_GENERAL_REAUTH_REQUIRED' })
      }
      const assessment = await adminGeneralServiceFor(request).officeRemovalStatus(request.params.code)
      const otherOperations = listAdminGeneralInFlight().filter(item => item.operationId !== operationId)
      if (otherOperations.length) {
        assessment.allowed = false
        assessment.blockers = [...new Set([...(assessment.blockers || []), 'ADMIN_GENERAL_PENDING_OPERATIONS_EXIST'])]
      }
      const binding = { sessionId: request.session.id, userId: request.session.alfresco.id,
        officeId: assessment.office?.id, officeCode: assessment.office?.code, operationId,
        assessmentFingerprint: adminOfficeRemovalAssessmentFingerprint(assessment) }
      if (!consumeAdminOfficeRemovalAuthorization(authorizationToken, binding) || !assessment.allowed) {
        return response.status(409).json({ error: assessment.allowed ? 'ADMIN_GENERAL_REAUTH_REQUIRED' : assessment.blockers?.[0] || 'ADMIN_GENERAL_OFFICE_RETIREMENT_BLOCKED', assessment })
      }
      await revalidateAdminGeneralSession(config, request.session)
      const office = await adminGeneralServiceFor(request).retireOffice(request.params.code, request.session.alfresco.id, {
        operationId,
        validateAssessment: current => adminGeneralWriteReady(config) &&
          adminOfficeRemovalAssessmentFingerprint(current) === binding.assessmentFingerprint,
      })
      return response.json({ office, retired: true })
    } catch (error) {
      return response.status(error.status || 503).json({ error: error.code || 'ADMIN_GENERAL_OFFICE_RETIREMENT_FAILED', ...(error.code === 'ADMIN_GENERAL_OFFICE_OUTCOME_UNKNOWN' ? { uncertain: true } : {}) })
    } finally { releaseAdminGeneralInFlight(request) }
  })
app.get(officeManagementPath + '/structure', requireSession, requireAdminGeneral,
  officeManagementResponse(async (_service, request) => {
    const code = request.params.code.toUpperCase()
    const mapped = Object.keys(config.groupMappings.dependencies).some(key => key.toUpperCase() === code)
    const { offices, retired } = await _service.administrativeCatalog()
    if (retired.has(code) || (!mapped && !offices.some(office => office.codigoOficina.toUpperCase() === code))) {
      throw Object.assign(new Error('ADMIN_GENERAL_OFFICE_NOT_FOUND'), { code: 'ADMIN_GENERAL_OFFICE_NOT_FOUND', status: 404 })
    }
    if (mapped) {
      const [structure, directors] = await Promise.all([
        hierarchyReadService.readDependency(code.toLowerCase()),
        hierarchyDirectory.listCandidates({ dependency: code, role: 'direccion' }),
      ])
      return { units: structure.units, assignments: structure.assignments, directors }
    }
    const [units, assignments] = await Promise.all([
      hierarchyRepository.listUnits({ dependency: code.toLowerCase(), includeInactive: false }),
      hierarchyRepository.listAssignments({ dependency: code.toLowerCase(), includeInactive: false }),
    ])
    return { units: units.units, assignments: assignments.assignments, directors: [] }
  }))
app.get('/api/admin/general/directory', requireSession, requireAdminGeneral, async (request, response) => {
  response.set('Cache-Control', 'no-store')
  if (Object.keys(request.query).some(key => key !== 'search') || typeof request.query.search === 'string' && request.query.search.length > 120) {
    return response.status(400).json({ error: 'ADMIN_GENERAL_QUERY_INVALID' })
  }
  try {
    const { offices: persistedOffices, retired } = await adminGeneralServiceFor(request).administrativeCatalog()
    return response.json(await readAdminGeneralDirectory({ directory: hierarchyDirectory, hierarchyReadService,
      retired, persistedOffices, officeGroupIds: config.officeGroupIds, search: request.query.search || '' }))
  } catch (error) { return response.status(error.status || 503).json({ error: error.code || 'ADMIN_GENERAL_DIRECTORY_UNAVAILABLE' }) }
})

app.get('/api/documents/emitted', requireSession, async (request, response) => {
  response.set('Cache-Control', 'no-store')
  if (Object.keys(request.query).length) return response.status(400).json({ error: 'EMITTED_QUERY_NOT_ALLOWED' })
  try {
    await revalidateInstitutionalIdentity(config, request.session)
    return response.json(await listInstitutionalEmitted(config, request.session))
  }
  catch (error) { return response.status(error.status || 502).json({ error: error.message || 'EMITTED_READ_FAILED' }) }
})

app.get('/api/directory/office-inboxes', requireSession, requireInstitutionalIdentity, (request, response) => {
  const dependency = request.session.dependency
  if (request.session.authorizationStatus !== 'active' || !dependency || !request.session.capabilities?.includes('documents:read')) {
    return response.status(403).json({ error: 'DOCUMENT_READ_REQUIRED' })
  }
  const folders = config.officeInboxNodeIds?.[dependency]
  if (!folders?.porAtender || !folders?.porConocimiento) {
    return response.status(503).json({ error: 'OFFICE_INBOX_MAPPING_REQUIRED' })
  }
  return response.json({ folders: { porAtender: folders.porAtender, porConocimiento: folders.porConocimiento } })
})

const receiptNodesPath = '/api/-default-/public/alfresco/versions/1/nodes'
function directorReceiptFolders(session, identity) {
  if (identity?.functionalRole !== 'direccion' || !session.capabilities?.includes('documents:read')) return []
  const office = config.officeInboxNodeIds?.[identity.dependency]
  return [...new Set([office?.porAtender, office?.porConocimiento].filter(id => id && id !== office?.emitidos))]
}

async function receiptServiceAuthorization() {
  const { username, password } = config.distributionService
  if (!username || !password) throw new Error('DISTRIBUTION_SERVICE_NOT_CONFIGURED')
  const authorization = 'Basic ' + Buffer.from(`${username}:${password}`).toString('base64')
  const identity = await getAlfrescoIdentity(config.alfrescoTarget, authorization)
  if (identity.id !== username || identity.enabled !== true || identity.capabilities?.isAdmin !== false) {
    throw new Error('DISTRIBUTION_SERVICE_AUTH_FAILED')
  }
  return authorization
}

function readReceiptNode(path, authorization, query = '', accept = 'application/json') {
  return fetch(buildAlfrescoUrl(config.alfrescoTarget, receiptNodesPath + path, query), {
    method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15_000),
    headers: { Accept: accept, Authorization: authorization },
  })
}

async function* receiptFolderEntries(folderId, authorization) {
  for (let skip = 0; ;) {
    const query = new URLSearchParams({ include: 'properties,association,content,path', where: '(isFile=true)',
      maxItems: '100', skipCount: String(skip) })
    const upstream = await readReceiptNode('/' + encodeURIComponent(folderId) + '/children', authorization, '?' + query)
    if (!upstream.ok) throw new Error('ALFRESCO_RECEIPT_FOLDER_READ_FAILED')
    const list = (await upstream.json())?.list
    if (!Array.isArray(list?.entries) || list.entries.length > 100 || typeof list.pagination?.hasMoreItems !== 'boolean' ||
        skip + list.entries.length > 10_000 || list.pagination.hasMoreItems && !list.entries.length) {
      throw new Error('ALFRESCO_INVALID_LIST_RESPONSE')
    }
    for (const { entry } of list.entries) {
      if (entry?.isFile === true && typeof entry.id === 'string' && /^[A-Za-z0-9-]{1,250}$/.test(entry.id)) yield entry
    }
    if (!list.pagination.hasMoreItems) break
    skip += list.entries.length
  }
}

function isAssociatedReceiptPdf(entry) {
  // Alfresco DEV includes secondary children here and can report isPrimary=true.
  return entry.association?.assocType === 'cm:contains' && entry.content?.mimeType === 'application/pdf'
}

app.get('/api/documents/received/:folderId', requireSession, requireInstitutionalIdentity, async (request, response) => {
  if (request.institutionalIdentity.functionalRole !== 'direccion') {
    return response.status(403).json({ error: 'DIRECTOR_RECEIPT_ROUTE_NOT_APPLICABLE' })
  }
  const { folderId } = request.params
  const folders = directorReceiptFolders(request.session, request.institutionalIdentity)
  if (!folders.includes(folderId)) return response.status(403).json({ error: 'DOCUMENT_FOLDER_NOT_ALLOWED' })
  const entries = new Map()
  let actorRead = false
  try {
    for await (const entry of receiptFolderEntries(folderId, request.session.authorization)) entries.set(entry.id, entry)
    actorRead = true
  } catch { /* A service read can still complete the list for a receipt folder in scope. */ }
  try {
    const authorization = await receiptServiceAuthorization()
    for await (const entry of receiptFolderEntries(folderId, authorization)) {
      if (isAssociatedReceiptPdf(entry) && !entries.has(entry.id)) entries.set(entry.id, entry)
    }
  } catch {
    if (!actorRead) return response.status(502).json({ error: 'ALFRESCO_RECEIPT_FOLDER_READ_FAILED' })
  }
  return response.set('Cache-Control', 'private, no-store').json({ documents: [...entries.values()] })
})

async function readDirectorReceiptContent(session, identity, nodeId) {
  const folders = directorReceiptFolders(session, identity)
  if (!folders.length || !/^[A-Za-z0-9-]{1,250}$/.test(nodeId)) return null
  const authorization = await receiptServiceAuthorization().catch(() => null)
  if (!authorization) return null
  for (const folder of folders) {
    try {
      for await (const entry of receiptFolderEntries(folder, authorization)) {
        if (entry.id === nodeId && isAssociatedReceiptPdf(entry)) {
          return readReceiptNode('/' + encodeURIComponent(nodeId) + '/content', authorization, '?attachment=false', 'application/pdf')
        }
      }
    } catch { /* A failed folder read grants no access. Try the other configured receipt folder. */ }
  }
  return null
}

app.get('/api/auth/status', async (request, response) => {
  try {
    const client = await getKeycloakClient()
    return response.json({ keycloak: { issuer: client.issuer.metadata.issuer, reachable: true }, basicAuthEnabled: config.basicAuthEnabled })
  } catch {
    return response.json({ keycloak: { reachable: false }, basicAuthEnabled: config.basicAuthEnabled })
  }
})

app.post('/api/auth/logout', requireSession, requireCsrf, (request, response) => {
  deleteSession(request.session.id)
  clearCookie(response, SESSION_COOKIE, cookieOptions())
  return response.status(204).end()
})

async function requestBody(request, maxBytes = 25 * 1024 * 1024) {
  if (request.method === 'GET' || request.method === 'HEAD') return undefined
  const contentType = request.get('content-type') || ''
  if (contentType.includes('application/json')) return JSON.stringify(request.body || {})
  const chunks = []
  let totalBytes = 0
  for await (const chunk of request) {
    const buffer = Buffer.from(chunk)
    totalBytes += buffer.length
    if (totalBytes > maxBytes) {
      const error = new Error('Request body exceeds the permitted size.')
      error.status = 413
      throw error
    }
    chunks.push(buffer)
  }
  return Buffer.concat(chunks)
}

const activeDeliveries = new Set()
function responseLinkEnabled() {
  const pilot = config.dispatchPilot
  return isBoundedWriteProfile(pilot.writeProfile) ? pilot.responseLinkWritesEnabled === true : pilot.writesEnabled === true
}
function requireDeliveryLock(request, response, next) {
  const key = request.body?.requestKey || request.body?.nodeId || request.session.id
  if (activeDeliveries.has(key)) return response.status(409).json({ error: 'DELIVERY_IN_PROGRESS' })
  activeDeliveries.add(key)
  let released = false
  const release = () => {
    if (!released) { released = true; activeDeliveries.delete(key) }
  }
  response.once('finish', release)
  // Keep the lock until processing finishes, even if the client disconnects.
  request.deliveryRelease = release
  next()
}

  app.get(['/api/directory/dispatch-recipients', '/api/directory/unit-heads'], requireSession, requireInstitutionalIdentity, async (request, response) => {
    response.set('Cache-Control', 'no-store')
    const roles = dispatchDirectoryRoles(request.session)
    if (!roles.length) return response.status(403).json({ error: 'HIERARCHICAL_DISPATCH_REQUIRED' })
    try {
      if (!request.path.endsWith('/unit-heads') && requiresDispatchUnit(request.session, dispatchRepository.kind, config.hierarchyService.storage)) {
        const { blockedUnitIds, ...directory } = await loadUnitDispatchDirectory(request.session, config)
        directory.blockedUnitCount = blockedUnitIds.length
        if (trial) {
          const recipients = directory.recipients.filter(person => trialRecipientAllowed(trial, person, request.session))
          const units = directory.units.filter(unit => recipients.some(person => person.unit.id === unit.id))
            .map(unit => ({ ...unit, specialists: [] }))
          return response.json({ ...directory, units, recipients, allowedRecipientRoles: roles.filter(role => role === 'jefe-unidad') })
        }
        return response.json({ ...directory, allowedRecipientRoles: roles })
      }
      const directory = await loadDispatchDirectory(config)
      directory.recipients = await resolveManagedRecipients(request.session, directory.recipients, config.organizationalHierarchyProvider)
      const dependency = String(request.session.dependency || '').toLowerCase()
      return response.json({
        recipients: directory.recipients.filter((recipient) =>
          roles.includes(recipient.functionalRole) &&
          (!request.path.endsWith('/unit-heads') || recipient.functionalRole === 'jefe-unidad') &&
          recipient.dependency === dependency &&
          (request.path.endsWith('/unit-heads') || trialRecipientAllowed(trial, recipient, request.session))),
        allowedRecipientRoles: roles,
      })
    } catch (error) {
      return response.status(error.status || 502).json({ error: error.message || 'UNIT_HEAD_DIRECTORY_UNAVAILABLE' })
    }
  })

  function validUnitCode(value, dependency) {
    if (typeof value !== 'string') return false
    const code = value.trim().toUpperCase()
    return /^[A-Z][A-Z0-9]*(?:[-_][A-Z0-9]+)*$/.test(code) && !code.startsWith(dependency.toUpperCase() + '-')
  }

  function requireOfficeHierarchy(request, response) {
    if (request.session.authorizationStatus !== 'active' || request.session.functionalRole !== 'direccion' ||
        !request.session.capabilities?.includes('documents:write') || !request.session.dependency) {
      response.status(403).json({ error: 'DIRECTOR_HIERARCHY_REQUIRED' })
      return false
    }
    return true
  }

  // All writes in this BFF pass through one process queue. The pilot lease and
  // operator attestation are still required because this queue is host-local.
  let institutionalWriteTail = Promise.resolve()
  async function institutionalWriteTurn() {
    const previous = institutionalWriteTail
    let release
    institutionalWriteTail = new Promise(resolve => { release = resolve })
    await previous
    return release
  }
  async function serializeInstitutionalWrite(request, response, next) {
    const release = await institutionalWriteTurn()
    response.once('finish', release)
    next()
  }
  const requireHierarchyPilot = (operation, enabled) => async (request, response, next) => {
    if (!enabled) return next() // Existing per-operation route guard gives its specific 403.
    if (!institutionalWriteReadiness(operation, request.session.dependency)) {
      return response.status(503).json({ error: 'HIERARCHY_PILOT_NOT_READY' })
    }
    try {
      const [container, auditContainer] = await Promise.all([
        hierarchyRepository.getContainer(), hierarchyAuditRepository.getContainer(),
      ])
      if (!container.allowableOperations?.includes('create') ||
          !auditContainer.allowableOperations?.includes('create')) {
        return response.status(403).json({ error: 'HIERARCHY_PILOT_CREATE_PERMISSION_REQUIRED' })
      }
      const pending = await readPendingHierarchyOperations(hierarchyAuditRepository, request.session.dependency)
      const leasePending = hierarchyPilotPendingOperation(config)
      if (leasePending && leasePending.operationId !== request.body?.operationId ||
          pending.some(item => item.operationId !== request.body?.operationId)) {
        return response.status(409).json({ error: 'HIERARCHY_PENDING_RECONCILIATION' })
      }
      return next()
    } catch {
      return response.status(503).json({ error: 'HIERARCHY_AUDIT_COVERAGE_INCOMPLETE' })
    }
  }

  app.get('/api/settings/response-times', requireSession, requireInstitutionalIdentity, async (request, response) => {
    response.set('Cache-Control', 'no-store')
    const session = request.session
    if (!responseTimesReadAllowed(session)) {
      return response.status(403).json({ error: 'RESPONSE_TIMES_READ_NOT_ALLOWED' })
    }
    const dependency = responseTimesDependency(session, config.groupMappings.dependencies)
    if (!dependency) return response.status(403).json({ error: 'RESPONSE_TIMES_DEPENDENCY_NOT_CONFIGURED' })
    try {
      return response.json(await responseTimesService.read(dependency.toLowerCase()))
    } catch (error) {
      const code = error.code === 'RESPONSE_TIMES_ALFRESCO_CONFIGURATION_INVALID'
        ? error.code : 'RESPONSE_TIMES_READ_UNAVAILABLE'
      return response.status(503).json({ error: code })
    }
  })

  app.put('/api/settings/response-times', requireSession, requireCsrf, requireInstitutionalIdentity, async (request, response) => {
    response.set('Cache-Control', 'no-store')
    const session = request.session
    if (!responseTimesWriteAllowed(session)) {
      return response.status(403).json({ error: 'RESPONSE_TIMES_DIRECTOR_REQUIRED' })
    }
    const dependency = responseTimesDependency(session, config.groupMappings.dependencies)
    if (!dependency) return response.status(403).json({ error: 'RESPONSE_TIMES_DEPENDENCY_NOT_CONFIGURED' })
    const actorId = session.alfresco?.id || session.user?.id || ''
    try {
      const result = await responseTimesService.update(dependency.toLowerCase(), actorId, request.body)
      return response.json(result)
    } catch (error) {
      return response.status(error.status || 503).json({
        error: error.code || 'RESPONSE_TIMES_UPDATE_FAILED',
        ...(error.operationId ? { operationId: error.operationId } : {}),
        ...(error.operationStatus ? { operationStatus: error.operationStatus } : {}),
      })
    }
  })

  const directionMembersActor = request => request.session.alfresco?.id || ''
  const directionMembersDependency = request => Object.keys(config.groupMappings.dependencies || {})
    .find(code => code.toLowerCase() === String(request.session.dependency || '').toLowerCase())
  const directionMembersError = (response, error, fallback) => response.status(error.status || 503).json({
    error: error.code || fallback,
    ...(error.partialCommit ? { operationStatus: 'PARCIAL', operationId: error.operationId } : {}),
  })
  app.get('/api/hierarchy/direction-members', requireSession, requireInstitutionalIdentity, async (request, response) => {
    response.set('Cache-Control', 'no-store')
    if (!requireOfficeHierarchy(request, response)) return
    const dependency = directionMembersDependency(request)
    if (!dependency) return response.status(403).json({ error: 'HIERARCHY_DEPENDENCY_MAPPING_UNAVAILABLE' })
    try { return response.json({ members: await app.locals.directionMembersService.list(dependency, directionMembersActor(request)) }) }
    catch (error) { return directionMembersError(response, error, 'DIRECTION_MEMBERS_READ_FAILED') }
  })
  app.get('/api/hierarchy/direction-members/available', requireSession, requireInstitutionalIdentity, async (request, response) => {
    response.set('Cache-Control', 'no-store')
    if (!requireOfficeHierarchy(request, response)) return
    const dependency = directionMembersDependency(request)
    if (!dependency) return response.status(403).json({ error: 'HIERARCHY_DEPENDENCY_MAPPING_UNAVAILABLE' })
    try { return response.json({ users: await app.locals.directionMembersService.available(dependency, directionMembersActor(request)) }) }
    catch (error) { return directionMembersError(response, error, 'DIRECTION_MEMBERS_DIRECTORY_FAILED') }
  })
  app.post('/api/hierarchy/direction-members', requireSession, requireCsrf, requireInstitutionalIdentity, serializeInstitutionalWrite, async (request, response) => {
    if (!requireOfficeHierarchy(request, response)) return
    if (!request.body || Object.keys(request.body).some(key => !['userId', 'operationId'].includes(key))) return response.status(400).json({ error: 'DIRECTION_MEMBERS_REQUEST_INVALID' })
    const dependency = directionMembersDependency(request)
    if (!dependency) return response.status(403).json({ error: 'HIERARCHY_DEPENDENCY_MAPPING_UNAVAILABLE' })
    try { return response.status(201).json(await app.locals.directionMembersService.add(dependency, request.body.userId, directionMembersActor(request), request.body.operationId)) }
    catch (error) { return directionMembersError(response, error, 'DIRECTION_MEMBERS_ADD_FAILED') }
  })
  app.delete('/api/hierarchy/direction-members/:userId', requireSession, requireCsrf, requireInstitutionalIdentity, serializeInstitutionalWrite, async (request, response) => {
    if (!requireOfficeHierarchy(request, response)) return
    const dependency = directionMembersDependency(request)
    if (!dependency || !/^[A-Za-z0-9._-]{1,160}$/.test(request.params.userId || '')) return response.status(400).json({ error: 'DIRECTION_MEMBERS_REQUEST_INVALID' })
    const operationId = request.body?.operationId
    if (Object.keys(request.body || {}).some(key => key !== 'operationId')) return response.status(400).json({ error: 'DIRECTION_MEMBERS_REQUEST_INVALID' })
    try { return response.json(await app.locals.directionMembersService.remove(dependency, request.params.userId, directionMembersActor(request), operationId)) }
    catch (error) { return directionMembersError(response, error, 'DIRECTION_MEMBERS_REMOVE_FAILED') }
  })

  app.get('/api/hierarchy', requireSession, requireInstitutionalIdentity, async (request, response) => {
    response.set('Cache-Control', 'no-store')
    if (!requireOfficeHierarchy(request, response)) return
    let storageMode
    try {
      storageMode = hierarchyStorageMode(config)
    } catch (error) {
      return response.status(error.status || 503).json({ error: error.code || 'HIERARCHY_READ_STORAGE_INVALID' })
    }
    const dependency = String(request.session.dependency).toLowerCase()
    const director = {
      id: request.session.alfresco?.id || request.session.user?.id || '',
      displayName: request.session.alfresco?.displayName || request.session.user?.name || request.session.user?.id || 'Director',
    }
    try {
        assertHierarchyReadConfiguration(config)
        const directoryDependency = Object.keys(config.groupMappings.dependencies || {}).find((key) => key.toLowerCase() === dependency) || dependency.toUpperCase()
        const [hierarchy, pendingHeadChanges, pendingSpecialistReassignments] = await Promise.all([
          hierarchyReadService.readDependency(dependency),
          hierarchyHeadChangeService.listPendingChanges(directoryDependency),
          hierarchySpecialistReassignmentService.listPendingReassignments(directoryDependency),
        ])
        let writeReady = false
        let unitsAllowCreation = false
        let unitsAllowUpdate = false
        if (hierarchyAnyWritesAvailable && institutionalWriteReadiness('createUnits', dependency)) {
          try {
            const [container, auditContainer, pending, unitPermissions] = await Promise.all([
              hierarchyRepository.getContainer(), hierarchyAuditRepository.getContainer(),
              readPendingHierarchyOperations(hierarchyAuditRepository, dependency),
              Promise.all(hierarchy.units.map(unit => hierarchyRepository.getUnitAllowableOperations(unit.id, dependency))),
            ])
            writeReady = container.allowableOperations?.includes('create') &&
              auditContainer.allowableOperations?.includes('create') && pending.length === 0 &&
              !hierarchyPilotPendingOperation(config)
            unitsAllowCreation = unitPermissions.every(operations => operations.includes('create'))
            unitsAllowUpdate = unitPermissions.length > 0 && unitPermissions.every(operations => operations.includes('update'))
          } catch { writeReady = false }
        }
        let unassignedMembers = []
        if (config.adminGeneral.documentRootId && config.hierarchyService.username && config.hierarchyService.password) {
          const authorization = 'Basic ' + Buffer.from(config.hierarchyService.username + ':' + config.hierarchyService.password).toString('base64')
          try {
            const roster = await createAdminGeneralService({ settings: config, authorization })
              .unassignedOfficeMembers(directoryDependency, director.id)
            const assigned = new Set([...hierarchy.assignments.map(a => a.userId), ...hierarchy.recipients.map(p => p.id)])
            unassignedMembers = roster.filter(person => !assigned.has(person.id))
          } catch { unassignedMembers = null }
        }
        return response.json({
          dependency,
          director,
          ...hierarchy,
          unassignedMembers,
          pendingHeadChanges,
          pendingSpecialistReassignments,
          capabilities: {
            createUnits: Boolean(writeReady && hierarchyUnitWritesAvailable),
            editUnits: Boolean(writeReady && hierarchyUnitEditsAvailable && unitsAllowUpdate),
            assignHeads: Boolean(writeReady && hierarchyHeadWritesAvailable && unitsAllowCreation),
            assignSpecialists: Boolean(writeReady && hierarchySpecialistWritesAvailable && unitsAllowCreation),
            changeHeads: false,
            reassignSpecialists: false,
          },
        })
    } catch (error) {
      const safe = safeHierarchyReadError(error)
      return response.status(safe.status).json({ error: safe.error,
        ...(safe.missingConfiguration ? { missingConfiguration: safe.missingConfiguration } : {}) })
    }
  })

  app.get('/api/hierarchy/audit', requireSession, requireInstitutionalIdentity, async (request, response) => {
    response.set('Cache-Control', 'no-store')
    if (!requireOfficeHierarchy(request, response)) return
    let storageMode
    try {
      storageMode = hierarchyStorageMode(config)
    } catch (error) {
      return response.status(error.status || 503).json({ error: error.code || 'HIERARCHY_AUDIT_READ_UNAVAILABLE' })
    }
    if (storageMode !== 'alfresco') {
      return response.status(409).json({ error: 'HIERARCHY_AUDIT_ALFRESCO_REQUIRED' })
    }
    const dependencyKey = Object.keys(config.groupMappings.dependencies || {}).find((key) =>
      key.toLowerCase() === String(request.session.dependency || '').toLowerCase())
    if (!dependencyKey) return response.status(403).json({ error: 'HIERARCHY_DEPENDENCY_MAPPING_UNAVAILABLE' })
    try {
      assertHierarchyReadConfiguration(config)
      const result = await hierarchyAuditReadService.list({ dependency: dependencyKey, query: request.query })
      return response.json(result)
    } catch (error) {
      if (error.code === 'HIERARCHY_ALFRESCO_CONFIGURATION_REQUIRED') {
        const safe = safeHierarchyReadError(error)
        return response.status(safe.status).json(safe)
      }
      const status = error.status === 400 ? 400 : error.status === 403 ? 403 : 503
      const knownValidation = status === 400 || status === 403
      return response.status(status).json({ error: knownValidation ? error.code : 'HIERARCHY_AUDIT_READ_UNAVAILABLE' })
    }
  })

  app.patch('/api/hierarchy/units/:unitId', requireSession, requireCsrf, requireInstitutionalIdentity, serializeInstitutionalWrite, requireHierarchyPilot('editUnits', hierarchyUnitEditsAvailable), async (request, response) => {
    if (!requireOfficeHierarchy(request, response)) return
    let storageMode
    try {
      storageMode = hierarchyStorageMode(config)
    } catch (error) {
      return response.status(error.status || 503).json({ error: error.code || 'HIERARCHY_READ_STORAGE_INVALID' })
    }
    if (storageMode !== 'alfresco' || config.hierarchyService.storage !== 'alfresco') {
      return response.status(409).json({ error: 'HIERARCHY_ALFRESCO_REQUIRED' })
    }
    if (!hierarchyUnitEditsAvailable) return response.status(403).json({ error: 'HIERARCHY_UNIT_EDITS_DISABLED' })
    const dependency = Object.keys(config.groupMappings.dependencies || {}).find((key) =>
      key.toLowerCase() === String(request.session.dependency || '').toLowerCase())
    if (!dependency) return response.status(403).json({ error: 'HIERARCHY_DEPENDENCY_MAPPING_UNAVAILABLE' })
    const allowedFields = new Set(['name', 'code', 'description', 'operationId', 'expectedRevision'])
    if (!request.body || typeof request.body !== 'object' || Array.isArray(request.body) ||
        Object.keys(request.body).some((key) => !allowedFields.has(key))) {
      return response.status(400).json({ error: 'HIERARCHY_UNIT_CHANGE_FIELDS_INVALID' })
    }
    const actorId = request.session.alfresco?.id || request.session.user?.id || ''
    try {
      if (config.hierarchyPilot.dependency.toUpperCase() === 'REGISTERED' &&
          !validUnitCode(request.body.code, dependency)) return response.status(400).json({ error: 'HIERARCHY_UNIT_CODE_INVALID' })
      const result = await hierarchyUnitEditService.editUnit({
        unitId: request.params.unitId,
        name: request.body.name,
        code: request.body.code,
        description: request.body.description,
        operationId: request.body.operationId,
        expectedRevision: request.body.expectedRevision,
        dependency,
        actorId,
      })
      return response.status(200).json(result)
    } catch (error) {
      return response.status(error.status || 503).json({
        error: error.code || 'HIERARCHY_UNIT_EDIT_FAILED',
        ...(error.operationId ? { operationId: error.operationId } : {}),
        ...(error.operationStatus ? { operationStatus: error.operationStatus } : {}),
        ...(error.unitId ? { unitId: error.unitId } : {}),
        ...(error.causeCode ? { causeCode: error.causeCode } : {}),
      })
    }
  })

  app.post('/api/hierarchy/units', requireSession, requireCsrf, requireInstitutionalIdentity, serializeInstitutionalWrite, requireHierarchyPilot('createUnits', hierarchyUnitWritesAvailable), async (request, response) => {
    if (!requireOfficeHierarchy(request, response)) return
    let storageMode
    try {
      storageMode = hierarchyStorageMode(config)
    } catch (error) {
      return response.status(error.status || 503).json({ error: error.code || 'HIERARCHY_READ_STORAGE_INVALID' })
    }
    if (storageMode !== 'alfresco' || config.hierarchyService.storage !== 'alfresco') {
      return response.status(409).json({ error: 'HIERARCHY_ALFRESCO_REQUIRED' })
    }
    if (!hierarchyUnitWritesAvailable) {
      return response.status(403).json({ error: 'HIERARCHY_UNIT_WRITES_DISABLED' })
    }
    const dependencyKey = Object.keys(config.groupMappings.dependencies || {}).find((key) =>
      key.toLowerCase() === String(request.session.dependency || '').toLowerCase())
    if (!dependencyKey) return response.status(403).json({ error: 'HIERARCHY_DEPENDENCY_MAPPING_UNAVAILABLE' })
    const actorId = request.session.alfresco?.id || request.session.user?.id || ''
    try {
      if (config.hierarchyPilot.dependency.toUpperCase() === 'REGISTERED' && request.body?.code &&
          !validUnitCode(request.body.code, dependencyKey)) return response.status(400).json({ error: 'HIERARCHY_UNIT_CODE_INVALID' })
      const result = await hierarchyUnitCreationService.createUnit({
        operationId: request.body?.operationId,
        name: request.body?.name,
        code: config.hierarchyPilot.dependency.toUpperCase() === 'REGISTERED' && !request.body?.code
          ? 'U' + crypto.createHash('sha256').update(String(request.body?.operationId)).digest('hex').slice(0, 12).toUpperCase()
          : request.body?.code,
        description: request.body?.description,
        dependency: dependencyKey,
        actorId,
      })
      return response.status(result.unit.reused ? 200 : 201).json(result)
    } catch (error) {
      const status = error.status || 503
      const code = error.code || 'HIERARCHY_UNIT_CREATE_FAILED'
      return response.status(status).json({
        error: code,
        ...(error.operationId ? { operationId: error.operationId } : {}),
        ...(error.operationStatus ? { operationStatus: error.operationStatus } : {}),
        ...(error.unitId ? { unitId: error.unitId } : {}),
      })
    }
  })

  async function checkNewHierarchyCandidate(session, userId, dependency, role) {
    const candidate = await hierarchyDirectory.validateAssignmentCandidate(userId, { dependency, role, firstAssignment: true })
    if (!candidate.requiresFirstAssignment) return
    const records = await dispatchRepository.allRecords(session)
    const open = recipient => !['ATENDIDO', 'ANULADO', 'CERRADO'].includes(recipient.status)
    if (records.some(record => (record.senderUserId === userId &&
        (!record.recipients?.length || record.recipients.some(open))) ||
        record.recipients?.some(recipient => recipient.userId === userId && open(recipient)))) {
      throw Object.assign(new Error('HIERARCHY_USER_HAS_ACTIVE_RESPONSIBILITIES'),
        { code: 'HIERARCHY_USER_HAS_ACTIVE_RESPONSIBILITIES', status: 409 })
    }
  }

  app.post('/api/hierarchy/units/:unitId/head', requireSession, requireCsrf, requireInstitutionalIdentity, serializeInstitutionalWrite, requireHierarchyPilot('assignHeads', hierarchyHeadWritesAvailable), async (request, response) => {
    if (!requireOfficeHierarchy(request, response)) return
    let storageMode
    try {
      storageMode = hierarchyStorageMode(config)
    } catch (error) {
      return response.status(error.status || 503).json({ error: error.code || 'HIERARCHY_READ_STORAGE_INVALID' })
    }
    if (storageMode !== 'alfresco' || config.hierarchyService.storage !== 'alfresco') {
      return response.status(409).json({ error: 'HIERARCHY_ALFRESCO_REQUIRED' })
    }
    if (!hierarchyHeadWritesAvailable) {
      return response.status(403).json({ error: 'HIERARCHY_HEAD_WRITES_DISABLED' })
    }
    const dependencyKey = Object.keys(config.groupMappings.dependencies || {}).find((key) =>
      key.toLowerCase() === String(request.session.dependency || '').toLowerCase())
    if (!dependencyKey) return response.status(403).json({ error: 'HIERARCHY_DEPENDENCY_MAPPING_UNAVAILABLE' })
    const actorId = request.session.alfresco?.id || request.session.user?.id || ''
    try {
      await checkNewHierarchyCandidate(request.session, request.body?.userId, dependencyKey, 'jefe-unidad')
      await hierarchyHeadChangeService.assertNoPendingChange({ dependency: dependencyKey, unitId: request.params.unitId })
      const result = await hierarchyHeadAssignmentService.assignHead({
        operationId: request.body?.operationId,
        unitId: request.params.unitId,
        userId: request.body?.userId,
        dependency: dependencyKey,
        actorId,
      })
      return response.status(result.assignment.reused ? 200 : 201).json(result)
    } catch (error) {
      return response.status(error.status || 503).json({
        error: error.code || 'HIERARCHY_HEAD_ASSIGNMENT_FAILED',
        ...(error.operationId ? { operationId: error.operationId } : {}),
        ...(error.operationStatus ? { operationStatus: error.operationStatus } : {}),
        ...(error.unitId ? { unitId: error.unitId } : {}),
        ...(error.userId ? { userId: error.userId } : {}),
        ...(error.assignmentId ? { assignmentId: error.assignmentId } : {}),
      })
    }
  })

  app.post('/api/hierarchy/units/:unitId/specialists', requireSession, requireCsrf, requireInstitutionalIdentity, serializeInstitutionalWrite, requireHierarchyPilot('assignSpecialists', hierarchySpecialistWritesAvailable), async (request, response) => {
    if (!requireOfficeHierarchy(request, response)) return
    let storageMode
    try {
      storageMode = hierarchyStorageMode(config)
    } catch (error) {
      return response.status(error.status || 503).json({ error: error.code || 'HIERARCHY_READ_STORAGE_INVALID' })
    }
    if (storageMode !== 'alfresco' || config.hierarchyService.storage !== 'alfresco') {
      return response.status(409).json({ error: 'HIERARCHY_ALFRESCO_REQUIRED' })
    }
    if (!hierarchySpecialistWritesAvailable) {
      return response.status(403).json({ error: 'HIERARCHY_SPECIALIST_WRITES_DISABLED' })
    }
    const dependencyKey = Object.keys(config.groupMappings.dependencies || {}).find((key) =>
      key.toLowerCase() === String(request.session.dependency || '').toLowerCase())
    if (!dependencyKey) return response.status(403).json({ error: 'HIERARCHY_DEPENDENCY_MAPPING_UNAVAILABLE' })
    const actorId = request.session.alfresco?.id || request.session.user?.id || ''
    try {
      await checkNewHierarchyCandidate(request.session, request.body?.userId, dependencyKey, 'especialista')
      await hierarchySpecialistReassignmentService.assertNoPendingReassignment({ dependency: dependencyKey, userId: request.body?.userId })
      const result = await hierarchySpecialistAssignmentService.assignSpecialist({
        operationId: request.body?.operationId,
        unitId: request.params.unitId,
        userId: request.body?.userId,
        dependency: dependencyKey,
        actorId,
      })
      return response.status(result.assignment.reused ? 200 : 201).json(result)
    } catch (error) {
      return response.status(error.status || 503).json({
        error: error.code || 'HIERARCHY_SPECIALIST_ASSIGNMENT_FAILED',
        ...(error.operationId ? { operationId: error.operationId } : {}),
        ...(error.operationStatus ? { operationStatus: error.operationStatus } : {}),
        ...(error.unitId ? { unitId: error.unitId } : {}),
        ...(error.userId ? { userId: error.userId } : {}),
        ...(error.assignmentId ? { assignmentId: error.assignmentId } : {}),
      })
    }
  })

  app.post('/api/hierarchy/specialists/:userId/reassign', requireSession, requireCsrf, requireInstitutionalIdentity, serializeInstitutionalWrite, requireHierarchyPilot('reassignSpecialists', hierarchySpecialistReassignmentsAvailable), async (request, response) => {
    if (!requireOfficeHierarchy(request, response)) return
    let storageMode
    try {
      storageMode = hierarchyStorageMode(config)
    } catch (error) {
      return response.status(error.status || 503).json({ error: error.code || 'HIERARCHY_READ_STORAGE_INVALID' })
    }
    if (storageMode !== 'alfresco' || config.hierarchyService.storage !== 'alfresco') {
      return response.status(409).json({ error: 'HIERARCHY_ALFRESCO_REQUIRED' })
    }
    if (!hierarchySpecialistReassignmentsAvailable) {
      return response.status(403).json({ error: 'HIERARCHY_SPECIALIST_REASSIGNMENTS_DISABLED' })
    }
    const dependencyKey = Object.keys(config.groupMappings.dependencies || {}).find((key) =>
      key.toLowerCase() === String(request.session.dependency || '').toLowerCase())
    if (!dependencyKey) return response.status(403).json({ error: 'HIERARCHY_DEPENDENCY_MAPPING_UNAVAILABLE' })
    const actorId = request.session.alfresco?.id || request.session.user?.id || ''
    try {
      const result = await hierarchySpecialistReassignmentService.reassign({
        operationId: request.body?.operationId,
        userId: request.params.userId,
        destinationUnitId: request.body?.destinationUnitId,
        expectedRevision: request.body?.expectedRevision,
        dependency: dependencyKey,
        actorId,
      })
      return response.status(result.reused ? 200 : 201).json(result)
    } catch (error) {
      return response.status(error.status || 503).json({
        error: error.code || 'HIERARCHY_SPECIALIST_REASSIGNMENT_FAILED',
        ...(error.operationId ? { operationId: error.operationId } : {}),
        ...(error.operationStatus ? { operationStatus: error.operationStatus } : {}),
        ...(error.userId ? { userId: error.userId } : {}),
        ...(error.sourceUnitId ? { sourceUnitId: error.sourceUnitId } : {}),
        ...(error.destinationUnitId ? { destinationUnitId: error.destinationUnitId } : {}),
        ...(error.sourceAssignmentId ? { sourceAssignmentId: error.sourceAssignmentId } : {}),
        ...(error.destinationAssignmentId ? { destinationAssignmentId: error.destinationAssignmentId } : {}),
      })
    }
  })

  app.post('/api/hierarchy/units/:unitId/change-head', requireSession, requireCsrf, requireInstitutionalIdentity, serializeInstitutionalWrite, requireHierarchyPilot('changeHeads', hierarchyHeadChangesAvailable), async (request, response) => {
    if (!requireOfficeHierarchy(request, response)) return
    let storageMode
    try {
      storageMode = hierarchyStorageMode(config)
    } catch (error) {
      return response.status(error.status || 503).json({ error: error.code || 'HIERARCHY_READ_STORAGE_INVALID' })
    }
    if (storageMode !== 'alfresco' || config.hierarchyService.storage !== 'alfresco') {
      return response.status(409).json({ error: 'HIERARCHY_ALFRESCO_REQUIRED' })
    }
    if (!hierarchyHeadChangesAvailable) {
      return response.status(403).json({ error: 'HIERARCHY_HEAD_CHANGES_DISABLED' })
    }
    const dependencyKey = Object.keys(config.groupMappings.dependencies || {}).find((key) =>
      key.toLowerCase() === String(request.session.dependency || '').toLowerCase())
    if (!dependencyKey) return response.status(403).json({ error: 'HIERARCHY_DEPENDENCY_MAPPING_UNAVAILABLE' })
    const actorId = request.session.alfresco?.id || request.session.user?.id || ''
    try {
      const result = await hierarchyHeadChangeService.changeHead({
        operationId: request.body?.operationId,
        unitId: request.params.unitId,
        newHeadUserId: request.body?.newHeadUserId,
        expectedRevision: request.body?.expectedRevision,
        dependency: dependencyKey,
        actorId,
      })
      return response.status(result.reused ? 200 : 201).json(result)
    } catch (error) {
      return response.status(error.status || 503).json({
        error: error.code || 'HIERARCHY_HEAD_CHANGE_FAILED',
        ...(error.operationId ? { operationId: error.operationId } : {}),
        ...(error.operationStatus ? { operationStatus: error.operationStatus } : {}),
        ...(error.unitId ? { unitId: error.unitId } : {}),
        ...(error.currentHeadUserId ? { currentHeadUserId: error.currentHeadUserId } : {}),
        ...(error.newHeadUserId ? { newHeadUserId: error.newHeadUserId } : {}),
        ...(error.assignmentId ? { assignmentId: error.assignmentId } : {}),
      })
    }
  })

  app.put('/api/hierarchy', requireSession, requireCsrf, requireInstitutionalIdentity, async (request, response) => {
    if (!requireOfficeHierarchy(request, response)) return
    return response.status(409).json({ error: 'HIERARCHY_ALFRESCO_OPERATION_ENDPOINT_REQUIRED' })
  })

  app.get('/api/documents/workload', requireSession, requireInstitutionalIdentity, async (request, response) => {
    response.set('Cache-Control', 'no-store')
    const { functionalRole, dependency } = request.institutionalIdentity
    if (functionalRole !== 'direccion' || !dependency || !request.session.capabilities?.includes('documents:read')) {
      return response.status(403).json({ error: 'WORKLOAD_DIRECTION_REQUIRED' })
    }
    if (Object.keys(request.query).length) return response.status(400).json({ error: 'WORKLOAD_QUERY_NOT_ALLOWED' })
    const scope = dependency.toLowerCase()
    const readHierarchy = async () => {
      assertHierarchyReadConfiguration(config)
      return hierarchyReadService.readDependency(scope, { allowUnverifiedBindings: true })
    }
    const [hierarchy, snapshot] = await Promise.allSettled([
      readHierarchy(),
      dispatchRepository.loadInbox(request.session, { tolerateOwnFolderFailure: true, includeReceivedAssignmentState: true }),
    ])
    if (hierarchy.status === 'rejected') {
      const failure = safeHierarchyReadError(hierarchy.reason)
      return response.status(failure.status).json({ error: 'WORKLOAD_HIERARCHY_UNAVAILABLE', reason: failure.error })
    }
    if (snapshot.status === 'rejected') {
      const failure = snapshot.reason
      const denied = failure?.status === 403 || [401, 403].includes(failure?.upstreamStatus)
      return response.status(503).json({ error: denied ? 'WORKLOAD_DOCUMENTS_ACCESS_DENIED' : 'WORKLOAD_DOCUMENTS_UNAVAILABLE' })
    }
    try {
      const workload = buildDirectorWorkload(scope, hierarchy.value, snapshot.value)
      const register = independentClosureRepository(config)
      if (register) await annotateWorkloadClosures(workload, ids => register.listStates(ids, scope))
      return response.json(workload)
    } catch {
      return response.status(503).json({ error: 'WORKLOAD_RESULT_INVALID' })
    }
  })

  app.get('/api/documents/dispatches', requireSession, requireInstitutionalIdentity, async (request, response) => {
    response.set('Cache-Control', 'no-store')
    const userId = request.session.alfresco?.id || request.session.user?.id
    if (!userId || request.session.authorizationStatus !== 'active') return response.status(403).json({ error: 'ROLE_NOT_CONFIGURED' })
    if (!request.session.capabilities?.includes('documents:read')) return response.status(403).json({ error: 'DOCUMENT_READ_REQUIRED' })
    try {
      if ('requestKey' in request.query) {
        const { documentId, requestKey, originAssignmentId } = request.query
        const actor = request.session
        if (!canDispatch(actor) || typeof documentId !== 'string' || !/^[a-zA-Z0-9-]+$/.test(documentId) ||
            typeof requestKey !== 'string' || !requestKey || requestKey.length > 200) return response.sendStatus(400)
        return await dispatchRepository.withDocument(documentId, async () => {
          if (!await sourceDocumentBelongsToDependency(actor, documentId, {}, originAssignmentId)) return response.sendStatus(403)
          if (actor.functionalRole === 'jefe-unidad' && (typeof originAssignmentId !== 'string' ||
              !await findAttentionAssignment(userId, documentId, actor.dependency, originAssignmentId))) return response.sendStatus(403)
          const record = await findDispatch(userId, requestKey, documentId)
          const unverified = () => response.json({ outcome: 'INDETERMINATE' })
          if (!record) return unverified()
          if (record.senderRole !== actor.functionalRole || record.senderDependency !== actor.dependency.toLowerCase() ||
              record.originAssignmentId !== (originAssignmentId || null)) return response.sendStatus(403)
          if (actor.functionalRole === 'jefe-unidad') {
            const { recipients } = await loadDispatchDirectory(config)
            const managed = await resolveManagedRecipients(actor, recipients, config.organizationalHierarchyProvider)
            if (!record.recipients.every(person => managed.some(member => member.id === person.userId))) return response.sendStatus(403)
          }
          return response.json({ outcome: 'CONFIRMED', persistence: 'alfresco', dispatch: record })
        })
      }
      const snapshot = await dispatchRepository.loadInbox(request.session)
      const { dispatches } = snapshot
      const sentDispatches = ['direccion', 'jefe-unidad'].includes(request.session.functionalRole)
        ? snapshot.sentDispatches : []
      if (request.query.include !== 'documents') return response.json({ dispatches, sentDispatches, discoveryErrors: snapshot?.discoveryErrors || [], persistence: dispatchRepository.kind })
      if (!['jefe-unidad', 'especialista'].includes(request.session.functionalRole)) return response.status(400).json({ error: 'ASSIGNMENT_INBOX_ROLE_REQUIRED' })
      const ids = [...new Set([...dispatches, ...sentDispatches].map((record) => record.documentId).concat(request.session.functionalRole === 'jefe-unidad' ? [...(snapshot?.actorNodes?.keys() || [])] : []))]
      if (ids.length > 10_000) return response.status(503).json({ error: 'DOCUMENT_QUERY_LIMIT_EXCEEDED' })
      const documents = []
      const documentErrors = [...(snapshot?.discoveryErrors || [])]
      const assignmentDocumentIds = new Set([...dispatches, ...sentDispatches].map((record) => record.documentId))
      const context = { session: request.session, settings: config, listDispatches: () => dispatches,
        actorNodes: snapshot?.actorNodes, institutionalMemberships: snapshot?.institutionalMemberships }
      for (const documentId of ids) {
        try {
          if (await authorizeNodeRead(context, documentId)) documents.push(context.nodes.get(documentId))
          else if (assignmentDocumentIds.has(documentId)) documentErrors.push({ documentId, error: 'DOCUMENT_READ_NOT_ALLOWED' })
        } catch {
          documentErrors.push({ documentId, error: 'DOCUMENT_READ_UNAVAILABLE' })
        }
      }
      return response.json({ dispatches, sentDispatches, documents, documentErrors, persistence: dispatchRepository.kind })
    } catch (error) {
      return response.status(error.status || 503).json({ error: error.message || 'DISPATCH_STORE_UNAVAILABLE' })
    }
  })

  app.get('/api/documents/assignments/attend', requireSession, requireInstitutionalIdentity, async (request, response) => {
    response.set('Cache-Control', 'no-store')
    try {
      if (dispatchRepository.kind !== 'alfresco') return response.status(503).json({ error: 'ALFRESCO_ATTENTION_REQUIRED' })
      if (Object.keys(request.query).some(key => !['documentId', 'assignmentId', 'requestKey', 'responseDocumentId'].includes(key))) {
        return response.status(400).json({ error: 'INVALID_ATTENTION_REQUEST' })
      }
      const input = validateAttentionInput(request.query)
      const result = await dispatchRepository.reconcileAttention(input, request.session)
      return response.json({ ...result, persistence: 'alfresco' })
    } catch (error) {
      return response.status(error.status || 502).json({ error: error.message || 'ATTENTION_FAILED' })
    }
  })

  app.post(['/api/documents/assignments/attend', '/api/documents/assignments/response'], requireSession, requireCsrf, requireInstitutionalIdentity, async (request, response) => {
    try {
      if (dispatchRepository.kind !== 'alfresco') return response.status(503).json({ error: 'ALFRESCO_ATTENTION_REQUIRED' })
      if (!canAttendSession(request.session)) return response.status(403).json({ error: 'ATTENTION_REQUIRED' })
      const linking = request.path.endsWith('/response')
      if (!pilotLeaseIsHeld(config) || !(linking ? responseLinkEnabled() : config.dispatchPilot.attentionWritesEnabled)) {
        return response.status(503).json({ error: linking ? 'RESPONSE_LINK_WRITES_DISABLED' : 'ATTENTION_ALFRESCO_WRITES_DISABLED' })
      }
      if (!linking && !trial && request.session.functionalRole !== 'direccion') {
        return response.status(403).json({ error: 'ATTENTION_REVIEW_REQUIRED' })
      }
      const input = validateAttentionInput(request.body, linking)
      assertTrialInput(trial, 'attend', input, request.session)
      const result = linking ? await dispatchRepository.linkResponse(input, request.session)
        : await dispatchRepository.attendAssignment(input, request.session)
      return response.json({ ...result, persistence: 'alfresco' })
    } catch (error) {
      return response.status(error.status || 502).json({ error: error.message || 'ATTENTION_FAILED',
        ...(error.responseDocumentId ? { responseDocumentId: error.responseDocumentId } : {}) })
    }
  })

  const proposalReader = createResponseProposalReader(config, undefined, dispatchRepository.readInstitutionalReceipt)
  async function proposalAccess(request, id, processId) {
    const { session } = request
    if (session.functionalRole === 'direccion') return 'document' // Each proposal operation then checks the actor's Alfresco ACL.
    if (await authorizeNodeRead(createReadContext(session), id)) return 'document'
    if (session.functionalRole === 'jefe-unidad' && await proposalReader.hasReviewAccess(id, session, { processId })) return 'review'
    return null
  }
  app.get('/api/documents/proposal-reviews', requireSession, requireInstitutionalIdentity, async (request, response) => {
    response.set('Cache-Control', 'no-store')
    const { session } = request
    if (!['jefe-unidad', 'direccion'].includes(session.functionalRole) || !session.capabilities?.includes('documents:read')) {
      return response.status(403).json({ error: 'PROPOSAL_REVIEW_ROLE_REQUIRED' })
    }
    if (Object.keys(request.query).length) return response.status(400).json({ error: 'PROPOSAL_REVIEW_QUERY_INVALID' })
    try {
      const snapshot = await dispatchRepository.loadInbox(session, { tolerateOwnFolderFailure: true })
      const folders = Object.values(config.officeInboxNodeIds?.[session.dependency?.toUpperCase()] || {})
      const reviews = []
      let partial = !folders.length || snapshot.discoveryErrors.length > 0 || snapshot.discoveryCoverage.knownNodeOmissions > 0
      for (const [id, node] of snapshot.actorNodes) {
        if (!folders.some(folder => snapshot.institutionalMemberships.get(id)?.has(folder))) continue
        try {
          if (await proposalReader.hasReviewAccess(id, session, { readableNode: node })) reviews.push({ documentId: id, name: node.name })
        } catch { partial = true }
      }
      return response.json({ reviews, partial, persistence: 'alfresco' })
    } catch {
      return response.status(503).json({ error: 'PROPOSAL_REVIEW_INBOX_UNAVAILABLE' })
    }
  })
  installResponseProposalWrites(app, config, { repository: dispatchRepository, requireSession, requireCsrf, requireInstitutionalIdentity, requestBody, institutionalWriteTurn,
    authorizeDocument: async (request, id, input, decide) => {
      const access = await proposalAccess(request, id, input.processId)
      return access === 'document' || decide && typeof input.processId === 'string' && access === 'review'
    } })
  installApprovedResponseEmissionRoutes(app, {
    repository: dispatchRepository, requireSession, requireCsrf, requireInstitutionalIdentity, institutionalWriteTurn,
    enabled: async session => approvedResponseEmissionAvailable(session, await sessionDocumentIssuer(session)),
    authorizeDocument: (request, id) => request.session.functionalRole === 'direccion' &&
      sourceDocumentBelongsToDependency(request.session, id),
    createOperations: emissionOptions => createApprovedResponseEmission({
      alfrescoAdapter: createAlfrescoProposalAdapter(config, { withDocument: dispatchRepository.withDocument,
        readInstitutionalReceipt: dispatchRepository.readInstitutionalReceipt }),
      officialEmitter: officialEmissionService, institutionalProvider: config.organizationalHierarchyProvider,
      resolveEmissionOptions: async () => emissionOptions,
    }),
  })
  app.get(['/api/documents/response-proposals', '/api/documents/proposal-version-content'], requireSession, requireInstitutionalIdentity, async (request, response) => {
    response.set('Cache-Control', 'no-store')
    try {
      if (dispatchRepository.kind !== 'alfresco') return response.status(503).json({ error: 'ALFRESCO_ATTENTION_REQUIRED' })
      const { documentId, processId, versionId } = request.query
      if (typeof documentId !== 'string' || !/^[A-Za-z0-9-]{1,250}$/.test(documentId) || request.session.authorizationStatus !== 'active' || !request.session.capabilities?.includes('documents:read')) return response.status(403).json({ error: 'DOCUMENT_READ_NOT_ALLOWED' })
      const access = await proposalAccess(request, documentId, request.path.endsWith('/response-proposals') ? undefined : processId)
      if (!access) return response.status(403).json({ error: 'DOCUMENT_READ_NOT_ALLOWED' })
      const reader = proposalReader
      if (request.path.endsWith('/response-proposals')) {
        const result = await reader.list(documentId, request.session, { writesEnabled: canWriteResponseProposals(config, request.session), routedOnly: access === 'review' })
        result.officialEmissionEnabled = approvedResponseEmissionAvailable(request.session, await sessionDocumentIssuer(request.session))
        return response.json(result)
      }
      if (typeof processId !== 'string' || processId.length > 250 || typeof versionId !== 'string' || !/^[0-9]+\.[0-9]+$/.test(versionId)) return response.status(400).json({ error: 'INVALID_PROPOSAL_QUERY' })
      const bytes = await reader.content(documentId, processId, versionId, request.session)
      return response.type('application/pdf').set('Content-Disposition', 'attachment; filename="propuesta.pdf"').send(bytes)
    } catch (error) {
      return response.status(error.status || 502).json({ error: error.status === 403 ? 'DOCUMENT_READ_NOT_ALLOWED' : 'PROPOSAL_READ_FAILED' })
    }
  })

  app.get('/api/documents/response-candidates', requireSession, requireInstitutionalIdentity, async (request, response) => {
    response.set('Cache-Control', 'no-store')
    try {
      if (dispatchRepository.kind !== 'alfresco') return response.status(503).json({ error: 'ALFRESCO_ATTENTION_REQUIRED' })
      return response.json({ documents: await dispatchRepository.listResponseCandidates(request.session) })
    } catch (error) { return response.status(error.status || 502).json({ error: error.message || 'RESPONSE_READ_FAILED' }) }
  })

  app.get(['/api/documents/assignment-responses', '/api/documents/response-content'], requireSession, requireInstitutionalIdentity, async (request, response) => {
    response.set('Cache-Control', 'no-store')
    try {
      if (dispatchRepository.kind !== 'alfresco') return response.status(503).json({ error: 'ALFRESCO_ATTENTION_REQUIRED' })
      const documentId = request.query.documentId
      if (typeof documentId !== 'string' || !/^[A-Za-z0-9-]+$/.test(documentId) || request.session.authorizationStatus !== 'active' || !request.session.capabilities?.includes('documents:read')) return response.status(403).json({ error: 'DOCUMENT_READ_NOT_ALLOWED' })
      const context = createReadContext(request.session)
      if (['jefe-unidad', 'especialista'].includes(request.session.functionalRole) && !await authorizeNodeRead(context, documentId)) return response.status(403).json({ error: 'DOCUMENT_READ_NOT_ALLOWED' })
      if (request.query.direction !== undefined) {
        if (request.query.direction !== 'originals' || !request.path.endsWith('/assignment-responses') || Object.keys(request.query).sort().join(',') !== 'direction,documentId') return response.status(400).json({ error: 'INVALID_RESPONSE_QUERY' })
        return response.json(await dispatchRepository.relatedOriginals(documentId, request.session, id =>
          ['jefe-unidad', 'especialista'].includes(request.session.functionalRole) ? authorizeNodeRead(context, id) : true))
      }
      const bundle = await dispatchRepository.relatedResponses(documentId, request.session)
      if (request.path.endsWith('/assignment-responses')) return response.json(bundle)
      const linked = bundle.responses.find((entry) => entry.documentId === request.query.responseDocumentId && entry.available)
      if (!linked) return response.status(403).json({ error: 'RESPONSE_READ_NOT_ALLOWED' })
      const content = await fetch(buildAlfrescoUrl(config.alfrescoTarget, `/api/-default-/public/alfresco/versions/1/nodes/${encodeURIComponent(linked.documentId)}/content`), {
        method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { Authorization: request.session.authorization },
      })
      if (!content.ok) return response.status(content.status).json({ error: 'RESPONSE_READ_NOT_ALLOWED' })
      if (!content.headers.get('content-type')?.startsWith('application/pdf')) return response.status(415).json({ error: 'PDF_REQUIRED' })
      return response.type('application/pdf').set('Content-Disposition', 'attachment').send(Buffer.from(await content.arrayBuffer()))
    } catch (error) { return response.status(error.status || 502).json({ error: error.message || 'RESPONSE_READ_FAILED' }) }
  })

  app.post('/api/documents/numbers', requireSession, requireCsrf, requireDeliveryLock, (request, response) => {
    try {
      if (request.session.authorizationStatus !== 'active' || !request.session.capabilities?.includes('documents:write')) {
        return response.status(403).json({ error: 'DOCUMENT_WRITE_NOT_ALLOWED' })
      }
      const number = reserveDocumentNumber()
      return response.status(201).json({ number })
    } catch (error) {
      return response.status(error.status || 503).json({ error: error.message || 'NUMBERING_STORE_UNAVAILABLE' })
    } finally {
      request.deliveryRelease()
    }
  })

  function dispatchError(response, status, error, dispatch) {
    return response.status(status).json({
      error,
      ...(dispatch?.id ? { dispatchId: dispatch.id } : {}),
      ...(dispatch?.documentId ? { documentId: dispatch.documentId } : {}),
    })
  }

  async function verifyConfiguredFolderMembership(session, documentId, allowedFolders, diagnostic) {
    // A 403 on /parents can deny enumeration without denying the PDF itself.
    // Prove membership from the other end, using only server-configured folders
    // and the same user's ACL-filtered children responses. Never use service auth.
    diagnostic.folderChecks = []
    let inspected = 0
    for (const folderId of allowedFolders) {
      let skipCount = 0
      let more
      do {
        const query = new URLSearchParams({ include: 'association', maxItems: '100', skipCount: String(skipCount) })
        const url = buildAlfrescoUrl(config.alfrescoTarget, `/api/-default-/public/alfresco/versions/1/nodes/${encodeURIComponent(folderId)}/children`, `?${query}`)
        const response = await fetch(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { Accept: 'application/json', Authorization: session.authorization } })
        diagnostic.folderChecks.push({ folderId, skipCount, status: response.status })
        if ([403, 404].includes(response.status)) break
        if (!response.ok) { diagnostic.reason = 'ALFRESCO_SCOPE_FOLDER_READ_REJECTED'; return false }
        const payload = await response.json().catch(() => null)
        const list = payload?.list
        if (!Array.isArray(list?.entries) || typeof list.pagination?.hasMoreItems !== 'boolean') {
          diagnostic.reason = 'ALFRESCO_SCOPE_FOLDER_INVALID_RESPONSE'
          return false
        }
        if (list.entries.some(({ entry }) => entry?.id === documentId && entry.association?.assocType === 'cm:contains')) {
          diagnostic.reason = 'CONFIGURED_FOLDER_MEMBERSHIP_VERIFIED'
          diagnostic.matchedFolderId = folderId
          return true
        }
        more = list.pagination.hasMoreItems
        skipCount += list.entries.length
        inspected += list.entries.length
        if ((!list.entries.length && more) || inspected > 10_000) {
          diagnostic.reason = 'ALFRESCO_SCOPE_FOLDER_INVALID_PAGING'
          return false
        }
      } while (more)
    }
    diagnostic.reason = 'DOCUMENT_SCOPE_NOT_VERIFIED'
    return false
  }

  async function sourceDocumentBelongsToDependency(session, documentId, diagnostic = {}, assignmentId) {
    if (await actorDocumentBelongsToDependency(session, documentId, diagnostic)) return true
    if (![403, 404].includes(diagnostic.nodeStatus) && !['DOCUMENT_SCOPE_NOT_VERIFIED', 'DOCUMENT_OUTSIDE_DEPENDENCY'].includes(diagnostic.reason)) return false
    const receipt = await dispatchRepository.readInstitutionalReceipt?.(documentId, session, { assignmentId })
    if (!receipt) return false
    diagnostic.reason = 'INSTITUTIONAL_RECEIPT_VERIFIED'
    diagnostic.matchedFolderId = receipt.folderId
    return true
  }

  async function actorDocumentBelongsToDependency(session, documentId, diagnostic) {
    const allowedFolders = new Set(Object.values(config.officeInboxNodeIds?.[String(session.dependency || '').toUpperCase()] || {}).filter(Boolean))
    Object.assign(diagnostic, {
      userId: session.alfresco?.id || session.user?.id,
      functionalRole: session.functionalRole,
      dependency: session.dependency,
      documentId,
      configuredFolderIds: [...allowedFolders],
    })
    const reject = (reason) => { diagnostic.reason = reason; return false }
    const url = buildAlfrescoUrl(config.alfrescoTarget, `/api/-default-/public/alfresco/versions/1/nodes/${encodeURIComponent(documentId)}`, '?include=path')
    const result = await fetch(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { Accept: 'application/json', Authorization: session.authorization } })
    diagnostic.nodeStatus = result.status
    const payload = await result.json().catch(() => null)
    const entry = payload?.entry
    if (!result.ok) return reject('ALFRESCO_NODE_READ_REJECTED')
    diagnostic.nodeId = entry?.id
    diagnostic.primaryParentId = entry?.parentId
    diagnostic.isFile = entry?.isFile
    diagnostic.mimeType = entry?.content?.mimeType
    if (entry?.id !== documentId) return reject('ALFRESCO_NODE_ID_MISMATCH')
    if (!entry.isFile || entry.content?.mimeType !== 'application/pdf') return reject('ALFRESCO_NODE_NOT_PDF')
    if (allowedFolders.has(entry.parentId)) {
      diagnostic.reason = 'PRIMARY_PARENT_IN_SCOPE'
      diagnostic.matchedFolderId = entry.parentId
      return true
    }
    let skipCount = 0
    let more
    do {
      const parentsUrl = buildAlfrescoUrl(config.alfrescoTarget, `/api/-default-/public/alfresco/versions/1/nodes/${encodeURIComponent(documentId)}/parents`, `?include=association&maxItems=100&skipCount=${skipCount}`)
      const parentsResponse = await fetch(parentsUrl, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { Accept: 'application/json', Authorization: session.authorization } })
      diagnostic.parentsStatus = parentsResponse.status
      const parents = await parentsResponse.json().catch(() => null)
      if (parentsResponse.status === 403) return verifyConfiguredFolderMembership(session, documentId, allowedFolders, diagnostic)
      if (!parentsResponse.ok) return reject('ALFRESCO_PARENTS_READ_REJECTED')
      if (!Array.isArray(parents?.list?.entries)) return reject('ALFRESCO_PARENTS_INVALID_RESPONSE')
      const match = parents.list.entries.find(({ entry: parent }) => allowedFolders.has(parent?.id))
      if (match) {
        diagnostic.reason = 'SECONDARY_PARENT_IN_SCOPE'
        diagnostic.matchedFolderId = match.entry.id
        return true
      }
      more = parents.list.pagination?.hasMoreItems
      skipCount += parents.list.entries.length
      if (typeof more !== 'boolean' || (!parents.list.entries.length && more) || skipCount > 10_000) return reject('ALFRESCO_PARENTS_INVALID_PAGING')
    } while (more)
    return reject('DOCUMENT_OUTSIDE_DEPENDENCY')
  }

  app.post('/api/documents/dispatch', requireSession, requireCsrf, requireInstitutionalIdentity, requireDeliveryLock, serializeInstitutionalWrite, async (request, response) => {
    const rejected = (status, error) => response.status(status).json({ error, outcome: 'REJECTED_BEFORE_WRITE', requestKey: request.body?.requestKey })
    let dispatch
    try {
      const userId = request.session.alfresco?.id || request.session.user?.id
      if (!canDispatch(request.session)) return rejected(403, 'HIERARCHICAL_DISPATCH_REQUIRED')
      if (!request.session.capabilities?.includes('documents:read')) return rejected(403, 'DOCUMENT_READ_REQUIRED')
      if (!dispatchWritesAvailable(config)) return rejected(503, 'DISPATCH_ALFRESCO_WRITES_DISABLED')
      const requireUnit = requiresDispatchUnit(request.session, dispatchRepository.kind, config.hierarchyService.storage)
      let input
      try {
        if (requireUnit) {
          input = parseDispatchRequest(request.body, request.session, { requireUnit })
        } else {
          const directory = await loadDispatchDirectory(config)
          const recipients = await resolveManagedRecipients(request.session, directory.recipients, config.organizationalHierarchyProvider)
          input = validateDispatchRequest(request.body, request.session, recipients)
        }
      } catch (error) {
        if (error.status === 400 || error.status === 403) {
          return response.status(error.status).json({ error: error.message, outcome: 'REJECTED_BEFORE_WRITE', requestKey: request.body?.requestKey })
        }
        throw error
      }
      return await dispatchRepository.withDocument(input.documentId, async () => {
        assertTrialInput(trial, 'dispatch', input, request.session)
        const identity = dispatchIdentity(request.session, input.requestKey)
        if (identity.startsWith(':')) return rejected(403, 'SESSION_IDENTITY_REQUIRED')
        const diagnostic = {}
        if (!await sourceDocumentBelongsToDependency(request.session, input.documentId, diagnostic, input.originAssignmentId)) {
            return response.status(403).json({
            error: 'DISPATCH_DOCUMENT_NOT_ALLOWED',
            outcome: 'REJECTED_BEFORE_WRITE', requestKey: input.requestKey,
            ...(config.alfrescoDiagnostics ? { diagnostic } : {}),
          })
        }
        const existing = await findDispatch(userId, input.requestKey, input.documentId)
        if (request.session.functionalRole === 'jefe-unidad') {
          const origin = await findAttentionAssignment(userId, input.documentId, input.senderDependency, existing ? existing.originAssignmentId : input.originAssignmentId)
          if (!origin) return rejected(403, 'DISPATCH_ATTENTION_ASSIGNMENT_REQUIRED')
        }
        if (existing && !dispatchRequestMatches(existing, input)) return dispatchError(response, 409, 'DISPATCH_REQUEST_CONFLICT', existing)
        const confirmHeadRecipients = request.session.functionalRole === 'jefe-unidad' ? async (selected) => {
          const currentRecipients = await resolveManagedRecipients(request.session, (await loadDispatchDirectory(config)).recipients, config.organizationalHierarchyProvider)
          if (selected.some(recipient => !currentRecipients.some(current => current.id === recipient.id && current.unit?.id === recipient.unit?.id))) {
            throw Object.assign(new Error('HIERARCHY_RECIPIENTS_CHANGED'), { status: 409, rejectedBeforeDispatchWrite: true })
          }
        } : undefined
        if (existing && confirmHeadRecipients) await confirmHeadRecipients(input.recipients)
        dispatch = await createDispatch({ ...input, senderUserId: userId }, request.session, requireUnit ? {
          resolveDestination: async () => {
            try { return await resolveUnitDispatchRecipients(input, request.session, config) }
            catch (error) {
              // Both hierarchy checks run before the repository's sole PUT.
              if ([400, 403, 409].includes(error.status)) error.rejectedBeforeDispatchWrite = true
              throw error
            }
          },
        } : { confirmHeadRecipients })
        return response.status(existing ? 200 : 201).json({ dispatch, persistence: 'alfresco' })
      })
    } catch (error) {
      if (error.rejectedBeforeDispatchWrite) {
        return rejected(error.status, error.message)
      }
      if (error.code === 'DISTRIBUTION_SERVICE_NOT_CONFIGURED' || error.code === 'DISTRIBUTION_SERVICE_AUTH_FAILED') {
        return dispatchError(response, 503, error.code, dispatch)
      }
      return dispatchError(response, error.status || 502, error.message || 'DISPATCH_FAILED')
    } finally {
      request.deliveryRelease()
    }
  })
app.get('/api/documents/official-drafts', requireSession, requireInstitutionalIdentity, async (request, response) => {
  response.set('Cache-Control', 'no-store')
  try {
    if (!draftCapability(request.session) || Object.keys(request.query).length) return response.status(403).json({ error: 'OFFICIAL_DRAFT_SCOPE_DENIED' })
    const issuer = await sessionDocumentIssuer(request.session)
    return response.json({ ...await officialDrafts.list({ ...request.session, documentIssuerCode: issuer?.code || '' }), persistence: 'alfresco' })
  } catch (error) {
    return response.status(error.status || 502).json({ error: error.message || 'OFFICIAL_DRAFT_LIST_FAILED' })
  }
})
app.post(['/api/documents/official-drafts', '/api/documents/official-drafts/formalize', '/api/documents/official-drafts/version'], requireSession, requireCsrf, requireInstitutionalIdentity, async (request, response) => {
  response.set('Cache-Control', 'no-store')
  try {
    if (!draftCapability(request.session)) return response.status(403).json({ error: 'OFFICIAL_DRAFT_SCOPE_DENIED' })
    const formalizing = request.path.endsWith('/formalize')
    if (!isolatedDraftWriteAvailable(formalizing ? 'formalize' : 'draft', request.session)) {
      return response.status(503).json({ error: formalizing ? 'OFFICIAL_EMISSION_WRITES_DISABLED' : 'OFFICIAL_DRAFT_WRITES_DISABLED' })
    }
    if (formalizing) {
      const input = request.body
      if (!input || Object.keys(input).sort().join(',') !== 'documentId,documentPeriod,expectedVersionId,priority,receiptCategory,recipientDependency' ||
          typeof input.documentId !== 'string' || !/^[A-Za-z0-9-]{1,120}$/.test(input.documentId) ||
          typeof input.expectedVersionId !== 'string' || !/^\d{1,12}\.\d{1,12}$/.test(input.expectedVersionId)) {
        return response.status(400).json({ error: 'OFFICIAL_INVALID_REQUEST' })
      }
      const result = await officialEmissionService.formalizeDraft(request.session, { ...input,
        requestKey: 'formalize-' + input.documentId + '-' + input.expectedVersionId.replace('.', '-') })
      return response.json(result)
    }
    if (request.path.endsWith('/version')) {
      const contentType = request.get('content-type') || ''
      const multipart = /^multipart\/form-data;/i.test(contentType)
      if (!multipart && !/^application\/pdf(?:$|;)/i.test(contentType)) return response.status(415).json({ error: 'PDF_UPLOAD_REQUIRED' })
      const draft = await officialDrafts.revise(request.session, { id: request.get('x-draft-id'),
        expectedVersion: request.get('x-draft-version'), requestKey: request.get('x-draft-request-key'),
        contentType, bytes: await requestBody(request, multipart ? 21 * 1024 * 1024 : 20 * 1024 * 1024) })
      return response.json({ draft, persistence: 'alfresco' })
    }
    const draft = await officialDrafts.create(request.session, request.get('x-draft-request-key'), await requestBody(request), request.get('content-type'))
    return response.status(201).json({ draft, persistence: 'alfresco' })
  } catch (error) {
    const code = /^[A-Z_]+$/.test(error.message) ? error.message : 'OFFICIAL_DRAFT_OPERATION_FAILED'
    return response.status(error.status || 502).json({ error: code, uncertain: Boolean(error.uncertain || error.status === 502) })
  }
})
app.post('/api/documents/official-emissions', requireSession, requireCsrf, async (request, response) => {
  try {
    if (!['direccion', 'jefe-unidad', 'especialista'].includes(request.session.functionalRole)) return response.status(403).json({ error: 'OFFICIAL_DIRECTION_REQUIRED' })
    if (!config.officialEmission.writesEnabled) return response.status(503).json({ error: 'OFFICIAL_EMISSION_WRITES_DISABLED' })
    if (request.is('application/json')) {
      if (!request.body || Object.keys(request.body).some(key => key !== 'nodeId' && key !== 'requestKey')) {
        return response.status(400).json({ error: 'OFFICIAL_INVALID_REQUEST' })
      }
      const { nodeId, requestKey } = request.body
      const result = await officialEmissionService.retryDirectDistribution(request.session, { nodeId, requestKey })
      return response.json(result)
    }
    const body = await requestBody(request)
    let form
    try { form = await new Response(body, { headers: { 'Content-Type': request.get('content-type') || '' } }).formData() }
    catch { return response.status(400).json({ error: 'OFFICIAL_INVALID_REQUEST' }) }
    const allowed = ['filedata', 'requestKey', 'title', 'description', 'documentType', 'documentPeriod', 'priority', 'recipientDependency', 'receiptCategory', 'reconcileOnly',
      'recipientUserId', 'recipientRole', 'recipientUnitId', 'specificRecipientUserId', 'deliveryMode']
    if ([...form.keys()].some((key) => !allowed.includes(key) || form.getAll(key).length !== 1)) return response.status(400).json({ error: 'OFFICIAL_INVALID_REQUEST' })
    const file = form.get('filedata')
    if (!file || typeof file.arrayBuffer !== 'function') return response.status(400).json({ error: 'PDF_UPLOAD_REQUIRED' })
    const input = Object.fromEntries(allowed.filter((key) => key !== 'filedata' && key !== 'reconcileOnly').map((key) => [key, form.get(key)]))
    if (form.get('reconcileOnly') === 'true') input.reconcileOnly = true
    const result = await officialEmissionService.issue(request.session, { ...input, file: Buffer.from(await file.arrayBuffer()) })
    return response.status(201).json(result)
  } catch (error) {
    return response.status(error.status || 502).json({ error: error.message || 'OFFICIAL_EMISSION_FAILED', alfrescoError: error.alfrescoError,
      uncertain: Boolean(error.uncertain), numberingCleanupPending: error.numberingCleanupPending,
      ...(error.emittedNodeId ? { emittedNodeId: error.emittedNodeId } : {}) })
  }
})
app.post(['/api/documents/send-to-director', '/api/documents/retry-director-delivery'], requireSession, requireCsrf, requireInstitutionalIdentity, requireDeliveryLock, async (request, response) => {
  const retry = request.path.endsWith('/retry-director-delivery')
  if (!retry) {
    request.deliveryRelease()
    return response.status(403).json({ error: 'OFFICIAL_EMISSION_ENDPOINT_REQUIRED' })
  }
  let createdNodeId = ''
  const session = request.session
  if (session.authorizationStatus !== 'active' || session.functionalRole !== 'direccion' || !session.capabilities?.includes('documents:write')) {
    return response.status(403).json({ error: 'DIRECTOR_DOCUMENT_WRITE_REQUIRED' })
  }
  if (!config.directorDeliveryRetryWritesEnabled) {
    request.deliveryRelease()
    return response.status(503).json({ error: 'DIRECTOR_DELIVERY_RETRY_WRITES_DISABLED' })
  }
  try {
    validatePilotEnvironment(config, 'deliveryRetry')
    if (!pilotLeaseIsHeld(config)) throw Object.assign(new Error('DOCUMENT_INSTITUTIONAL_WRITER_NOT_READY'), { status: 503 })
  } catch (error) {
    request.deliveryRelease()
    return response.status(error.status || 503).json({ error: error.message || 'DIRECTOR_DELIVERY_RETRY_NOT_READY' })
  }

  const recipientDependency = String(request.get('x-uac-recipient-dependency') || '').toUpperCase()
  const receiptCategory = request.get('x-uac-receipt-category')
  if (!recipientDependency || !['por-atender', 'por-conocimiento'].includes(receiptCategory)) {
    return response.status(400).json({ error: 'INVALID_DIRECTOR_DELIVERY' })
  }
  if (recipientDependency === String(session.dependency || '').toUpperCase() || !config.groupMappings.dependencies?.[recipientDependency]) {
    return response.status(403).json({ error: 'DIRECTOR_RECIPIENT_NOT_ALLOWED' })
  }

  const folderKey = receiptCategory === 'por-atender' ? 'porAtender' : 'porConocimiento'
  const emittedNodeId = config.officeInboxNodeIds?.[String(session.dependency || '').toUpperCase()]?.emitidos
  const receivedNodeId = config.officeInboxNodeIds?.[recipientDependency]?.[folderKey]
  const recipientGroupId = config.officeGroupIds?.[recipientDependency]
  if (!emittedNodeId || !receivedNodeId) return response.status(503).json({ error: 'OFFICE_INBOX_MAPPING_REQUIRED' })
  if (!recipientGroupId) return response.status(503).json({ error: 'OFFICE_GROUP_MAPPING_REQUIRED' })

  if (typeof request.body?.nodeId !== 'string' || !/^[a-zA-Z0-9-]+$/.test(request.body.nodeId)) return response.status(400).json({ error: 'INVALID_DIRECTOR_DELIVERY' })

  try {
    // Fail before creating a PDF if the configured distribution account cannot authenticate.
    return await dispatchRepository.withDocument(request.body.nodeId, async () => {
    const distributionHeaders = { Accept: 'application/json', Authorization: await getDistributionAuthorization() }
    const upstreamHeaders = {
      Accept: 'application/json',
      Authorization: session.authorization,
    }
    const existing = await fetch(buildAlfrescoUrl(config.alfrescoTarget, `/api/-default-/public/alfresco/versions/1/nodes/${encodeURIComponent(request.body.nodeId)}`, '?include=properties'), { headers: upstreamHeaders })
    const payload = await existing.json().catch(() => null)
    if (payload?.entry?.properties?.['gd:identidadEmision']) return response.status(403).json({ error: 'OFFICIAL_RETRY_ENDPOINT_REQUIRED' })
    const emittedEntry = payload?.entry
    if (!existing.ok || !emittedEntry || emittedEntry.parentId !== emittedNodeId || emittedEntry.createdByUser?.id !== session.alfresco.id || emittedEntry.nodeType !== 'cm:content' || emittedEntry.isFile !== true || emittedEntry.content?.mimeType !== 'application/pdf') return response.status(403).json({ error: 'DIRECTOR_RETRY_NOT_ALLOWED' })
    await assertObligationWriteAllowed(config, emittedEntry.id, parseAssignments(emittedEntry.properties?.['gd:asignaciones'], emittedEntry.id), recipientDependency.toLowerCase())
    createdNodeId = emittedEntry.id
    const nodeUrl = buildAlfrescoUrl(
      config.alfrescoTarget,
      `/api/-default-/public/alfresco/versions/1/nodes/${encodeURIComponent(emittedEntry.id)}`,
      '?include=permissions',
    )
    let permissionResponse
    let currentNode
    try {
      permissionResponse = await fetch(nodeUrl, { headers: upstreamHeaders })
      currentNode = await permissionResponse.json()
    } catch {
      return response.status(502).json({ error: 'DIRECTOR_NODE_PERMISSION_PARTIAL', emittedNodeId: emittedEntry.id })
    }
    const currentPermissions = currentNode?.entry?.permissions
    if (!permissionResponse.ok) {
      const error = permissionResponse.status === 403
        ? 'DIRECTOR_NODE_PERMISSION_READ_FORBIDDEN'
        : 'DIRECTOR_NODE_PERMISSION_PARTIAL'
      return response.status(permissionResponse.status === 403 ? 403 : 502).json({ error, emittedNodeId: emittedEntry.id })
    }
    // Recovery only: never grant permissions from this endpoint.
    if (!hasInstitutionalRead(currentPermissions, recipientGroupId)) {
      return response.status(409).json({ error: 'DIRECTOR_RECIPIENT_NODE_READ_REQUIRED', emittedNodeId: emittedEntry.id })
    }

    // The service may only associate this verified original node into a server-mapped inbox.
    // Reading here also checks that the service can access the original PDF.
    const serviceRead = await fetch(buildAlfrescoUrl(config.alfrescoTarget, `/api/-default-/public/alfresco/versions/1/nodes/${encodeURIComponent(emittedEntry.id)}`), { headers: distributionHeaders })
    if (serviceRead.status === 401) invalidateDistributionAuthorization()
    const serviceNode = await serviceRead.json().catch(() => null)
    if (!serviceRead.ok || serviceNode?.entry?.id !== emittedEntry.id || serviceNode.entry.parentId !== emittedNodeId || serviceNode.entry.isFile !== true || serviceNode.entry.content?.mimeType !== 'application/pdf') {
      return response.status(502).json({ error: 'DISTRIBUTION_SERVICE_DOCUMENT_ACCESS_FAILED', emittedNodeId: emittedEntry.id })
    }
    const associationUrl = buildAlfrescoUrl(
      config.alfrescoTarget,
      `/api/-default-/public/alfresco/versions/1/nodes/${encodeURIComponent(receivedNodeId)}/secondary-children`,
    )
    let associationResponse
    try {
      associationResponse = await fetch(associationUrl, {
        method: 'POST',
        headers: {
          ...distributionHeaders,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ childId: emittedEntry.id, assocType: 'cm:contains' }),
      })
    } catch {
      return response.status(502).json({ error: 'DIRECTOR_MULTIFILING_PARTIAL', emittedNodeId: emittedEntry.id })
    }
    const associationPayload = await associationResponse.arrayBuffer()
    if (associationResponse.status === 401) invalidateDistributionAuthorization()
    let associationResult = null
    try { associationResult = JSON.parse(Buffer.from(associationPayload).toString('utf8')) } catch { /* association is not confirmed */ }
    const associationConfirmed = associationResponse.ok && associationResult?.entry?.childId === emittedEntry.id
    if (!associationConfirmed) {
      const error = associationResponse.status === 403
        ? 'DIRECTOR_MULTIFILING_PERMISSION_REQUIRED'
        : associationResponse.status === 409
          ? 'DIRECTOR_MULTIFILING_ALREADY_EXISTS'
          : 'DIRECTOR_MULTIFILING_PARTIAL'
      if (error === 'DIRECTOR_MULTIFILING_ALREADY_EXISTS') {
        let skipCount = 0
        while (true) {
          const check = await fetch(buildAlfrescoUrl(config.alfrescoTarget, `/api/-default-/public/alfresco/versions/1/nodes/${encodeURIComponent(emittedEntry.id)}/parents`, `?include=association&maxItems=100&skipCount=${skipCount}`), { headers: distributionHeaders })
          const parents = await check.json().catch(() => null)
          if (!check.ok || !Array.isArray(parents?.list?.entries)) break
          if (parents.list.entries.some(({ entry }) => entry?.id === receivedNodeId && entry.association?.assocType === 'cm:contains' && entry.association?.isPrimary === false)) return response.status(201).json({ emittedEntry, receivedEntry: emittedEntry })
          if (!parents.list.pagination?.hasMoreItems || !parents.list.entries.length) break
          skipCount += parents.list.entries.length
        }
      }
      return response.status(error === 'DIRECTOR_MULTIFILING_PERMISSION_REQUIRED' ? 403 : 502).json({ error: error === 'DIRECTOR_MULTIFILING_ALREADY_EXISTS' ? 'DIRECTOR_MULTIFILING_PARTIAL' : error, emittedNodeId: emittedEntry.id })
    }

    // Alfresco returns the same node from both folders; the receiver must be able to read it
    // through an explicit node ACL because secondary parents do not confer permissions.
    return response.status(201).json({ emittedEntry, receivedEntry: emittedEntry })
    })
  } catch (error) {
    if (['DOCUMENT_INTERVENTION_CLOSED', 'DOCUMENT_INTERVENTION_CLOSURE_PENDING'].includes(error.message)) return response.status(409).json({ error: error.message })
    if (['DISTRIBUTION_SERVICE_NOT_CONFIGURED', 'DISTRIBUTION_SERVICE_AUTH_FAILED'].includes(error.code)) return response.status(503).json({ error: error.code })
    return response.status(502).json({ error: createdNodeId ? 'DIRECTOR_NODE_PERMISSION_PARTIAL' : 'ALFRESCO_PROXY_ERROR', ...(createdNodeId ? { emittedNodeId: createdNodeId } : {}) })
  } finally {
    request.deliveryRelease()
  }
})

function isAllowedAlfrescoRequest(request) {
  const path = request.path
  const isNodeRequest = /^\/api\/-default-\/public\/alfresco\/versions\/1\/nodes\/[^/]+(?:\/children|\/content)?$/.test(path)
  const isGroupMembersRequest = /^\/api\/-default-\/public\/alfresco\/versions\/1\/groups\/[^/]+\/members$/.test(path)
  const isSearchRequest = path === '/api/-default-/public/search/versions/1/search'
  if (request.method === 'GET' && isNodeRequest) {
    const folderMatch = path.match(/^\/api\/-default-\/public\/alfresco\/versions\/1\/nodes\/([^/]+)\/children$/)
    if (folderMatch && request.session.functionalRole === 'jefe-unidad') {
      let folderId = ''
      try { folderId = decodeURIComponent(folderMatch[1]) } catch { return false }
      const allowedFolders = Object.values(config.officeInboxNodeIds?.[String(request.session.dependency || '').toUpperCase()] || {}).filter(Boolean)
      return allowedFolders.includes(folderId)
    }
    return true
  }
  if (request.method === 'GET' && isGroupMembersRequest) {
    const group = decodeURIComponent(path.split('/').at(-2))
    return group === config.officeGroupIds?.[request.session.dependency]
  }
  if (request.method === 'POST' && isSearchRequest) return true
  if (request.method === 'POST' && /\/nodes\/[^/]+\/children$/.test(path)) {
    const nodeId = path.match(/\/nodes\/([^/]+)\/children$/)?.[1]
    let decodedNodeId = ''
    try { decodedNodeId = decodeURIComponent(nodeId || '') } catch { return false }
    const recipientUserId = request.get('x-uac-recipient-user')
    return request.session.capabilities?.includes('documents:write') === true &&
      typeof recipientUserId === 'string' &&
      config.userInboxNodeIds?.[recipientUserId] === decodedNodeId
  }
  return false
}

function isPdfMultipart(request, body) {
  const contentType = request.get('content-type') || ''
  const boundary = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i)
  if (!contentType.toLowerCase().startsWith('multipart/form-data;') || !boundary || !Buffer.isBuffer(body) || body.length > 25 * 1024 * 1024) return false
  const marker = Buffer.from(`--${(boundary[1] || boundary[2]).trim()}`)
  const separator = Buffer.from('\r\n\r\n')
  const pdfSignature = Buffer.from('%PDF-')
  let offset = 0
  while ((offset = body.indexOf(marker, offset)) !== -1) {
    const headerStart = offset + marker.length + 2
    const headerEnd = body.indexOf(separator, headerStart)
    if (headerEnd === -1) return false
    const headers = body.toString('latin1', headerStart, headerEnd).toLowerCase()
    const contentStart = headerEnd + separator.length
    const nextMarker = body.indexOf(marker, contentStart)
    if (nextMarker === -1) return false
    let contentEnd = nextMarker
    if (body[contentEnd - 2] === 13 && body[contentEnd - 1] === 10) contentEnd -= 2
    const isFiledata = /content-disposition:\s*form-data;[^\r\n]*name="filedata"/i.test(headers) && /filename="[^"]+\.pdf"/i.test(headers)
    if (isFiledata) return body.subarray(contentStart, contentEnd).subarray(0, pdfSignature.length).equals(pdfSignature)
    offset = nextMarker
  }
  return false
}

async function containsOfficialMetadata(request, body) {
  try {
    const form = await new Response(body, { headers: { 'Content-Type': request.get('content-type') || '' } }).formData()
    return ['gd:numero', 'gd:codigoDocumental', 'gd:cicloDocumental', 'gd:identidadEmision'].some((key) => form.has(key))
  } catch { return true }
}

app.use('/api/alfresco', requireSession, requireCsrf, async (request, response) => {
  try {
    if (request.session.authorizationStatus !== 'active') return response.status(403).json({ error: 'ROLE_NOT_CONFIGURED' })
    if (isForbiddenRetentionMutation(request)) return response.status(403).json({ error: 'DOCUMENT_RETENTION_OPERATION_FORBIDDEN' })
    const readRequest = validateDocumentReadRequest(request, config)
    if (!isAllowedAlfrescoRequest(request)) {
      const isUpload = request.method === 'POST' && /\/nodes\/[^/]+\/children$/.test(request.path)
      if (isUpload && !request.session.capabilities?.includes('documents:write')) {
        return response.status(403).json({ error: 'DOCUMENT_WRITE_NOT_ALLOWED' })
      }
      if (isUpload) return response.status(403).json({ error: 'RECIPIENT_INBOX_NOT_CONFIGURED' })
      return response.status(403).json({ error: 'ALFRESCO_OPERATION_NOT_ALLOWED' })
    }
    const identity = request.method === 'GET' || request.path === '/api/-default-/public/search/versions/1/search'
      ? await revalidateInstitutionalIdentity(config, request.session) : null
    const requestPath = request.path
    const genericCreation = request.method === 'POST' && /\/nodes\/[^/]+\/children$/.test(requestPath)
    if (genericCreation && continuous && !pilotLeaseIsHeld(config)) return response.status(503).json({ error: 'DOCUMENT_INSTITUTIONAL_WRITER_NOT_READY' })
    if (genericCreation && request.url.includes('?') && !/^\?autoRename=false$/.test(request.url.slice(request.url.indexOf('?')))) {
      return response.status(400).json({ error: 'GENERIC_CREATE_QUERY_NOT_ALLOWED' })
    }
    const readContext = createReadContext(request.session)
    if (readRequest?.nodeId && !readRequest.collection && !await authorizeNodeRead(readContext, readRequest.nodeId)) {
      return response.status(403).json({ error: 'DOCUMENT_READ_NOT_ALLOWED' })
    }
    if (readRequest?.collection) {
      const payload = await filterDocumentCollection(readContext, request, readRequest)
      return response.set('x-content-type-options', 'nosniff').json(payload)
    }
    const url = buildAlfrescoUrl(config.alfrescoTarget, requestPath, request.url.split('?')[1] ? `?${request.url.split('?')[1]}` : '')
    let body = await requestBody(request)
    const contentType = request.get('content-type')
    if (request.method === 'POST' && /\/nodes\/[^/]+\/children$/.test(request.path) && !isPdfMultipart(request, body)) {
      return response.status(415).json({ error: 'PDF_UPLOAD_REQUIRED' })
    }
    if (request.method === 'POST' && /\/nodes\/[^/]+\/children$/.test(request.path)) {
      const uploadFolder = decodeURIComponent(request.path.match(/\/nodes\/([^/]+)\/children$/)[1])
      const emittedFolders = Object.values(config.officeInboxNodeIds || {}).map((folders) => folders.emitidos)
      if (await containsOfficialMetadata(request, body) || emittedFolders.includes(uploadFolder)) return response.status(403).json({ error: 'OFFICIAL_EMISSION_ENDPOINT_REQUIRED' })
      if (continuous && !inboxAllowsGenericCreation(uploadFolder)) return response.status(403).json({ error: 'GENERIC_RECIPIENT_FOLDER_DENIED' })
    }
    let genericDocumentType
    if (genericCreation) {
      await revalidateInstitutionalIdentity(config, request.session)
      body = await buildGenericPdfForm(body, contentType, {
        readClassification: () => readInstitutionalDocumentTypeModel(config),
      })
      genericDocumentType = body.get('gd:tipoDocumental')
      if (genericDocumentType === 'RESOLUCION' && request.session.functionalRole !== 'direccion') {
        return response.status(403).json({ error: 'OFFICIAL_DOCUMENT_TYPE_AUTHORITY_REQUIRED' })
      }
      await verifyGenericRecipient(config, request.session, {
        userId: request.get('x-uac-recipient-user'), dependency: request.get('x-uac-recipient-dependency'),
        functionalRole: request.get('x-uac-recipient-role'),
        folderId: decodeURIComponent(request.path.match(/\/nodes\/([^/]+)\/children$/)[1]),
      })
    }
    const headers = { Accept: request.get('accept') || 'application/json', Authorization: request.session.authorization }
    if (contentType && !genericCreation) headers['Content-Type'] = contentType
    let upstream = await fetch(url, { method: request.method, headers, body, redirect: 'error' })
    const receiptContent = request.method === 'GET' && requestPath.match(/^\/api\/-default-\/public\/alfresco\/versions\/1\/nodes\/([A-Za-z0-9-]{1,250})\/content$/)
    if ([403, 404].includes(upstream.status) && request.method === 'GET') {
      const receiptId = receiptContent?.[1] || requestPath.match(/^\/api\/-default-\/public\/alfresco\/versions\/1\/nodes\/([A-Za-z0-9-]{1,250})$/)?.[1]
      const scoped = readContext.receipts?.get(receiptId) || (receiptId && identity?.functionalRole === 'direccion' &&
        await dispatchRepository.readInstitutionalReceipt?.(receiptId, request.session, { includeClosed: true }))
      if (scoped) {
        if (receiptContent) {
          upstream = await readReceiptNode('/' + encodeURIComponent(receiptId) + '/content', scoped.authorization, '?attachment=false', 'application/pdf')
        } else {
          const { permissions, allowableOperations, ...entry } = scoped.node
          upstream = Response.json({ entry })
        }
        response.set('Cache-Control', 'private, no-store')
      } else if (receiptContent) {
        const receipt = await readDirectorReceiptContent(request.session, identity, receiptId)
        if (receipt) {
          upstream = receipt
          response.set('Cache-Control', 'private, no-store')
        }
      }
    }
    let responseBody = Buffer.from(await upstream.arrayBuffer())
    if (genericCreation && genericDocumentType && upstream.ok) {
      let created
      try { created = JSON.parse(responseBody.toString('utf8'))?.entry } catch { /* uncertain creation below */ }
      try {
        if (typeof created?.id !== 'string' || !/^[A-Za-z0-9-]+$/.test(created.id)) throw new Error('INVALID_CREATED_NODE')
        const verified = (await genericActorGet(config, request.session, `/nodes/${encodeURIComponent(created.id)}?include=properties,aspectNames`))?.entry
        if (verified?.id !== created.id || verified.nodeType !== 'cm:content' || verified.isFile !== true || verified.content?.mimeType !== 'application/pdf' ||
            !verified.aspectNames?.includes('gd:clasificacion') || verified.properties?.['gd:tipoDocumental'] !== genericDocumentType) throw new Error('INVALID_CREATED_METADATA')
        responseBody = Buffer.from(JSON.stringify({ entry: verified }))
      } catch {
        return response.status(502).json({ error: 'GENERIC_CREATE_OUTCOME_UNCERTAIN', uncertain: true,
          ...(created?.id && /^[A-Za-z0-9-]+$/.test(created.id) ? { emittedNodeId: created.id } : {}) })
      }
    }
    response.status(upstream.status)
    const upstreamContentType = upstream.headers.get('content-type')
    const isContentResponse = request.path.endsWith('/content')
    if (isContentResponse) {
      response.set('content-type', upstreamContentType === 'application/pdf' ? 'application/pdf' : 'application/octet-stream')
      response.set('content-disposition', 'attachment')
    } else if (upstreamContentType) {
      if (upstreamContentType.includes('json') && responseBody.length) {
        responseBody = Buffer.from(JSON.stringify(JSON.parse(responseBody.toString('utf8')), publicNodeProperty))
      }
      response.set('content-type', upstreamContentType)
    }
    response.set('x-content-type-options', 'nosniff')
    return response.send(responseBody)
  } catch (error) {
    return response.status(error.status || 502).json({ error: ['RESERVED_DOCUMENT_METADATA', 'INVALID_PDF_MULTIPART', 'PDF_UPLOAD_REQUIRED', 'INSTITUTIONAL_IDENTITY_REJECTED', 'INSTITUTIONAL_IDENTITY_UNAVAILABLE',
      'GENERIC_RECIPIENT_SELECTION_REQUIRED', 'GENERIC_RECIPIENT_UNVERIFIABLE', 'GENERIC_RECIPIENT_NOT_ALLOWED', 'GENERIC_RECIPIENT_FOLDER_DENIED', 'GENERIC_DOCUMENT_TYPE_INVALID', 'GENERIC_DOCUMENT_TYPE_MODEL_REQUIRED', 'DOCUMENT_TYPE_CATALOG_REQUIRED', 'DOCUMENT_TYPE_CATALOG_INVALID', 'DOCUMENT_TYPE_CATALOG_UNAVAILABLE'].includes(error.message) ? error.message : 'ALFRESCO_PROXY_ERROR' })
  }
})

const reportListening = () => {
  const address = server.address()
  console.log(`Authentication backend listening on ${typeof address === 'object' && address ? address.address + ':' + address.port : config.port}`)
}
server = config.bindAddress
  ? app.listen(config.port, config.bindAddress, reportListening)
  : app.listen(config.port, reportListening)
export { server }
server.once('close', () => leaseLifecycle.releaseAll())
server.once('error', error => {
  console.error('[backend] listener failed', { code: error.code || 'BACKEND_LISTENER_FAILED' })
  process.exitCode = 1
  leaseLifecycle.releaseAll()
})
