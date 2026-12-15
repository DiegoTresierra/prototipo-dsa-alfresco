import { institutionalAcknowledgements, institutionalMode, institutionalTargetApproved } from './institutionalPolicy.js'
import fs from 'node:fs'
import path from 'node:path'
import { acquireRecoverablePilotLease } from './recoverablePilotLease.js'

export const HIERARCHY_PILOT_ACKNOWLEDGEMENT = 'single-host-exclusive-writer-hierarchy-dsa-dev'
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const held = new Map()

function fail(code, causeCode) {
  throw Object.assign(new Error(code), { code, causeCode, status: 503 })
}

export function hierarchyPilotConfigurationReady(settings) {
  const pilot = settings.hierarchyPilot || {}
  const service = settings.hierarchyService || {}
  const containers = [service.containerNodeId, service.auditContainerNodeId, service.labContainerNodeId]
  const institutional = institutionalMode(settings)
  if (institutional && (!institutionalTargetApproved(settings) || pilot.dependency !== 'REGISTERED')) return false
  if (pilot.enabled !== true || pilot.externalWritersDisabled !== true ||
      pilot.acknowledgement !== (institutional ? institutionalAcknowledgements.hierarchy : HIERARCHY_PILOT_ACKNOWLEDGEMENT) ||
      pilot.expectedTarget !== settings.alfrescoTarget ||
      !['DSA', 'REGISTERED'].includes(String(pilot.dependency).toUpperCase()) ||
      settings.hierarchyReadStorage !== 'alfresco' || service.storage !== 'alfresco' ||
      !service.username || !service.password ||
      containers.some(id => !uuid.test(id || '')) ||
      new Set(containers.map(id => id.toLowerCase())).size !== 3 ||
      containers.some((id, index) => id.toLowerCase() !== pilot.expectedContainers?.[index]?.toLowerCase())) return false
  try {
    const target = new URL(settings.alfrescoTarget)
    if (target.protocol !== 'https:' || target.username || target.password ||
        target.search || target.hash || target.pathname !== '/') return false
    if (!path.isAbsolute(pilot.leasePath) || pilot.leasePath.startsWith('\\\\')) return false
    const others = [settings.dispatchPilot?.leasePath, settings.responseTimes?.pilotLeasePath,
      settings.officialEmission?.leasePath].filter(Boolean)
    if (others.some(other => path.resolve(other) === path.resolve(pilot.leasePath))) return false
  } catch { return false }
  if (Number(process.env.WEB_CONCURRENCY || 1) !== 1 || process.env.NODE_UNIQUE_ID ||
      process.env.NODE_APP_INSTANCE && process.env.NODE_APP_INSTANCE !== '0') return false
  return true
}

export function hierarchyPilotLeaseIsHeld(settings) {
  const leasePath = settings.hierarchyPilot?.leasePath
  if (!leasePath) return false
  const lease = held.get(path.resolve(leasePath))
  return Boolean(lease?.isHeld())
}

export function hierarchyOperationReady(settings, operation, dependency) {
  return hierarchyPilotConfigurationReady(settings) && hierarchyPilotLeaseIsHeld(settings) &&
    (settings.hierarchyPilot.dependency.toUpperCase() === 'REGISTERED'
      ? Boolean(settings.officeInboxNodeIds?.[String(dependency).toUpperCase()])
      : String(dependency).toUpperCase() === 'DSA') &&
    ['createUnits', 'editUnits', 'assignHeads', 'assignSpecialists', 'changeHeads', 'reassignSpecialists'].includes(operation)
}

export function hierarchyPilotPendingOperation(settings) {
  if (!hierarchyPilotLeaseIsHeld(settings)) return null
  try { return JSON.parse(fs.readFileSync(settings.hierarchyPilot.leasePath, 'utf8')).pendingOperation || null }
  catch { return null }
}

export function setHierarchyPilotPendingOperation(settings, operation) {
  const leasePath = settings.hierarchyPilot?.leasePath
  const lease = leasePath && held.get(path.resolve(leasePath))
  if (!lease || !hierarchyPilotLeaseIsHeld(settings)) fail('HIERARCHY_PILOT_LEASE_UNAVAILABLE')
  try { lease.update({ pendingOperation: operation ? {
    operationId: operation.operationId,
    startedAt: lease.owner.pendingOperation?.startedAt || new Date().toISOString(),
  } : null }) } catch { fail('HIERARCHY_PILOT_LEASE_UNAVAILABLE') }
}

export function acquireHierarchyPilotLease(settings) {
  if (!hierarchyPilotConfigurationReady(settings) ||
      !Object.values(settings.hierarchyService).some(value => value === true)) return () => {}
  const leasePath = settings.hierarchyPilot.leasePath
  let lease
  try {
    lease = acquireRecoverablePilotLease({ leasePath, scope: 'hierarchy-dsa', metadata: { dependency: settings.hierarchyPilot.dependency } })
  } catch (error) {
    fail('HIERARCHY_PILOT_LEASE_UNAVAILABLE', error.code)
  }
  held.set(path.resolve(leasePath), lease)
  return () => {
    held.delete(path.resolve(leasePath))
    lease.release()
  }
}
