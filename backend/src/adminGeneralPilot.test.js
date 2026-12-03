import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { ADMIN_GENERAL_PILOT_ACKNOWLEDGEMENT, acquireAdminGeneralPilotLease, adminGeneralPilotConfigurationReady, adminGeneralPilotLeaseIsHeld } from './adminGeneralPilot.js'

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
  } finally {
    if (release) release()
    fs.rmSync(root, { recursive: true, force: true })
  }
})
