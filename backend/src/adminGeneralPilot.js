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
    const commonRoot = path.resolve(environment.ADMIN_GENERAL_SHARED_LOCK_ROOT || '')
    const institutional = institutionalMode(settings)
    const allowed = institutional
      ? institutionalTargetApproved(settings) && pilot.acknowledgement === institutionalAcknowledgements.administration &&
        Boolean(pilot.pilotUserId && /^GROUP_[A-Za-z0-9_-]+$/.test(pilot.administratorsGroupId)) &&
        path.isAbsolute(environment.ADMIN_GENERAL_SHARED_LOCK_ROOT || '') &&
        ![settings.hierarchyPilot?.leasePath, settings.responseTimes?.pilotLeasePath, settings.dispatchPilot.leasePath,
          settings.officialEmission?.leasePath].some(other => other && path.resolve(other) === lease)
      : target.hostname === 'alfresco-dev.uandina.edu.pe' && pilot.acknowledgement === ADMIN_GENERAL_PILOT_ACKNOWLEDGEMENT
    return pilot.writesEnabled === true && pilot.expectedTarget === settings.alfrescoTarget &&
      allowed && pilot.noExternalWritersConfirmed === true &&
      target.protocol === 'https:' &&
      !target.username && !target.password && !target.search && !target.hash && target.pathname === '/' &&
      uuid.test(pilot.officesContainerNodeId || '') && uuid.test(pilot.auditContainerNodeId || '') &&
      pilot.officesContainerNodeId.toLowerCase() !== pilot.auditContainerNodeId.toLowerCase() &&
      path.isAbsolute(pilot.leasePath || '') && commonRoot && lease.startsWith(`${commonRoot}${path.sep}`) &&
      Number(environment.WEB_CONCURRENCY || 1) === 1 && !environment.NODE_UNIQUE_ID &&
      (!environment.NODE_APP_INSTANCE || environment.NODE_APP_INSTANCE === '0')
  } catch { return false }
}

export function adminGeneralPilotLeaseIsHeld(settings) {
  const leasePath = path.resolve(settings?.adminGeneral?.leasePath || '')
  const lease = held.get(leasePath)
  return Boolean(lease?.isHeld())
}

export function setAdminGeneralPilotPendingOperation(settings, operation) {
  const lease = held.get(path.resolve(settings?.adminGeneral?.leasePath || ''))
  if (!lease?.isHeld()) throw Object.assign(new Error('ADMIN_GENERAL_PILOT_LEASE_UNAVAILABLE'), { code: 'ADMIN_GENERAL_PILOT_LEASE_UNAVAILABLE', status: 503 })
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
  } catch {
    throw Object.assign(new Error('ADMIN_GENERAL_PILOT_LEASE_UNAVAILABLE'), { code: 'ADMIN_GENERAL_PILOT_LEASE_UNAVAILABLE', status: 503 })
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
  if (!owner || !Number.isSafeInteger(Number(owner.pid)) || Number(owner.pid) <= 0 || typeof owner.startedAt !== 'string') {
    throw Object.assign(new Error('ADMIN_GENERAL_LEGACY_OWNER_UNVERIFIABLE'), { code: 'ADMIN_GENERAL_LEGACY_OWNER_UNVERIFIABLE', status: 503 })
  }
  if (owner.hostname && owner.hostname !== hostname) {
    throw Object.assign(new Error('ADMIN_GENERAL_LEGACY_OWNER_NOT_VERIFIED'), { code: 'LEASE_OWNER_HOST_MISMATCH', status: 409 })
  }
  const probe = probeProcess(owner.pid)
  if (probe.state === 'running') {
    throw Object.assign(new Error('ADMIN_GENERAL_LEGACY_OWNER_NOT_VERIFIED'), { code: 'LEASE_OWNER_ACTIVE', status: 409 })
  }
  if (probe.state !== 'exited') {
    throw Object.assign(new Error('ADMIN_GENERAL_LEGACY_OWNER_NOT_VERIFIED'), { code: 'LEASE_OWNER_IDENTITY_UNVERIFIABLE', status: 409 })
  }
  return { state: 'STALE', fingerprint: ownerFingerprint(owner) }
}

export function adminGeneralWriteReady(settings) {
  return adminGeneralPilotConfigurationReady(settings) && adminGeneralPilotLeaseIsHeld(settings)
}
