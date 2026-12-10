import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { startInstitutionalBackend } from '../scripts/start-institutional.mjs'
import { identityResponse } from './testFixtures/institutionalIdentity.js'

test('continuous backend combines authorized emission, dispatch, attention and closure while keeping directory reads independent', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'continuous-emission-'))
  const database = path.join(directory, 'numbering.sqlite')
  fs.writeFileSync(database, '')
  const target = 'https://continuous-dev.invalid'
  const emitidos = '00000000-0000-4000-8000-000000000001'
  const receipt = '00000000-0000-4000-8000-000000000002'
  const dsaReceipt = '00000000-0000-4000-8000-000000000003'
  const secret = 'continuous-fixture-secret'
  const mappings = { dependencies: { DTI: 'GROUP_DTI', DSA: 'GROUP_DSA' }, functions: {
    direccion: 'GROUP_DIRECTORS', 'jefe-unidad': 'GROUP_HEADS', especialista: 'GROUP_SPECIALISTS',
  } }
  const members = { DTI: ['head', 'specialist'], DSA: [], DIRECTORS: [], HEADS: ['head'], SPECIALISTS: ['specialist'] }
  const actors = new Map()
  const nativeFetch = globalThis.fetch
  globalThis.fetch = async (url, options) => {
    assert.equal(new URL(url).origin, target)
    assert.equal(options?.method || 'GET', 'GET')
    const response = identityResponse(url, options, actors, mappings)
    if (response) return response
    const pathname = new URL(url).pathname
    if (pathname.endsWith('/people/-me-')) {
      return Response.json({ entry: { id: 'fixture-service', enabled: true, capabilities: { isAdmin: false } } })
    }
    const group = pathname.match(/\/service\/api\/groups\/([^/]+)\/children$/)
    if (group) {
      const data = members[group[1]].map(shortName => ({ shortName, authorityType: 'USER' }))
      return Response.json({ data, paging: { skipCount: 0, totalItems: data.length } })
    }
    const person = pathname.match(/\/people\/(head|specialist)$/)
    if (person) return Response.json({ entry: { id: person[1], enabled: true } })
    assert.fail('Unexpected upstream GET: ' + pathname)
  }
  let server
  t.after(async () => {
    globalThis.fetch = nativeFetch
    if (server?.listening) {
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
    }
    fs.rmSync(directory, { recursive: true, force: true })
  })
  ;({ server } = await startInstitutionalBackend({ port: 0, bindAddress: '127.0.0.1', privateEnvironment: {
    DOCUMENT_WRITE_PROFILE: 'continuous-emission', DOCUMENT_WRITE_TRIAL_SCOPE_JSON: '', DOCUMENT_EXTERNAL_WRITERS_FENCED: 'false',
    DOCUMENT_DEV_ACCEPTANCE_SCOPE_JSON: '{ "expiresAt": "2000-01-01T00:00:00.000Z" }',
    ALFRESCO_TARGET: target, DISPATCH_PILOT_ALFRESCO_TARGET: target, DISPATCH_PILOT_ENVIRONMENT: 'dev', DISPATCH_PERSISTENCE: 'alfresco',
    DISPATCH_PILOT_LEASE_PATH: path.join(directory, 'dispatch.lock'), OFFICIAL_EMISSION_LEASE_PATH: path.join(directory, 'official.lock'),
    OFFICIAL_EMISSION_WRITES_ENABLED: 'true', OFFICIAL_DIRECT_EMISSION_WRITES_ENABLED: 'true',
    DISPATCH_ALFRESCO_WRITES_ENABLED: 'true', ATTENTION_ALFRESCO_WRITES_ENABLED: 'true',
    DOCUMENT_RESPONSE_LINK_WRITES_ENABLED: 'true', DOCUMENT_PROPOSAL_WRITES_ENABLED: 'false',
    OFFICIAL_DRAFT_WRITES_ENABLED: 'false', DIRECTOR_DELIVERY_RETRY_WRITES_ENABLED: 'false',
    DOCUMENT_CLOSURE_WRITES_ENABLED: 'true', DOCUMENT_CLOSURE_ENVIRONMENT: 'dev',
    DOCUMENT_CLOSURE_EXPECTED_TARGET: target, DOCUMENT_CLOSURE_ACKNOWLEDGEMENT: 'owner-authorized-dev-scoped-document-closure',
    OFFICIAL_EMISSION_EXPECTED_TARGET: target, OFFICIAL_EMISSION_ACK: '', OFFICIAL_EMISSION_SHARED_DATABASE_PATH: database,
    OFFICIAL_EMISSION_RECONCILIATION_FILE: '', OFFICIAL_EMISSION_RECONCILIATION_SHA256: '',
    OFFICIAL_EMISSION_CONTINUOUS_SCOPE_JSON: JSON.stringify({ version: 1, folderIds: [emitidos, receipt, dsaReceipt],
      allowedEmissionCodes: ['DTI'], readOnlyDocumentIds: [] }),
    ALFRESCO_OFFICE_INBOX_NODE_IDS_JSON: JSON.stringify({ DTI: { emitidos, porAtender: receipt }, DSA: { porAtender: dsaReceipt } }),
    ALFRESCO_USER_INBOX_NODE_IDS_JSON: JSON.stringify({ specialist: receipt }),
    ALFRESCO_OFFICIAL_DRAFT_FOLDERS_JSON: '{}', ALFRESCO_PROPOSAL_FOLDER_NODE_IDS_JSON: '{}', DOCUMENT_CLOSURE_INDEPENDENT_FOLDER_ID: '',
    ALFRESCO_DISTRIBUTION_SERVICE_USERNAME: 'fixture-service', ALFRESCO_DISTRIBUTION_SERVICE_PASSWORD: 'fixture',
    ALFRESCO_HIERARCHY_STORAGE: 'alfresco', ALFRESCO_HIERARCHY_DSA_PILOT_ENABLED: 'false',
    ALFRESCO_HIERARCHY_SERVICE_USERNAME: 'fixture-hierarchy', ALFRESCO_HIERARCHY_SERVICE_PASSWORD: 'fixture',
    ALFRESCO_HIERARCHY_CONTAINER_NODE_ID: '00000000-0000-4000-8000-000000000004',
    ALFRESCO_HIERARCHY_AUDIT_CONTAINER_NODE_ID: '00000000-0000-4000-8000-000000000005',
    ALFRESCO_RESPONSE_TIMES_SINGLE_INSTANCE_PILOT_ENABLED: 'false', ALFRESCO_RESPONSE_TIMES_WRITES_ENABLED: 'false',
    ALFRESCO_GROUP_MAPPINGS_JSON: JSON.stringify(mappings),
    KEYCLOAK_ISSUER: 'https://keycloak.invalid', KEYCLOAK_CLIENT_ID: 'fixture', KEYCLOAK_REDIRECT_URI: 'http://localhost/callback',
    SESSION_SECRET: secret,
  } }))
  if (!server.listening) await once(server, 'listening')
  const { createSession } = await import('./sessionStore.js')
  const { config } = await import('./config.js')
  const { assertClosureWritesEnabled } = await import('./alfrescoClosureStore.js')
  const unit = { id: '00000000-0000-4000-8000-000000000006', name: 'Unidad', code: 'UNIT', dependency: 'dsa',
    status: 'ACTIVA', head: null, specialists: [] }
  config.organizationalHierarchyProvider = {
    listDispatchUnits: async () => ({ verified: true, source: 'alfresco', units: [unit], revision: 'a'.repeat(64) }),
    resolveSpecialists: async () => ({ verified: true, members: [{ userId: 'specialist', groupIds: ['GROUP_SPECIALISTS'] }] }),
  }
  const base = 'http://127.0.0.1:' + server.address().port
  function login(dependency, functionalRole = 'direccion', write = true) {
    const id = [dependency, functionalRole, write].join('-')
    const authorization = 'Basic fixture-' + id
    actors.set(authorization, { id, dependency, functionalRole })
    const session = createSession({ alfresco: { id }, authorization, dependency, functionalRole,
      authorizationStatus: 'active', capabilities: write ? ['documents:read', 'documents:write'] : ['documents:read'] })
    const signature = crypto.createHmac('sha256', secret).update(session.id).digest('base64url')
    return { Cookie: `gd_session=${session.id}.${signature}`, 'X-CSRF-Token': session.csrfToken }
  }
  async function capabilities(headers) {
    const response = await nativeFetch(base + '/api/auth/me', { headers })
    assert.equal(response.status, 200)
    return response.json()
  }
  const director = await capabilities(login('DTI'))
  assert.equal(director.officialWritesEnabled, true)
  assert.equal(director.dispatchWritesEnabled, true)
  assert.equal(director.genericCreationAvailable, true)
  assert.equal((await capabilities(login('DTI', 'jefe-unidad'))).dispatchWritesEnabled, true)
  const specialistHeaders = login('DTI', 'especialista')
  const specialist = await capabilities(specialistHeaders)
  assert.equal(specialist.dispatchWritesEnabled, false)
  assert.equal(specialist.canAttendAssignments, true)
  assert.equal((await capabilities(login('DSA'))).officialWritesEnabled, false)
  assert.doesNotThrow(() => assertClosureWritesEnabled(config))
  assert.equal((await nativeFetch(base + '/api/documents/closure', { method: 'POST', headers: specialistHeaders })).status, 403)
  assert.equal((await nativeFetch(base + '/api/directory/dispatch-recipients', { headers: specialistHeaders })).status, 403)
  config.dispatchPilot.writesEnabled = false
  const readOnly = login('DSA', 'direccion', false)
  assert.equal((await capabilities(readOnly)).dispatchWritesEnabled, false)
  const dsa = await nativeFetch(base + '/api/directory/dispatch-recipients', { headers: readOnly })
  assert.equal(dsa.status, 200)
  assert.deepEqual((await dsa.json()).units, [unit])
  const head = await nativeFetch(base + '/api/directory/dispatch-recipients', { headers: login('DTI', 'jefe-unidad', false) })
  assert.equal(head.status, 200)
  assert.deepEqual((await head.json()).recipients.map(recipient => recipient.id), ['specialist'])
  assert.equal(fs.existsSync(path.join(directory, 'official.lock')), false)
  assert.equal(fs.existsSync(path.join(directory, 'dispatch.lock')), true)
})
