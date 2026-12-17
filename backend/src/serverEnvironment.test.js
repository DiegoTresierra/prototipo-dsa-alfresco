import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { loadServerEnvironment } from './serverEnvironment.js'

test('administrator settings persist only in backend .env.local and explicit false still wins', t => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-server-env-'))
  t.after(() => fs.rmSync(project, { recursive: true, force: true }))
  const backend = path.join(project, 'backend')
  fs.mkdirSync(backend)
  fs.writeFileSync(path.join(project, '.env.local'), 'ADMIN_GENERAL_WRITER_KEY=stale\nKEYCLOAK_CLIENT_ID=fallback\n')
  fs.writeFileSync(path.join(backend, '.env'), 'ADMIN_GENERAL_PILOT_LEASE_PATH=wrong\nKEYCLOAK_CLIENT_ID=last\n')
  fs.writeFileSync(path.join(backend, '.env.local'), 'ADMIN_GENERAL_WRITES_ENABLED=true\nGD_GENERAL_USERS_GROUP=expected\n')
  const env = { ADMIN_GENERAL_WRITES_ENABLED: 'false' }
  loadServerEnvironment(backend, project, env)
  assert.deepEqual(env, { ADMIN_GENERAL_WRITES_ENABLED: 'false', GD_GENERAL_USERS_GROUP: 'expected', KEYCLOAK_CLIENT_ID: 'fallback' })
  const restarted = {}
  loadServerEnvironment(backend, project, restarted)
  assert.equal(restarted.ADMIN_GENERAL_WRITES_ENABLED, 'true')
})
