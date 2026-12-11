import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const LEASE_VERSION = 2
const LEGACY_START_WINDOW_MS = 15 * 60 * 1000

function windowsProcessProbe(pid) {
  const script = `$ErrorActionPreference='Stop'; try { $p=Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if (!$p) { 'null' } else { [pscustomobject]@{ startTime=$p.StartTime.ToUniversalTime().ToString('o'); executablePath=[string]$p.Path } | ConvertTo-Json -Compress } } catch { '{"probeError":true}' }`
  try {
    const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8', timeout: 5000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    }).replace(/^\uFEFF/, '').trim()
    if (!output || output === 'null') return { state: 'exited' }
    const processInfo = JSON.parse(output)
    const startedAtEpochMs = Date.parse(processInfo.startTime || '')
    if (processInfo.probeError || !Number.isFinite(startedAtEpochMs) || !processInfo.executablePath) return { state: 'unknown' }
    return {
      state: 'running',
      identity: {
        startToken: processInfo.startTime,
        executable: path.win32.normalize(processInfo.executablePath).toLowerCase(),
        startedAtEpochMs,
      },
    }
  } catch {
    return { state: 'unknown' }
  }
}

function unixProcessProbe(pid) {
  const procPath = `/proc/${pid}`
  try {
    const stat = fs.readFileSync(path.join(procPath, 'stat'), 'utf8')
    const close = stat.lastIndexOf(')')
    const fieldsAfterCommand = stat.slice(close + 2).trim().split(/\s+/)
    const startToken = fieldsAfterCommand[19]
    const executable = fs.realpathSync(path.join(procPath, 'exe'))
    if (!startToken || !executable) return { state: 'unknown' }
    return { state: 'running', identity: { startToken, executable } }
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ESRCH') return { state: 'exited' }
    if (process.platform !== 'linux') {
      try {
        const output = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 3000 }).trim()
        const startedAtEpochMs = Date.parse(output)
        if (Number.isFinite(startedAtEpochMs)) return { state: 'running', identity: { startToken: output, executable: '', startedAtEpochMs } }
        return { state: 'exited' }
      } catch { return { state: 'unknown' } }
    }
    return { state: 'unknown' }
  }
}

export function probeLocalProcess(pid) {
  if (!Number.isSafeInteger(Number(pid)) || Number(pid) <= 0) return { state: 'unknown' }
  return process.platform === 'win32' ? windowsProcessProbe(Number(pid)) : unixProcessProbe(Number(pid))
}

function sameIdentity(left, right) {
  return Boolean(left?.startToken && right?.startToken && left.startToken === right.startToken &&
    (!left.executable || !right.executable || left.executable.toLowerCase() === right.executable.toLowerCase()))
}

function ownerProcessState(owner, { hostname, probeProcess, allowMissingHostname, leasePath }) {
  if (owner.hostname && owner.hostname !== hostname) return { state: 'unknown', reason: 'LEASE_OWNER_HOST_MISMATCH' }
  if (!owner.hostname && (!allowMissingHostname || !path.isAbsolute(leasePath) || leasePath.startsWith('\\\\'))) {
    return { state: 'unknown', reason: 'LEASE_OWNER_HOST_UNKNOWN' }
  }
  const probe = probeProcess(owner.pid)
  if (probe.state === 'exited') return { state: 'stale' }
  if (probe.state !== 'running' || !probe.identity) return { state: 'unknown', reason: 'LEASE_OWNER_IDENTITY_UNVERIFIABLE' }

  if (owner.processIdentity) {
    return sameIdentity(owner.processIdentity, probe.identity)
      ? { state: 'active', reason: 'LEASE_OWNER_ACTIVE' }
      : { state: 'stale', reason: 'LEASE_PID_REUSED' }
  }

  const leaseStartedAt = Date.parse(owner.startedAt || '')
  const processStartedAt = Number(probe.identity.startedAtEpochMs)
  if (!Number.isFinite(leaseStartedAt) || !Number.isFinite(processStartedAt)) {
    return { state: 'unknown', reason: 'LEASE_LEGACY_OWNER_IDENTITY_UNVERIFIABLE' }
  }
  if (processStartedAt > leaseStartedAt) return { state: 'stale', reason: 'LEASE_PID_REUSED' }
  if (leaseStartedAt - processStartedAt <= LEGACY_START_WINDOW_MS) return { state: 'active', reason: 'LEASE_OWNER_ACTIVE' }
  return { state: 'unknown', reason: 'LEASE_LEGACY_OWNER_IDENTITY_UNVERIFIABLE' }
}

function createLeaseError(code) {
  return Object.assign(new Error(code), { code, status: 503 })
}

function archiveName(leasePath, pid) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  return `${leasePath}.stale-${stamp}-${pid}-${crypto.randomUUID()}.bak`
}

function readOwner(contents) {
  let owner
  try { owner = JSON.parse(contents) } catch { throw createLeaseError('LEASE_OWNER_UNVERIFIABLE') }
  if (!owner || !Number.isSafeInteger(Number(owner.pid)) || Number(owner.pid) <= 0 || typeof owner.startedAt !== 'string') {
    throw createLeaseError('LEASE_OWNER_UNVERIFIABLE')
  }
  return owner
}

export function acquireRecoverablePilotLease({
  leasePath,
  scope,
  metadata = {},
  canRecover = () => true,
  probeProcess = probeLocalProcess,
  hostname = os.hostname(),
  allowMissingHostname = false,
  requireOperationTracking = false,
}) {
  if (typeof leasePath !== 'string' || !path.isAbsolute(leasePath) || leasePath.startsWith('\\\\')) {
    throw createLeaseError('LEASE_PATH_INVALID')
  }
  fs.mkdirSync(path.dirname(leasePath), { recursive: true })
  const currentProbe = probeProcess(process.pid)
  if (currentProbe.state !== 'running' || !currentProbe.identity?.startToken || !currentProbe.identity?.executable) {
    throw createLeaseError('LEASE_PROCESS_IDENTITY_UNAVAILABLE')
  }

  const token = crypto.randomUUID()
  const owner = {
    leaseVersion: LEASE_VERSION,
    token,
    pid: process.pid,
    hostname,
    processIdentity: { startToken: currentProbe.identity.startToken, executable: currentProbe.identity.executable },
    startedAt: new Date().toISOString(),
    scope,
    pendingOperation: null,
    ...metadata,
  }

  let descriptor
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      descriptor = fs.openSync(leasePath, 'wx')
      break
    } catch (error) {
      if (error.code !== 'EEXIST') throw createLeaseError('LEASE_ACQUIRE_FAILED')
      let previousContents
      let previousOwner
      try {
        previousContents = fs.readFileSync(leasePath, 'utf8')
        previousOwner = readOwner(previousContents)
      } catch (readError) {
        if (readError.code === 'ENOENT') continue
        if (readError.code === 'LEASE_OWNER_UNVERIFIABLE' && previousContents?.trim() === '') {
          // Another process may have won wx and not written the owner record yet.
          // Retry only if the file changed; a stable empty/corrupt lease still fails closed.
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25)
          let currentContents
          try { currentContents = fs.readFileSync(leasePath, 'utf8') } catch (error) {
            if (error.code === 'ENOENT') continue
            throw createLeaseError('LEASE_OWNER_UNVERIFIABLE')
          }
          if (currentContents !== previousContents) continue
        }
        throw readError.code ? readError : createLeaseError('LEASE_OWNER_UNVERIFIABLE')
      }
      const processState = ownerProcessState(previousOwner, { hostname, probeProcess, allowMissingHostname, leasePath })
      if (processState.state !== 'stale') throw createLeaseError(processState.reason)
      if (requireOperationTracking && previousOwner.leaseVersion !== LEASE_VERSION) {
        throw createLeaseError('LEASE_LEGACY_OPERATION_STATE_UNVERIFIABLE')
      }
      if (previousOwner.pendingOperation) throw createLeaseError('LEASE_PENDING_OPERATION')
      let pending
      try { pending = canRecover(previousOwner) } catch { throw createLeaseError('LEASE_PENDING_STATE_UNVERIFIABLE') }
      if (pending !== true) throw createLeaseError(pending === false ? 'LEASE_PENDING_OPERATION' : 'LEASE_PENDING_STATE_UNVERIFIABLE')
      try {
        if (fs.readFileSync(leasePath, 'utf8') !== previousContents) continue
        const archivePath = archiveName(leasePath, previousOwner.pid)
        fs.renameSync(leasePath, archivePath)
      } catch (archiveError) {
        if (archiveError.code === 'ENOENT') continue
        throw createLeaseError('LEASE_ARCHIVE_FAILED')
      }
    }
  }
  if (descriptor === undefined) throw createLeaseError('LEASE_ACQUIRE_RACE')

  try {
    fs.writeFileSync(descriptor, JSON.stringify(owner))
    fs.fsyncSync(descriptor)
    if (fs.readFileSync(leasePath, 'utf8') !== JSON.stringify(owner)) throw createLeaseError('LEASE_OWNERSHIP_UNVERIFIABLE')
  } catch (error) {
    try { fs.closeSync(descriptor) } catch { /* already closed */ }
    try { if (fs.readFileSync(leasePath, 'utf8') === JSON.stringify(owner)) fs.unlinkSync(leasePath) } catch { /* preserve unknown lease */ }
    throw error.code ? error : createLeaseError('LEASE_ACQUIRE_FAILED')
  }

  let released = false
  const isHeld = () => {
    try {
      const current = JSON.parse(fs.readFileSync(leasePath, 'utf8'))
      return current.token === token && current.pid === process.pid && current.hostname === hostname &&
        current.scope === owner.scope && sameIdentity(current.processIdentity, owner.processIdentity)
    } catch { return false }
  }
  const update = (fields) => {
    if (!isHeld() || fs.readFileSync(leasePath, 'utf8') !== JSON.stringify(owner)) throw createLeaseError('LEASE_OWNERSHIP_UNVERIFIABLE')
    const next = { ...owner, ...fields }
    try {
      fs.ftruncateSync(descriptor, 0)
      fs.writeSync(descriptor, JSON.stringify(next), 0, 'utf8')
      fs.fsyncSync(descriptor)
      if (fs.readFileSync(leasePath, 'utf8') !== JSON.stringify(next)) throw createLeaseError('LEASE_OWNERSHIP_UNVERIFIABLE')
      Object.assign(owner, fields)
    } catch (error) { throw error.code ? error : createLeaseError('LEASE_UPDATE_FAILED') }
  }
  const release = () => {
    if (released) return false
    released = true
    let owns = false
    let pending = true
    try {
      const current = JSON.parse(fs.readFileSync(leasePath, 'utf8'))
      owns = current.token === token && current.pid === process.pid && current.hostname === hostname &&
        sameIdentity(current.processIdentity, owner.processIdentity)
      pending = Boolean(current.pendingOperation)
    } catch { /* do not remove an unverifiable or replaced lease */ }
    try { fs.closeSync(descriptor) } catch { /* already closed */ }
    if (!owns || pending) return false
    try {
      if (JSON.parse(fs.readFileSync(leasePath, 'utf8')).token !== token) return false
      fs.unlinkSync(leasePath)
      return true
    } catch { return false }
  }
  return { leasePath, owner, token, descriptor, isHeld, update, release }
}
