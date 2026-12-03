import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

export const ADMIN_GENERAL_PILOT_ACKNOWLEDGEMENT = 'single-shared-writer-admin-general-alfresco-dev'
const held = new Map()
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export function adminGeneralPilotConfigurationReady(settings, environment = process.env) {
  const pilot = settings?.adminGeneral || {}
  try {
    const target = new URL(settings.alfrescoTarget)
    const lease = path.resolve(pilot.leasePath || '')
    const commonRoot = path.resolve(environment.ADMIN_GENERAL_SHARED_LOCK_ROOT || '')
    return pilot.writesEnabled === true && pilot.expectedTarget === settings.alfrescoTarget &&
      pilot.acknowledgement === ADMIN_GENERAL_PILOT_ACKNOWLEDGEMENT && pilot.noExternalWritersConfirmed === true &&
      target.protocol === 'https:' && target.hostname === 'alfresco-dev.uandina.edu.pe' &&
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
  if (!lease) return false
  try {
    const current = JSON.parse(fs.readFileSync(leasePath, 'utf8'))
    return current.token === lease.token && current.pid === process.pid && current.hostname === os.hostname()
  } catch { return false }
}

export function acquireAdminGeneralPilotLease(settings, environment = process.env) {
  if (!adminGeneralPilotConfigurationReady(settings, environment)) return () => {}
  const leasePath = path.resolve(settings.adminGeneral.leasePath)
  fs.mkdirSync(path.dirname(leasePath), { recursive: true })
  let descriptor
  try { descriptor = fs.openSync(leasePath, 'wx') } catch {
    throw Object.assign(new Error('ADMIN_GENERAL_PILOT_LEASE_UNAVAILABLE'), { code: 'ADMIN_GENERAL_PILOT_LEASE_UNAVAILABLE', status: 503 })
  }
  const token = randomUUID()
  const owner = { token, pid: process.pid, hostname: os.hostname(), startedAt: new Date().toISOString(), pendingOperation: null }
  try {
    fs.writeFileSync(descriptor, JSON.stringify(owner))
    fs.fsyncSync(descriptor)
    if (fs.readFileSync(leasePath, 'utf8') !== JSON.stringify(owner)) throw new Error('lease mismatch')
  } catch {
    fs.closeSync(descriptor)
    try { fs.unlinkSync(leasePath) } catch { /* fail closed */ }
    throw Object.assign(new Error('ADMIN_GENERAL_PILOT_LEASE_UNAVAILABLE'), { code: 'ADMIN_GENERAL_PILOT_LEASE_UNAVAILABLE', status: 503 })
  }
  held.set(leasePath, { token, descriptor, owner })
  let released = false
  return () => {
    if (released) return
    released = true
    held.delete(leasePath)
    let mayRemove = false
    try {
      const current = JSON.parse(fs.readFileSync(leasePath, 'utf8'))
      mayRemove = current.token === token && current.pid === process.pid && current.hostname === os.hostname() && !current.pendingOperation
    } catch { /* do not remove an unverifiable lease */ }
    fs.closeSync(descriptor)
    if (mayRemove) { try { fs.unlinkSync(leasePath) } catch { /* stale lease fails closed */ } }
  }
}

export function adminGeneralWriteReady(settings) {
  return adminGeneralPilotConfigurationReady(settings) && adminGeneralPilotLeaseIsHeld(settings)
}
