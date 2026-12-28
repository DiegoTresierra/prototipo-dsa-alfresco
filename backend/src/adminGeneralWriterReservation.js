import { createHash, randomUUID } from 'node:crypto'
import os from 'node:os'
import { probeLocalProcess } from './recoverablePilotLease.js'

const core = '/alfresco/api/-default-/public/alfresco/versions/1'
const name = 'GD_AdminGeneral_Writer_v1'
const root = core + '/nodes/-root-'
const lookup = root + '?relativePath=' + name + '&include=properties'
const markerVersion = 1
const processFingerprint = identity => createHash('sha256').update(identity.startToken).digest('hex')
const failure = (code, status = 503) => Object.assign(new Error(code), { code, status })

// Alfresco enforces unique child names under the canonical repository root. The
// reservation is deliberately persistent: no TTL or workstation clock may transfer it.
export function createAdminGeneralWriterReservation(target, writerKey, {
  fetchImpl = (...args) => globalThis.fetch(...args), hostname = os.hostname(),
  probeProcess = probeLocalProcess, pid = process.pid, localLeasePath,
} = {}) {
  const configured = /^[a-f0-9]{64}$/i.test(writerKey || '')
  const host = configured && createHash('sha256').update(hostname + '\0' + writerKey).digest('hex')
  const journal = createHash('sha256').update(localLeasePath).digest('hex')
  let owned
  let pendingOwner
  let acquiring = false

  async function request(route, authorization, method = 'GET', body) {
    let result
    try {
      result = await fetchImpl(target + route, { method, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15000),
        headers: { Authorization: authorization, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}) })
    } catch { throw failure('ADMIN_GENERAL_RESERVATION_UNAVAILABLE') }
    if (result.status === 401 || result.status === 403) throw failure('ADMIN_GENERAL_RESERVATION_FORBIDDEN')
    return result
  }

  async function read(authorization) {
    const response = await request(lookup, authorization)
    if (response.status === 404) return null
    if (!response.ok) throw failure('ADMIN_GENERAL_RESERVATION_UNAVAILABLE')
    try {
      const { entry } = await response.json()
      const owner = JSON.parse(entry.properties['cm:description'])
      if (entry.name !== name || entry.nodeType !== 'cm:folder' ||
          !/^[0-9a-f-]{36}$/i.test(entry.id) || owner.version !== markerVersion ||
          !/^[0-9a-f]{64}$/.test(owner.host) || typeof owner.token !== 'string' ||
          !Number.isSafeInteger(owner.pid) || owner.pid <= 0 ||
          !/^[0-9a-f]{64}$/.test(owner.process) || !/^[0-9a-f]{64}$/.test(owner.journal)) {
        throw new Error()
      }
      return { id: entry.id, owner }
    } catch { throw failure('ADMIN_GENERAL_RESERVATION_UNVERIFIABLE') }
  }

  async function assertHeld(authorization) {
    if (!owned) throw failure('ADMIN_GENERAL_RESERVATION_REQUIRED')
    const current = await read(authorization)
    if (current?.id !== owned.id || current.owner.token !== owned.owner.token ||
        current.owner.host !== host || current.owner.pid !== pid ||
        current.owner.process !== owned.owner.process || current.owner.journal !== journal) {
      throw failure('ADMIN_GENERAL_RESERVATION_LOST')
    }
  }

  async function acquire(authorization, verifyAudit) {
    if (!configured) throw failure('ADMIN_GENERAL_WRITER_KEY_REQUIRED')
    if (acquiring) throw failure('ADMIN_GENERAL_RESERVATION_BUSY', 409)
    acquiring = true
    try {
      const current = await read(authorization)
      if (current && ((owned?.id === current.id && owned.owner.token === current.owner.token) ||
          (pendingOwner && JSON.stringify(current.owner) === JSON.stringify(pendingOwner)))) {
        owned = current
        pendingOwner = undefined
        await assertHeld(authorization)
        await verifyAudit()
        return
      }
      if (current) {
        if (current.owner.host !== host) throw failure('ADMIN_GENERAL_RESERVATION_OTHER_HOST', 409)
        if (current.owner.journal !== journal) throw failure('ADMIN_GENERAL_RESERVATION_JOURNAL_MISMATCH', 409)
        const probe = probeProcess(current.owner.pid)
        if (probe.state !== 'exited' && (probe.state !== 'running' ||
            !probe.identity?.startToken || !probe.identity?.executable)) {
          throw failure('ADMIN_GENERAL_RESERVATION_UNVERIFIABLE')
        }
        if (probe.state === 'running' && processFingerprint(probe.identity) === current.owner.process) {
          throw failure('ADMIN_GENERAL_RESERVATION_ACTIVE', 409)
        }
      }
      const identity = probeProcess(pid)
      if (identity.state !== 'running' || !identity.identity?.startToken || !identity.identity?.executable) {
        throw failure('ADMIN_GENERAL_RESERVATION_UNVERIFIABLE')
      }
      await verifyAudit()
      if (current) {
        const latest = await read(authorization)
        if (latest?.id !== current.id || JSON.stringify(latest.owner) !== JSON.stringify(current.owner)) {
          throw failure('ADMIN_GENERAL_RESERVATION_BUSY', 409)
        }
        // Delete by immutable node ID, never by the shared name. A competing
        // process cannot accidentally delete the successor's reservation.
        const retired = await request(core + '/nodes/' + current.id, authorization, 'DELETE')
        if (retired.status !== 204) throw failure('ADMIN_GENERAL_RESERVATION_BUSY', 409)
      }
      const owner = { version: markerVersion, host, pid, journal, process: processFingerprint(identity.identity), token: randomUUID() }
      pendingOwner = owner
      const created = await request(root + '/children?autoRename=false', authorization, 'POST', {
        name, nodeType: 'cm:folder', properties: { 'cm:description': JSON.stringify(owner) },
      })
      if (created.status === 409) throw failure('ADMIN_GENERAL_RESERVATION_BUSY', 409)
      if (!created.ok) throw failure('ADMIN_GENERAL_RESERVATION_UNAVAILABLE')
      const confirmed = await read(authorization)
      if (confirmed?.owner.token !== owner.token) throw failure('ADMIN_GENERAL_RESERVATION_UNVERIFIABLE')
      owned = confirmed
      pendingOwner = undefined
      await assertHeld(authorization)
      await verifyAudit()
    } finally { acquiring = false }
  }

  return { configured, acquire, assertHeld }
}
