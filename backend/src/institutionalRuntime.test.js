import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { buildInstitutionalRuntimeEnvironment, devAcceptanceWriterReady, institutionalWriterReady } from './institutionalRuntime.js'
import { startInstitutionalBackend } from '../scripts/start-institutional.mjs'
import { devAcceptanceAcknowledgement } from './documentWriteAcceptance.js'
import { pilotAcknowledgements } from './dispatchPilot.js'

const acknowledgement = 'exclusive-writer-institutional-documents'
const acceptanceFolders = [
  '00000000-0000-4000-8000-000000000001',
  '00000000-0000-4000-8000-000000000002',
  '00000000-0000-4000-8000-000000000003',
  '00000000-0000-4000-8000-000000000004',
  '00000000-0000-4000-8000-000000000005',
  '00000000-0000-4000-8000-000000000006',
  '00000000-0000-4000-8000-000000000007',
  '00000000-0000-4000-8000-000000000008',
  '00000000-0000-4000-8000-000000000009',
]
const acceptanceDocuments = Array.from({ length: 12 }, (_, index) =>
  `10000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`)
function devAcceptanceEnvironment(now = Date.now()) {
  const target = 'https://alfresco-dev.example'
  const officeInboxNodeIds = {
    DSA: { porAtender: acceptanceFolders[0], emitidos: acceptanceFolders[1], cerrados: acceptanceFolders[2] },
    DTI: { porAtender: acceptanceFolders[3], emitidos: acceptanceFolders[4], cerrados: acceptanceFolders[5] },
  }
  const draftFolders = { DSA: acceptanceFolders[6], DTI: acceptanceFolders[7] }
  const proposalFolderNodeIds = { DSA: acceptanceFolders[8] }
  return {
    ALFRESCO_TARGET: target,
    DISPATCH_PILOT_ALFRESCO_TARGET: target,
    DISPATCH_PILOT_ENVIRONMENT: 'dev',
    DISPATCH_PILOT_ACK: pilotAcknowledgements.dev,
    DISPATCH_PILOT_LEASE_PATH: 'C:\\institutional\\acceptance.lock',
    DOCUMENT_WRITE_PROFILE: 'dev-acceptance',
    DOCUMENT_DEV_ACCEPTANCE_WRITES_ENABLED: 'true',
    DOCUMENT_DEV_ACCEPTANCE_ACK: devAcceptanceAcknowledgement,
    DOCUMENT_EXTERNAL_WRITERS_FENCED: 'false',
    ALFRESCO_OFFICE_INBOX_NODE_IDS_JSON: JSON.stringify(officeInboxNodeIds),
    ALFRESCO_OFFICIAL_DRAFT_FOLDERS_JSON: JSON.stringify(draftFolders),
    ALFRESCO_PROPOSAL_FOLDER_NODE_IDS_JSON: JSON.stringify(proposalFolderNodeIds),
    DOCUMENT_CLOSURE_INDEPENDENT_FOLDER_ID: acceptanceFolders[8],
    DOCUMENT_DEV_ACCEPTANCE_SCOPE_JSON: JSON.stringify({
      version: 1,
      expiresAt: new Date(now + 60 * 60 * 1000).toISOString(),
      folderIds: [...acceptanceFolders.slice(0, 9)].sort(),
      readOnlyDocumentIds: acceptanceDocuments,
      allowedEmissionCodes: ['DSA', 'DSA-UNIT-AA'],
    }),
    DISPATCH_ALFRESCO_WRITES_ENABLED: 'true',
    ATTENTION_ALFRESCO_WRITES_ENABLED: 'true',
    DOCUMENT_RESPONSE_LINK_WRITES_ENABLED: 'false',
    DOCUMENT_PROPOSAL_WRITES_ENABLED: 'false',
    OFFICIAL_DRAFT_WRITES_ENABLED: 'true',
    OFFICIAL_EMISSION_WRITES_ENABLED: 'false',
    DOCUMENT_CLOSURE_WRITES_ENABLED: 'false',
    ALFRESCO_HIERARCHY_UNIT_WRITES_ENABLED: 'true',
    ALFRESCO_RESPONSE_TIMES_WRITES_ENABLED: 'true',
    ALFRESCO_HIERARCHY_DSA_PILOT_ENABLED: 'true',
    ALFRESCO_RESPONSE_TIMES_SINGLE_INSTANCE_PILOT_ENABLED: 'true',
  }
}
const readyEnvironment = () => ({
  ALFRESCO_TARGET: 'https://institutional.example',
  DOCUMENT_WRITE_PROFILE: 'institutional',
  DISPATCH_PILOT_ENVIRONMENT: 'institutional',
  DOCUMENT_INSTITUTIONAL_WRITES_ENABLED: 'true',
  DOCUMENT_INSTITUTIONAL_WRITER_ACK: acknowledgement,
  DOCUMENT_INSTITUTIONAL_ALFRESCO_TARGET: 'https://institutional.example',
  DOCUMENT_EXTERNAL_WRITERS_FENCED: 'true',
  DISPATCH_PILOT_LEASE_PATH: 'C:\\institutional\\writer.lock',
  DISPATCH_PILOT_ALFRESCO_TARGET: 'https://alfresco-dev.example',
  DISPATCH_PREPROD_ALFRESCO_TARGET: 'https://alfresco-preprod.example',
  ALFRESCO_OFFICE_INBOX_NODE_IDS_JSON: JSON.stringify({
    DSA: { porAtender: 'dsa-received' },
    DTI: { porAtender: 'dti-received' },
  }),
  DISPATCH_ALFRESCO_WRITES_ENABLED: 'true',
  ATTENTION_ALFRESCO_WRITES_ENABLED: 'false',
  DOCUMENT_RESPONSE_LINK_WRITES_ENABLED: 'true',
  DOCUMENT_PROPOSAL_WRITES_ENABLED: 'false',
  OFFICIAL_DRAFT_WRITES_ENABLED: 'true',
  OFFICIAL_EMISSION_WRITES_ENABLED: 'false',
  DIRECTOR_DELIVERY_RETRY_WRITES_ENABLED: 'true',
  DOCUMENT_CLOSURE_WRITES_ENABLED: 'true',
  ALFRESCO_HIERARCHY_UNIT_WRITES_ENABLED: 'true',
  ALFRESCO_RESPONSE_TIMES_WRITES_ENABLED: 'false',
})

test('isolated launcher pins port and disables writes for a shared DEV target', () => {
  const { environment, writerReady } = buildInstitutionalRuntimeEnvironment({
    ...readyEnvironment(),
    ALFRESCO_TARGET: 'https://alfresco-dev.example',
    DISPATCH_ALFRESCO_WRITES_ENABLED: 'true',
    DOCUMENT_WRITE_TRIAL_SCOPE_JSON: '{"documentId":"trial"}',
    PORT: '3000',
  })
  assert.equal(writerReady, false)
  assert.equal(environment.PORT, '3096')
  assert.equal(environment.BIND_ADDRESS, '127.0.0.3')
  assert.equal(environment.DOCUMENT_WRITE_PROFILE, 'institutional')
  assert.equal(environment.DISPATCH_PILOT_ENVIRONMENT, 'institutional')
  assert.equal(environment.DISPATCH_PILOT_LEASE_PATH, 'C:\\institutional\\writer.lock')
  assert.equal(environment.DOCUMENT_WRITE_TRIAL_SCOPE_JSON, '')
  assert.equal(environment.ALFRESCO_USER_INBOX_NODE_IDS_JSON, '{}')
  for (const flag of [
    'DISPATCH_ALFRESCO_WRITES_ENABLED', 'ATTENTION_ALFRESCO_WRITES_ENABLED',
    'DOCUMENT_RESPONSE_LINK_WRITES_ENABLED', 'DOCUMENT_PROPOSAL_WRITES_ENABLED',
    'OFFICIAL_DRAFT_WRITES_ENABLED', 'OFFICIAL_EMISSION_WRITES_ENABLED',
    'DIRECTOR_DELIVERY_RETRY_WRITES_ENABLED',
    'DOCUMENT_CLOSURE_WRITES_ENABLED', 'ALFRESCO_HIERARCHY_UNIT_WRITES_ENABLED',
    'ALFRESCO_RESPONSE_TIMES_WRITES_ENABLED',
  ]) assert.equal(environment[flag], 'false')
})

test('institutional features retain independent switches only after target and writer fencing are configured', () => {
  const source = readyEnvironment()
  assert.equal(institutionalWriterReady(source), true)
  const { environment, writerReady } = buildInstitutionalRuntimeEnvironment(source)
  assert.equal(writerReady, true)
  assert.equal(environment.DISPATCH_ALFRESCO_WRITES_ENABLED, 'true')
  assert.equal(environment.ATTENTION_ALFRESCO_WRITES_ENABLED, 'false')
  assert.equal(environment.DOCUMENT_RESPONSE_LINK_WRITES_ENABLED, 'true')
  assert.equal(environment.OFFICIAL_DRAFT_WRITES_ENABLED, 'true')
  assert.equal(environment.DIRECTOR_DELIVERY_RETRY_WRITES_ENABLED, 'true')
  assert.equal(environment.DOCUMENT_CLOSURE_WRITES_ENABLED, 'false')
})

test('institutional writer preflight rejects trial scope and shared DEV targets', () => {
  const source = readyEnvironment()
  assert.equal(institutionalWriterReady({ ...source, DOCUMENT_WRITE_TRIAL_SCOPE_JSON: '{"documentId":"trial"}' }), false)
  assert.equal(institutionalWriterReady({ ...source, DOCUMENT_INSTITUTIONAL_ALFRESCO_TARGET: 'https://alfresco-dev.example' }), false)
  assert.equal(institutionalWriterReady({ ...source, DOCUMENT_EXTERNAL_WRITERS_FENCED: 'false' }), false)
})

test('DEV acceptance profile requires a bounded, exact folder scope and preserves independent flags', () => {
  const source = devAcceptanceEnvironment()
  assert.equal(devAcceptanceWriterReady(source), true)
  const { environment, writerReady } = buildInstitutionalRuntimeEnvironment(source)
  assert.equal(writerReady, true)
  assert.equal(environment.DOCUMENT_WRITE_PROFILE, 'dev-acceptance')
  assert.equal(environment.DISPATCH_PILOT_ENVIRONMENT, 'dev')
  assert.equal(environment.DOCUMENT_EXTERNAL_WRITERS_FENCED, 'false')
  assert.equal(environment.DISPATCH_ALFRESCO_WRITES_ENABLED, 'true')
  assert.equal(environment.ATTENTION_ALFRESCO_WRITES_ENABLED, 'true')
  assert.equal(environment.OFFICIAL_EMISSION_WRITES_ENABLED, 'false')
  assert.equal(environment.ALFRESCO_HIERARCHY_UNIT_WRITES_ENABLED, 'false')
  assert.equal(environment.ALFRESCO_RESPONSE_TIMES_WRITES_ENABLED, 'false')
  assert.equal(environment.ALFRESCO_HIERARCHY_DSA_PILOT_ENABLED, 'false')
  assert.equal(environment.ALFRESCO_RESPONSE_TIMES_SINGLE_INSTANCE_PILOT_ENABLED, 'false')
  assert.equal(environment.DOCUMENT_DEV_ACCEPTANCE_SCOPE_JSON, source.DOCUMENT_DEV_ACCEPTANCE_SCOPE_JSON)

  assert.equal(devAcceptanceWriterReady(source), true)
  assert.equal(devAcceptanceWriterReady({
    ...source,
    DOCUMENT_DEV_ACCEPTANCE_SCOPE_JSON: JSON.stringify({
      ...JSON.parse(source.DOCUMENT_DEV_ACCEPTANCE_SCOPE_JSON),
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    }),
  }), false)
  assert.equal(devAcceptanceWriterReady({
    ...source,
    DOCUMENT_DEV_ACCEPTANCE_SCOPE_JSON: JSON.stringify({
      ...JSON.parse(source.DOCUMENT_DEV_ACCEPTANCE_SCOPE_JSON),
      folderIds: acceptanceFolders.slice(1).sort(),
    }),
  }), false)
})

test('DEV acceptance permits non-numbering writes without an approved emission series', () => {
  const source = devAcceptanceEnvironment()
  source.DOCUMENT_DEV_ACCEPTANCE_SCOPE_JSON = JSON.stringify({
    ...JSON.parse(source.DOCUMENT_DEV_ACCEPTANCE_SCOPE_JSON),
    allowedEmissionCodes: [],
  })
  assert.equal(devAcceptanceWriterReady(source), true)
  const { environment, writerReady } = buildInstitutionalRuntimeEnvironment(source)
  assert.equal(writerReady, true)
  assert.equal(environment.DISPATCH_ALFRESCO_WRITES_ENABLED, 'true')
  assert.equal(environment.ATTENTION_ALFRESCO_WRITES_ENABLED, 'true')
  assert.equal(environment.OFFICIAL_DRAFT_WRITES_ENABLED, 'true')
  assert.equal(environment.OFFICIAL_EMISSION_WRITES_ENABLED, 'false')
})

test('DEV acceptance cannot enable official emission without an approved series code', () => {
  const source = devAcceptanceEnvironment()
  source.DOCUMENT_DEV_ACCEPTANCE_SCOPE_JSON = JSON.stringify({
    ...JSON.parse(source.DOCUMENT_DEV_ACCEPTANCE_SCOPE_JSON),
    allowedEmissionCodes: [],
  })
  source.OFFICIAL_EMISSION_WRITES_ENABLED = 'true'
  assert.equal(devAcceptanceWriterReady(source), true)
  const { environment, writerReady } = buildInstitutionalRuntimeEnvironment(source)
  assert.equal(writerReady, true)
  assert.equal(environment.DISPATCH_ALFRESCO_WRITES_ENABLED, 'true')
  assert.equal(environment.ATTENTION_ALFRESCO_WRITES_ENABLED, 'true')
  assert.equal(environment.OFFICIAL_EMISSION_WRITES_ENABLED, 'false')
})

test('POST, PUT, PATCH and DELETE reach Express route matching without a global 405 gate', async t => {
  const source = {
    SESSION_SECRET: 'test-session-secret',
    ALFRESCO_TARGET: 'https://isolated-launcher.invalid',
    ALFRESCO_BASIC_AUTH_ENABLED: 'false',
    KEYCLOAK_ISSUER: 'https://keycloak.invalid',
    KEYCLOAK_CLIENT_ID: 'fixture-client',
    KEYCLOAK_REDIRECT_URI: 'http://localhost/callback',
    ALFRESCO_GROUP_MAPPINGS_JSON: JSON.stringify({
      dependencies: { DSA: 'GROUP_DSA', DTI: 'GROUP_DTI' },
      functions: { direccion: 'GROUP_DIRECTORS', 'jefe-unidad': 'GROUP_HEADS', especialista: 'GROUP_SPECIALISTS' },
    }),
    ...readyEnvironment(),
    ALFRESCO_TARGET: 'https://isolated-launcher.invalid',
    DISPATCH_ALFRESCO_WRITES_ENABLED: 'false',
    ATTENTION_ALFRESCO_WRITES_ENABLED: 'false',
    DOCUMENT_RESPONSE_LINK_WRITES_ENABLED: 'false',
    DOCUMENT_PROPOSAL_WRITES_ENABLED: 'false',
    DOCUMENT_WRITE_TRIAL_SCOPE_JSON: '',
  }
  const { server } = await startInstitutionalBackend({
    privateEnvironment: source,
    port: 0,
    bindAddress: '127.0.0.1',
    alfrescoTarget: 'https://isolated-launcher.invalid',
  })
  t.after(() => new Promise(resolve => server.close(resolve)))
  if (!server.listening) await once(server, 'listening')

  const address = server.address()
  const hostname = address.family === 'IPv6' ? `[${address.address}]` : address.address
  const baseUrl = `http://${hostname}:${address.port}`

  for (const [method, pathname] of [
    ['POST', '/api/documents/assignments/attend'],
    ['PUT', '/api/settings/response-times'],
    ['PATCH', '/api/hierarchy/units/fixture-unit'],
  ]) {
    const response = await fetch(`${baseUrl}${pathname}`, {
      method,
    })

    assert.equal(
      response.status,
      401,
      `${method} ${pathname} must reach requireSession`
    )

    assert.deepEqual(
      await response.json(),
      { error: 'SESSION_REQUIRED' }
    )
  }

  const deletion = await fetch(`${baseUrl}/api/documents/dispatch`, {
    method: 'DELETE',
  })

  assert.equal(
    deletion.status,
    404,
    'unimplemented DELETE must fall through to Express, not a launcher 405'
  )
})
