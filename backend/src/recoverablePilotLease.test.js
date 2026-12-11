import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { acquireRecoverablePilotLease } from './recoverablePilotLease.js'

function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pilot-lease-'))
  const leasePath = path.join(directory, 'pilot.lock')
  const ownIdentity = { startToken: `self-${randomUUID()}`, executable: process.execPath.toLowerCase() }
  const identities = new Map([[process.pid, ownIdentity]])
  const probeProcess = pid => {
    if (!identities.has(pid)) return { state: 'exited' }
    return { state: 'running', identity: identities.get(pid) }
  }
  const acquire = options => acquireRecoverablePilotLease({
    leasePath, scope: 'test-pilot', hostname: 'test-host', probeProcess, ...options,
  })
  return { directory, leasePath, identities, ownIdentity, probeProcess, acquire }
}

function writeLease(leasePath, owner) {
  fs.writeFileSync(leasePath, JSON.stringify(owner), { flag: 'wx' })
}

function staleOwner(overrides = {}) {
  return {
    leaseVersion: 2, token: randomUUID(), pid: 784321, hostname: 'test-host',
    processIdentity: { startToken: 'old-start', executable: 'node.exe' },
    startedAt: new Date(Date.now() - 60_000).toISOString(), scope: 'test-pilot', pendingOperation: null,
    ...overrides,
  }
}

test('acquires and releases a new pilot lease it owns', t => {
  const f = fixture()
  t.after(() => fs.rmSync(f.directory, { recursive: true, force: true }))
  const lease = f.acquire()
  assert.equal(lease.isHeld(), true)
  assert.equal(JSON.parse(fs.readFileSync(f.leasePath, 'utf8')).leaseVersion, 2)
  assert.equal(lease.release(), true)
  assert.equal(fs.existsSync(f.leasePath), false)
})

test('rejects an active owner with the same process identity', t => {
  const f = fixture()
  t.after(() => fs.rmSync(f.directory, { recursive: true, force: true }))
  const activePid = 45721
  f.identities.set(activePid, { startToken: 'active-start', executable: 'node.exe' })
  writeLease(f.leasePath, staleOwner({ pid: activePid, processIdentity: f.identities.get(activePid) }))
  assert.throws(() => f.acquire(), { code: 'LEASE_OWNER_ACTIVE' })
  assert.equal(fs.existsSync(f.leasePath), true)
})

test('archives a verified stale owner before acquiring the lease', t => {
  const f = fixture()
  t.after(() => fs.rmSync(f.directory, { recursive: true, force: true }))
  writeLease(f.leasePath, staleOwner())
  const lease = f.acquire()
  assert.equal(lease.isHeld(), true)
  assert.equal(fs.readdirSync(f.directory).some(name => name.endsWith('.bak')), true)
  lease.release()
})

test('treats a reused PID as stale only when its process identity differs', t => {
  const f = fixture()
  t.after(() => fs.rmSync(f.directory, { recursive: true, force: true }))
  const reusedPid = 45722
  f.identities.set(reusedPid, { startToken: 'new-process-start', executable: 'node.exe' })
  writeLease(f.leasePath, staleOwner({ pid: reusedPid }))
  const lease = f.acquire()
  assert.equal(fs.readdirSync(f.directory).some(name => name.endsWith('.bak')), true)
  lease.release()
})

test('does not recover a stale lease that records a pending operation', t => {
  const f = fixture()
  t.after(() => fs.rmSync(f.directory, { recursive: true, force: true }))
  writeLease(f.leasePath, staleOwner({ pendingOperation: { operationId: 'op-pending' } }))
  assert.throws(() => f.acquire(), { code: 'LEASE_PENDING_OPERATION' })
  assert.equal(fs.readdirSync(f.directory).some(name => name.endsWith('.bak')), false)
})

test('fails closed when owner identity cannot be verified', t => {
  const f = fixture()
  t.after(() => fs.rmSync(f.directory, { recursive: true, force: true }))
  writeLease(f.leasePath, staleOwner({ pid: 45723 }))
  const probeProcess = pid => pid === process.pid
    ? { state: 'running', identity: f.ownIdentity }
    : { state: 'unknown' }
  assert.throws(() => f.acquire({ probeProcess }), { code: 'LEASE_OWNER_IDENTITY_UNVERIFIABLE' })
  assert.equal(fs.existsSync(f.leasePath), true)
})

test('keeps a stable empty or malformed lease locked', t => {
  const f = fixture()
  t.after(() => fs.rmSync(f.directory, { recursive: true, force: true }))
  fs.writeFileSync(f.leasePath, '')
  assert.throws(() => f.acquire(), { code: 'LEASE_OWNER_UNVERIFIABLE' })
  assert.equal(fs.existsSync(f.leasePath), true)
})

test('does not recover a lease from another host', t => {
  const f = fixture()
  t.after(() => fs.rmSync(f.directory, { recursive: true, force: true }))
  writeLease(f.leasePath, staleOwner({ hostname: 'external-host' }))
  assert.throws(() => f.acquire(), { code: 'LEASE_OWNER_HOST_MISMATCH' })
})

test('fails closed when pending-state inspection is uncertain', t => {
  const f = fixture()
  t.after(() => fs.rmSync(f.directory, { recursive: true, force: true }))
  writeLease(f.leasePath, staleOwner())
  assert.throws(() => f.acquire({ canRecover: () => { throw new Error('unreadable pending state') } }), {
    code: 'LEASE_PENDING_STATE_UNVERIFIABLE',
  })
})

test('requires operation tracking before recovering a legacy admin lease', t => {
  const f = fixture()
  t.after(() => fs.rmSync(f.directory, { recursive: true, force: true }))
  writeLease(f.leasePath, { pid: 784321, hostname: 'test-host', startedAt: new Date().toISOString(), pendingOperation: null })
  assert.throws(() => f.acquire({ requireOperationTracking: true }), { code: 'LEASE_LEGACY_OPERATION_STATE_UNVERIFIABLE' })
})

test('concurrent acquisitions result in at most one lease owner', t => {
  const f = fixture()
  t.after(() => fs.rmSync(f.directory, { recursive: true, force: true }))
  const results = [0, 1].map(() => {
    try { return { lease: f.acquire() } } catch (error) { return { error } }
  })
  assert.equal(results.filter(result => result.lease).length, 1)
  assert.equal(results.filter(result => result.error?.code === 'LEASE_OWNER_ACTIVE').length, 1)
  results.find(result => result.lease).lease.release()
})

test('separate processes race to recover the same stale lease without producing two writers', { timeout: 30000 }, async t => {
  const f = fixture()
  t.after(() => fs.rmSync(f.directory, { recursive: true, force: true }))
  writeLease(f.leasePath, staleOwner({ pid: 2_147_483_000, hostname: os.hostname() }))
  const modulePath = fileURLToPath(new URL('./recoverablePilotLease.js', import.meta.url))
  const script = `
    import fs from 'node:fs';
    import { pathToFileURL } from 'node:url';
    const [modulePath, leasePath, directory, id] = process.argv.slice(1);
    const { acquireRecoverablePilotLease } = await import(pathToFileURL(modulePath).href);
    const probeProcess = pid => {
      if (pid === process.pid || fs.existsSync(directory + '/' + pid + '.pid')) {
        return { state: 'running', identity: { startToken: String(pid), executable: process.execPath } };
      }
      return { state: 'exited' };
    };
    fs.writeFileSync(directory + '/' + process.pid + '.pid', 'active');
    fs.writeFileSync(directory + '/' + id + '.ready', 'ready');
    const wait = new Int32Array(new SharedArrayBuffer(4));
    while (!fs.existsSync(directory + '/go')) Atomics.wait(wait, 0, 0, 10);
    try {
      const lease = acquireRecoverablePilotLease({ leasePath, scope: 'concurrent-test', allowMissingHostname: true, probeProcess });
      fs.writeFileSync(directory + '/' + id + '.result', JSON.stringify({ acquired: true }));
      process.stdin.once('data', () => { lease.release(); process.exit(0); });
    } catch (error) {
      fs.writeFileSync(directory + '/' + id + '.result', JSON.stringify({ acquired: false, code: error.code }));
      process.exit(0);
    }
  `
  const childErrors = []
  const children = ['a', 'b'].map(id => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, modulePath, f.leasePath, f.directory, id], {
      stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true,
    })
    return { id, child, closed: new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('close', code => code === 0 ? resolve() : reject(new Error(`lease worker exited ${code}`)))
    }) }
  })
  for (const { id, child } of children) {
    child.stderr.on('data', chunk => childErrors.push(`${id}: ${chunk}`))
    child.on('error', error => childErrors.push(`${id}: ${error.message}`))
  }
  const waitFor = async predicate => {
    const until = Date.now() + 20_000
    while (Date.now() < until) {
      if (predicate()) return
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    throw new Error(`concurrent lease workers did not reach the barrier; ${childErrors.join(' | ')}`)
  }
  try {
    await waitFor(() => children.every(({ id }) => fs.existsSync(path.join(f.directory, `${id}.ready`))))
    fs.writeFileSync(path.join(f.directory, 'go'), 'go')
    await waitFor(() => children.every(({ id }) => fs.existsSync(path.join(f.directory, `${id}.result`))))
    const results = children.map(({ id }) => JSON.parse(fs.readFileSync(path.join(f.directory, `${id}.result`), 'utf8')))
    assert.equal(results.filter(result => result.acquired).length, 1)
    const rejected = results.filter(result => !result.acquired)
    assert.equal(rejected.length, 1, JSON.stringify(results))
    assert.ok(['LEASE_OWNER_ACTIVE', 'LEASE_OWNER_UNVERIFIABLE'].includes(rejected[0].code), JSON.stringify(results))
    children.find((_, index) => results[index].acquired).child.stdin.end('release')
    await Promise.all(children.map(({ closed }) => closed))
  } finally {
    for (const { child } of children) if (child.exitCode === null) child.kill()
  }
})

test('never removes a lease if another owner replaced it before release', t => {
  const f = fixture()
  t.after(() => fs.rmSync(f.directory, { recursive: true, force: true }))
  const lease = f.acquire()
  fs.writeFileSync(f.leasePath, JSON.stringify(staleOwner({ pid: process.pid })))
  assert.equal(lease.release(), false)
  assert.equal(fs.existsSync(f.leasePath), true)
})
