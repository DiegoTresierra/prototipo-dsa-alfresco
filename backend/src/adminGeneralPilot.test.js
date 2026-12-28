import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { resumeLocalRegistration, ADMIN_GENERAL_PILOT_ACKNOWLEDGEMENT, acquireAdminGeneralPilotLease, adminGeneralPilotBlockReason, adminGeneralPilotConfigurationReady, adminGeneralPilotLeaseIsHeld, inspectAdminGeneralPilotLeaseOwner, recoverAdminGeneralPilotLease, setAdminGeneralPilotPendingOperation } from './adminGeneralPilot.js'

test('admin pilot is closed unless DEV target, shared lease root, explicit acknowledgement, and exclusivity are configured', () => {
  const root = path.join(os.tmpdir(), 'uac-admin-general-shared')
  const settings = { alfrescoTarget: 'https://alfresco-dev.uandina.edu.pe', adminGeneral: {
    officesContainerNodeId: 'aaaa1111-1111-4111-8111-111111111111', auditContainerNodeId: 'bbbb2222-2222-4222-8222-222222222222',
    writesEnabled: true, expectedTarget: 'https://alfresco-dev.uandina.edu.pe', acknowledgement: ADMIN_GENERAL_PILOT_ACKNOWLEDGEMENT,
    noExternalWritersConfirmed: true, leasePath: path.join(root, 'admin-general.lock'),
  } }
  const env = { ADMIN_GENERAL_SHARED_LOCK_ROOT: root, WEB_CONCURRENCY: '1' }
  assert.equal(adminGeneralPilotConfigurationReady(settings, env), true)
  assert.equal(adminGeneralPilotConfigurationReady(settings, { ...env, ADMIN_GENERAL_SHARED_LOCK_ROOT: '' }), false)
  assert.equal(adminGeneralPilotConfigurationReady({ ...settings, adminGeneral: { ...settings.adminGeneral, noExternalWritersConfirmed: false } }, env), false)
  assert.equal(adminGeneralPilotConfigurationReady({ ...settings, alfrescoTarget: 'https://example.test' }, env), false)
  assert.equal(adminGeneralPilotBlockReason(settings, env), 'ADMIN_GENERAL_LEASE_PATH_UNAVAILABLE')
  assert.equal(adminGeneralPilotBlockReason(settings, { ...env, WEB_CONCURRENCY: '2' }), 'ADMIN_GENERAL_MULTIPLE_WORKERS')
  assert.equal(adminGeneralPilotBlockReason({ ...settings, adminGeneral: { ...settings.adminGeneral, writesEnabled: false } }, env),
    'ADMIN_GENERAL_WRITES_DISABLED')
  assert.equal(fs.existsSync(root), false)
})

test('shared pilot lease permits only one local worktree writer and releases only its own lease', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uac-admin-general-lock-'))
  const env = { ADMIN_GENERAL_SHARED_LOCK_ROOT: root, WEB_CONCURRENCY: '1' }
  const settings = { alfrescoTarget: 'https://alfresco-dev.uandina.edu.pe', adminGeneral: {
    officesContainerNodeId: 'aaaa1111-1111-4111-8111-111111111111', auditContainerNodeId: 'bbbb2222-2222-4222-8222-222222222222',
    writesEnabled: true, expectedTarget: 'https://alfresco-dev.uandina.edu.pe', acknowledgement: ADMIN_GENERAL_PILOT_ACKNOWLEDGEMENT,
    noExternalWritersConfirmed: true, leasePath: path.join(root, 'admin-general.lock'),
  } }
  let release
  try {
    release = acquireAdminGeneralPilotLease(settings, env)
    assert.equal(adminGeneralPilotLeaseIsHeld(settings), true)
    assert.throws(() => acquireAdminGeneralPilotLease(settings, env), /ADMIN_GENERAL_PILOT_LEASE_UNAVAILABLE/)
    release()
    assert.equal(fs.existsSync(settings.adminGeneral.leasePath), false)
    const restarted = structuredClone(settings)
    assert.equal(adminGeneralPilotConfigurationReady(restarted, env), true)
    release = acquireAdminGeneralPilotLease(restarted, env)
    assert.equal(adminGeneralPilotLeaseIsHeld(restarted), true)
  } finally {
    if (release) release()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('admin operation intent remains in the lease after an uncertain shutdown', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uac-admin-general-pending-'))
  const env = { ADMIN_GENERAL_SHARED_LOCK_ROOT: root, WEB_CONCURRENCY: '1' }
  const settings = { alfrescoTarget: 'https://alfresco-dev.uandina.edu.pe', adminGeneral: {
    officesContainerNodeId: 'aaaa1111-1111-4111-8111-111111111111', auditContainerNodeId: 'bbbb2222-2222-4222-8222-222222222222',
    writesEnabled: true, expectedTarget: 'https://alfresco-dev.uandina.edu.pe', acknowledgement: ADMIN_GENERAL_PILOT_ACKNOWLEDGEMENT,
    noExternalWritersConfirmed: true, leasePath: path.join(root, 'admin-general.lock'),
  } }
  try {
    const release = acquireAdminGeneralPilotLease(settings, env)
    setAdminGeneralPilotPendingOperation(settings, { operationId: 'office-create-1', action: 'CREATE_OFFICE' })
    assert.throws(() => setAdminGeneralPilotPendingOperation(settings, { operationId: 'user-create-2', action: 'CREATE_LOCAL_USER' }),
      /ADMIN_GENERAL_OPERATION_PENDING/)
    setAdminGeneralPilotPendingOperation(settings, { operationId: 'office-create-1', action: 'CREATE_OFFICE' })
    release()
    assert.equal(fs.existsSync(settings.adminGeneral.leasePath), true)
    assert.equal(JSON.parse(fs.readFileSync(settings.adminGeneral.leasePath, 'utf8')).pendingOperation.operationId, 'office-create-1')
    assert.throws(() => acquireAdminGeneralPilotLease(settings, env), /ADMIN_GENERAL_PILOT_LEASE_UNAVAILABLE/)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('recovers a legacy admin lease only after a complete authenticated audit assessment', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uac-admin-general-legacy-'))
  const leasePath = path.join(root, 'admin-general.lock')
  const env = { ADMIN_GENERAL_SHARED_LOCK_ROOT: root, WEB_CONCURRENCY: '1' }
  const settings = { alfrescoTarget: 'https://alfresco-dev.uandina.edu.pe', adminGeneral: {
    officesContainerNodeId: 'aaaa1111-1111-4111-8111-111111111111', auditContainerNodeId: 'bbbb2222-2222-4222-8222-222222222222',
    writesEnabled: true, expectedTarget: 'https://alfresco-dev.uandina.edu.pe', acknowledgement: ADMIN_GENERAL_PILOT_ACKNOWLEDGEMENT,
    noExternalWritersConfirmed: true, leasePath,
  } }
  fs.writeFileSync(leasePath, JSON.stringify({ pid: 2_147_483_000, hostname: os.hostname(), startedAt: new Date().toISOString(), scope: 'admin-general' }))
  try {
    const probeProcess = pid => pid === 2_147_483_000 ? { state: 'exited' }
      : { state: 'running', identity: { startToken: 'test-current', executable: process.execPath } }
    const ownerSnapshot = inspectAdminGeneralPilotLeaseOwner(settings, { probeProcess })
    assert.throws(() => recoverAdminGeneralPilotLease(settings, env, { auditReadComplete: true, safeToRecover: false,
      pendingOperationCount: 1, ambiguousOperationCount: 0, ownerSnapshot }), { code: 'ADMIN_GENERAL_LEGACY_RECOVERY_NOT_VERIFIED' })
    assert.equal(fs.existsSync(leasePath), true)
    const release = recoverAdminGeneralPilotLease(settings, env, { auditReadComplete: true, safeToRecover: true,
      pendingOperationCount: 0, ambiguousOperationCount: 0, ownerSnapshot }, { probeProcess })
    assert.equal(adminGeneralPilotLeaseIsHeld(settings), true)
    assert.equal(fs.readdirSync(root).some(name => name.startsWith('admin-general.lock.stale-') && name.endsWith('.bak')), true)
    assert.equal(JSON.parse(fs.readFileSync(leasePath, 'utf8')).leaseVersion, 2)
    release()
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('a stale registration remains exclusively journaled until its audit is complete', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uac-admin-general-legacy-'))
  const leasePath = path.join(root, 'admin-general.lock')
  const env = { ADMIN_GENERAL_SHARED_LOCK_ROOT: root, WEB_CONCURRENCY: '1' }
  const settings = { alfrescoTarget: 'https://alfresco-dev.uandina.edu.pe', adminGeneral: {
    officesContainerNodeId: 'aaaa1111-1111-4111-8111-111111111111', auditContainerNodeId: 'bbbb2222-2222-4222-8222-222222222222',
    writesEnabled: true, expectedTarget: 'https://alfresco-dev.uandina.edu.pe', acknowledgement: ADMIN_GENERAL_PILOT_ACKNOWLEDGEMENT,
    noExternalWritersConfirmed: true, leasePath,
  } }

  settings.adminGeneral.pilotUserId = 'admin'
  settings.dispatchPilot = { environment: 'dev' }
  const pendingOperation = { action: 'CREATE_LOCAL_USER', operationId: 'original' }
  const stale = { leaseVersion: 2, pid: 2147483000, hostname: os.hostname(), startedAt: new Date().toISOString(),
    scope: 'admin-general', pendingOperation }
  fs.writeFileSync(leasePath, JSON.stringify(stale))
  const probeProcess = pid => pid === stale.pid ? { state: 'exited' } :
    { state: 'running', identity: { startToken: 'now', executable: process.execPath } }
  let done = false
  const service = {
    assessLegacyLeaseRecovery: async () => ({ auditReadComplete: true, safeToRecover: done, ambiguousOperationCount: 0,
      pendingOperationCount: done ? 0 : 1, pendingOperations: [{ operationId: 'original', action: 'CREAR_USUARIO_LOCAL' }] }),
    reconcileGeneralMembership: async (id, actor, owns) => {
      assert.equal(id, 'original')
      assert.equal(actor, 'admin')
      assert.ok(owns())
      assert.ok(!adminGeneralPilotLeaseIsHeld(settings))
      assert.deepEqual(JSON.parse(fs.readFileSync(leasePath)).pendingOperation, pendingOperation)
      done = true
    },
  }
  try {
    await assert.rejects(resumeLocalRegistration(settings, env, service, 'other', { probeProcess }))
    const unavailable = { ...service, reconcileGeneralMembership: async () => { throw new Error('offline') } }
    await assert.rejects(resumeLocalRegistration(settings, env, unavailable, 'admin', { probeProcess }), /offline/)
    assert.deepEqual(JSON.parse(fs.readFileSync(leasePath)), stale)
    const recovery = await resumeLocalRegistration(settings, env, service, 'admin', { probeProcess })
    assert.ok(adminGeneralPilotLeaseIsHeld(settings))
    assert.equal(JSON.parse(fs.readFileSync(leasePath)).pendingOperation, null)
    recovery.release()
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
