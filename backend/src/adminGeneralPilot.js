import { institutionalAcknowledgements, institutionalMode, institutionalTargetApproved } from './institutionalPolicy.js'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { acquireRecoverablePilotLease, probeLocalProcess } from './recoverablePilotLease.js'

export const ADMIN_GENERAL_PILOT_ACKNOWLEDGEMENT = 'single-shared-writer-admin-general-alfresco-dev'
const held = new Map()
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export function adminGeneralPilotConfigurationReady(settings, environment = process.env) {
  const pilot = settings?.adminGeneral || {}
  try {
    const target = new URL(settings.alfrescoTarget)
    const lease = path.resolve(pilot.leasePath || '')
    const configuredRoot = pilot.lockRoot || environment.ADMIN_GENERAL_SHARED_LOCK_ROOT
    const commonRoot = path.resolve(configuredRoot || '')
    const relative = path.relative(commonRoot, lease)
    const institutional = institutionalMode(settings)
    const allowed = institutional
      ? institutionalTargetApproved(settings) && pilot.acknowledgement === institutionalAcknowledgements.administration &&
        Boolean(pilot.pilotUserId && /^GROUP_[A-Za-z0-9_-]+$/.test(pilot.administratorsGroupId)) &&
        path.isAbsolute(configuredRoot || '') &&
        ![settings.hierarchyPilot?.leasePath, settings.responseTimes?.pilotLeasePath, settings.dispatchPilot.leasePath,
          settings.officialEmission?.leasePath].some(other => other && path.resolve(other) === lease)
      : target.hostname === 'alfresco-dev.uandina.edu.pe' && pilot.acknowledgement === ADMIN_GENERAL_PILOT_ACKNOWLEDGEMENT
    return Boolean(pilot.writesEnabled === true && pilot.expectedTarget === settings.alfrescoTarget &&
      allowed && pilot.noExternalWritersConfirmed === true &&
      target.protocol === 'https:' &&
      !target.username && !target.password && !target.search && !target.hash && target.pathname === '/' &&
      uuid.test(pilot.officesContainerNodeId || '') && uuid.test(pilot.auditContainerNodeId || '') &&
      pilot.officesContainerNodeId.toLowerCase() !== pilot.auditContainerNodeId.toLowerCase() &&
      path.isAbsolute(pilot.leasePath || '') && Boolean(configuredRoot) && relative &&
      relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative) &&
      Number(environment.WEB_CONCURRENCY || 1) === 1 && !environment.NODE_UNIQUE_ID &&
      (!environment.NODE_APP_INSTANCE || environment.NODE_APP_INSTANCE === '0'))
  } catch { return false }
}

export function adminGeneralPilotBlockReason(settings, environment = process.env) {
  if (!settings.adminGeneral?.writesEnabled || settings.documentWriteTrial ||
      settings.dispatchPilot?.writeProfile === 'local-readonly') return 'ADMIN_GENERAL_WRITES_DISABLED'
  if (Number(environment.WEB_CONCURRENCY || 1) !== 1 || environment.NODE_UNIQUE_ID ||
      (environment.NODE_APP_INSTANCE && environment.NODE_APP_INSTANCE !== '0')) return 'ADMIN_GENERAL_MULTIPLE_WORKERS'
  if (!adminGeneralPilotConfigurationReady(settings, environment)) return 'ADMIN_GENERAL_PILOT_CONFIGURATION_UNAVAILABLE'
  try {
    const directory = path.dirname(settings.adminGeneral.leasePath)
    if (!fs.statSync(directory).isDirectory() || directory.startsWith('\\\\')) return 'ADMIN_GENERAL_LEASE_PATH_UNAVAILABLE'
    fs.accessSync(directory, fs.constants.R_OK | fs.constants.W_OK)
  } catch { return 'ADMIN_GENERAL_LEASE_PATH_UNAVAILABLE' }
  return null
}

export function adminGeneralPilotLeaseIsHeld(settings) {
  const leasePath = path.resolve(settings?.adminGeneral?.leasePath || '')
  const lease = held.get(leasePath)
  return Boolean(lease?.isHeld())
}

export function setAdminGeneralPilotPendingOperation(settings, operation) {
  const lease = held.get(path.resolve(settings?.adminGeneral?.leasePath || ''))
  if (!lease?.isHeld()) throw Object.assign(new Error('ADMIN_GENERAL_PILOT_LEASE_UNAVAILABLE'), { code: 'ADMIN_GENERAL_PILOT_LEASE_UNAVAILABLE', status: 503 })
  const pending = lease.owner.pendingOperation
  if (operation && pending && (pending.action !== operation.action || pending.operationId !== operation.operationId)) {
    throw Object.assign(new Error('ADMIN_GENERAL_OPERATION_PENDING'), { code: 'ADMIN_GENERAL_OPERATION_PENDING', status: 409 })
  }
  try {
    lease.update({ pendingOperation: operation ? {
      operationId: operation.operationId,
      action: operation.action,
      startedAt: lease.owner.pendingOperation?.startedAt || new Date().toISOString(),
    } : null })
  } catch (error) {
    throw Object.assign(new Error('ADMIN_GENERAL_PILOT_LEASE_UNAVAILABLE'), { code: 'ADMIN_GENERAL_PILOT_LEASE_UNAVAILABLE', causeCode: error.code, status: 503 })
  }
}

export function acquireAdminGeneralPilotLease(settings, environment = process.env) {
  if (!adminGeneralPilotConfigurationReady(settings, environment)) return () => {}
  const leasePath = path.resolve(settings.adminGeneral.leasePath)
  let lease
  try {
    lease = acquireRecoverablePilotLease({
      leasePath,
      scope: 'admin-general',
      requireOperationTracking: true,
    })
  } catch (error) {
    throw Object.assign(new Error('ADMIN_GENERAL_PILOT_LEASE_UNAVAILABLE'), { code: error.code || 'ADMIN_GENERAL_PILOT_LEASE_UNAVAILABLE', status: 503 })
  }
  held.set(leasePath, lease)
  return () => {
    held.delete(leasePath)
    lease.release()
  }
}

export function recoverAdminGeneralPilotLease(settings, environment = process.env, auditAssessment, { probeProcess = probeLocalProcess } = {}) {
  if (!adminGeneralPilotConfigurationReady(settings, environment)) {
    throw Object.assign(new Error('ADMIN_GENERAL_PILOT_CONFIGURATION_UNAVAILABLE'), { code: 'ADMIN_GENERAL_PILOT_CONFIGURATION_UNAVAILABLE', status: 503 })
  }
  if (auditAssessment?.safeToRecover !== true || auditAssessment?.auditReadComplete !== true ||
      auditAssessment?.pendingOperationCount !== 0 || auditAssessment?.ambiguousOperationCount !== 0) {
    throw Object.assign(new Error('ADMIN_GENERAL_LEGACY_RECOVERY_NOT_VERIFIED'), { code: 'ADMIN_GENERAL_LEGACY_RECOVERY_NOT_VERIFIED', status: 409 })
  }
  const leasePath = path.resolve(settings.adminGeneral.leasePath)
  if (held.get(leasePath)?.isHeld()) return () => {}
  const ownerSnapshot = auditAssessment.ownerSnapshot
  if (!ownerSnapshot || !['MISSING', 'STALE'].includes(ownerSnapshot.state)) {
    throw Object.assign(new Error('ADMIN_GENERAL_LEGACY_OWNER_NOT_VERIFIED'), { code: 'ADMIN_GENERAL_LEGACY_OWNER_NOT_VERIFIED', status: 409 })
  }
  let lease
  try {
    lease = acquireRecoverablePilotLease({
      leasePath,
      scope: 'admin-general',
      // The authenticated audit assessment above replaces the operation journal
      // that older lease versions did not write.
      requireOperationTracking: false,
      probeProcess,
      canRecover: previousOwner => auditAssessment.safeToRecover === true &&
        auditAssessment.auditReadComplete === true &&
        auditAssessment.pendingOperationCount === 0 &&
        auditAssessment.ambiguousOperationCount === 0 &&
        ownerFingerprint(previousOwner) === ownerSnapshot.fingerprint,
    })
  } catch (error) {
    throw Object.assign(new Error('ADMIN_GENERAL_PILOT_LEASE_UNAVAILABLE'), {
      code: error.code || 'ADMIN_GENERAL_PILOT_LEASE_UNAVAILABLE', status: error.status || 503,
    })
  }
  held.set(leasePath, lease)
  return () => {
    held.delete(leasePath)
    lease.release()
  }
}

function ownerFingerprint(owner) {
  const stable = value => Array.isArray(value) ? value.map(stable) : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value
  return crypto.createHash('sha256').update(JSON.stringify(stable(owner))).digest('hex')
}

export function inspectAdminGeneralPilotLeaseOwner(settings, { hostname = os.hostname(), probeProcess = probeLocalProcess } = {}) {
  const leasePath = path.resolve(settings?.adminGeneral?.leasePath || '')
  let contents
  try { contents = fs.readFileSync(leasePath, 'utf8') } catch (error) {
    if (error.code === 'ENOENT') return { state: 'MISSING', fingerprint: null }
    throw Object.assign(new Error('ADMIN_GENERAL_LEGACY_OWNER_UNVERIFIABLE'), { code: 'ADMIN_GENERAL_LEGACY_OWNER_UNVERIFIABLE', status: 503 })
  }
  let owner
  try { owner = JSON.parse(contents) } catch {
    throw Object.assign(new Error('ADMIN_GENERAL_LEGACY_OWNER_UNVERIFIABLE'), { code: 'ADMIN_GENERAL_LEGACY_OWNER_UNVERIFIABLE', status: 503 })
  }
  if (!owner || (owner.scope && owner.scope !== 'admin-general') || !Number.isSafeInteger(Number(owner.pid)) || Number(owner.pid) <= 0 || typeof owner.startedAt !== 'string') {
    throw Object.assign(new Error('ADMIN_GENERAL_LEGACY_OWNER_UNVERIFIABLE'), { code: 'ADMIN_GENERAL_LEGACY_OWNER_UNVERIFIABLE', status: 503 })
  }
  if (owner.hostname && owner.hostname !== hostname) {
    throw Object.assign(new Error('ADMIN_GENERAL_LEGACY_OWNER_NOT_VERIFIED'), { code: 'LEASE_OWNER_HOST_MISMATCH', status: 409 })
  }
  const probe = probeProcess(owner.pid)
  const reused = probe.state === 'running' && owner.processIdentity?.startToken && probe.identity?.startToken &&
    owner.processIdentity.startToken !== probe.identity.startToken
  if (probe.state === 'running' && !reused) {
    throw Object.assign(new Error('ADMIN_GENERAL_LEGACY_OWNER_NOT_VERIFIED'), { code: 'LEASE_OWNER_ACTIVE', status: 409 })
  }
  if (probe.state !== 'exited' && !reused) {
    throw Object.assign(new Error('ADMIN_GENERAL_LEGACY_OWNER_NOT_VERIFIED'), { code: 'LEASE_OWNER_IDENTITY_UNVERIFIABLE', status: 409 })
  }
  return { state: 'STALE', fingerprint: ownerFingerprint(owner),
    pendingRegistrationId: owner.scope === 'admin-general' && owner.pendingOperation?.action === 'CREATE_LOCAL_USER'
      ? owner.pendingOperation.operationId : null }

}

export function adminGeneralWriteReady(settings) {
  return adminGeneralPilotConfigurationReady(settings) && adminGeneralPilotLeaseIsHeld(settings)
}

// An interrupted user registration may only acquire a restricted audit recovery lease.
// It is invisible to normal writers until the complete audit is verified again.
const recoveringUsers = new Set()
export async function resumeLocalRegistration(settings, environment, service, actor, { probeProcess = probeLocalProcess } = {}) {
  const deny = () => { throw Object.assign(new Error('ADMIN_GENERAL_LEGACY_RECOVERY_REQUIRES_REVIEW'),
    { status: 409, code: 'ADMIN_GENERAL_LEGACY_RECOVERY_REQUIRES_REVIEW' }) }
  if (!adminGeneralPilotConfigurationReady(settings, environment) || actor !== settings.adminGeneral.pilotUserId ||
      !actor || settings.dispatchPilot?.environment !== 'dev') deny()
  const leasePath = path.resolve(settings.adminGeneral.leasePath)
  if (held.has(leasePath) || recoveringUsers.has(leasePath)) deny()
  recoveringUsers.add(leasePath)
  let recovery
  try {
    const snapshot = inspectAdminGeneralPilotLeaseOwner(settings, { probeProcess })
    if (snapshot.state !== 'STALE') deny()
    const owner = JSON.parse(fs.readFileSync(leasePath, 'utf8'))
    const pending = owner.pendingOperation
    if (owner.hostname !== os.hostname() || owner.scope !== 'admin-general' || owner.leaseVersion !== 2 ||
        ownerFingerprint(owner) !== snapshot.fingerprint || pending?.action !== 'CREATE_LOCAL_USER' || !pending.operationId) deny()
    const verify = async () => {
      const assessment = await service.assessLegacyLeaseRecovery()
      if (!assessment.auditReadComplete || assessment.ambiguousOperationCount ||
          (!assessment.safeToRecover && (assessment.pendingOperationCount !== 1 ||
            assessment.pendingOperations[0]?.operationId !== pending.operationId ||
            assessment.pendingOperations[0]?.action !== 'CREAR_USUARIO_LOCAL'))) deny()
      return assessment
    }
    // The original pending lease stays in place and blocks ordinary writers throughout.
    // A separate exclusive lease serializes only the two idempotent audit appends.
    recovery = acquireRecoverablePilotLease({ leasePath: leasePath + '.registration-recovery',
      scope: 'admin-general-registration', requireOperationTracking: true, probeProcess })
    const ownsRecovery = () => recovery.isHeld() && !held.has(leasePath) &&
      ownerFingerprint(JSON.parse(fs.readFileSync(leasePath, 'utf8'))) === snapshot.fingerprint
    if (!ownsRecovery()) deny()
    await verify()
    await service.reconcileGeneralMembership(pending.operationId, actor, ownsRecovery)
    const assessment = await verify()
    if (!assessment.safeToRecover || !ownsRecovery() ||
        inspectAdminGeneralPilotLeaseOwner(settings, { probeProcess }).fingerprint !== snapshot.fingerprint) deny()
    fs.renameSync(leasePath, leasePath + '.stale-' + owner.pid + '-' + crypto.randomUUID() + '.bak')
    const release = recoverAdminGeneralPilotLease(settings, environment, {
      ...assessment, ownerSnapshot: inspectAdminGeneralPilotLeaseOwner(settings, { probeProcess }),
    }, { probeProcess })
    return { assessment, release }
  } finally {
    recovery?.release()
    recoveringUsers.delete(leasePath)
  }
}
