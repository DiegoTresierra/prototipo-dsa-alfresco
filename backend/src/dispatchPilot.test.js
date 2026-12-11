import { spawnSync } from 'node:child_process'
import test from 'node:test'
import assert from 'node:assert/strict'
import { acquirePilotLease, closureSettingsForLease, dispatchWritesAvailable, pilotAcknowledgements, pilotLeaseIsHeld, validatePilotEnvironment } from './dispatchPilot.js'
import { dispatchPilotSettings } from './config.js'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

const devTarget = 'https://dev.invalid'
const preprodTarget = 'https://preprod.invalid'
function settings() {
  return { alfrescoTarget: devTarget, officeInboxNodeIds: { DSA: { porAtender: 'existing-dsa-folder' } },
    dispatchPilot: { writesEnabled: true, environment: 'dev', environments: {
      dev: { enabled: true, acknowledgement: pilotAcknowledgements.dev, expectedTarget: devTarget },
      preprod: { enabled: false, acknowledgement: '', expectedTarget: '' },
    } } }
}

test('configuration defaults to disabled writes; obsolete UUID and test-folder environment variables are never read', () => {
  const pilot = dispatchPilotSettings({ DISPATCH_PILOT_TEST_FOLDER_IDS_JSON: 'invalid JSON ignored', DISPATCH_PILOT_DOCUMENT_IDS_JSON: 'invalid JSON ignored' })
  assert.equal(pilot.writesEnabled, false)
  assert.equal(pilot.environment, '')
  assert.equal(pilot.environments.preprod.enabled, false)
  assert.equal(pilot.testFolderIds, undefined)
  assert.equal(pilot.documentIds, undefined)
  const fromEnvironment = dispatchPilotSettings({
    DISPATCH_ALFRESCO_WRITES_ENABLED: 'true', DISPATCH_PILOT_ENVIRONMENT: 'dev',
    DISPATCH_PILOT_ACK: pilotAcknowledgements.dev, DISPATCH_PILOT_ALFRESCO_TARGET: devTarget,
  })
  assert.equal(validatePilotEnvironment({ ...settings(), dispatchPilot: fromEnvironment }).environment, 'dev')
  assert.equal(fromEnvironment.environments.preprod.enabled, false)
})

test('DEV requires enabled writes, explicit institutional acknowledgement, selected environment and exact destination', () => {
  const config = settings()
  assert.deepEqual(validatePilotEnvironment(config), { environment: 'dev', alfrescoTarget: devTarget,
    institutionalFolders: { DSA: ['existing-dsa-folder'] } })
  for (const modify of [
    (value) => { value.dispatchPilot.writesEnabled = false },
    (value) => { value.dispatchPilot.environment = '' },
    (value) => { value.dispatchPilot.environment = 'production' },
    (value) => { value.dispatchPilot.environments.dev.acknowledgement = '' },
    (value) => { value.dispatchPilot.environments.dev.acknowledgement = 'single-instance-exclusive-writer-dev-test-documents' },
    (value) => { value.alfrescoTarget = preprodTarget },
  ]) {
    const invalid = settings()
    modify(invalid)
    assert.throws(() => validatePilotEnvironment(invalid), /DISPATCH_ALFRESCO_WRITES_DISABLED|DISPATCH_PILOT_ENVIRONMENT_REQUIRED/)
  }
})

test('preproduction has independent enable, acknowledgement and destination; DEV settings never authorize it', () => {
  const config = settings()
  config.dispatchPilot.environment = 'preprod'
  config.alfrescoTarget = preprodTarget
  assert.throws(() => validatePilotEnvironment(config), /DISPATCH_PILOT_ENVIRONMENT_REQUIRED/)
  const profile = config.dispatchPilot.environments.preprod
  profile.expectedTarget = preprodTarget
  profile.acknowledgement = pilotAcknowledgements.preprod
  assert.throws(() => validatePilotEnvironment(config), /DISPATCH_PILOT_ENVIRONMENT_REQUIRED/)
  profile.enabled = true
  assert.equal(validatePilotEnvironment(config).environment, 'preprod')
  profile.acknowledgement = pilotAcknowledgements.dev
  assert.throws(() => validatePilotEnvironment(config), /DISPATCH_PILOT_ENVIRONMENT_REQUIRED/)
  profile.acknowledgement = pilotAcknowledgements.preprod
  config.alfrescoTarget = devTarget
  profile.expectedTarget = devTarget
  assert.throws(() => validatePilotEnvironment(config), /DISPATCH_PILOT_ENVIRONMENT_REQUIRED/)
  config.alfrescoTarget = 'https://DEV.invalid:443'
  profile.expectedTarget = config.alfrescoTarget
  assert.throws(() => validatePilotEnvironment(config), /DISPATCH_PILOT_ENVIRONMENT_REQUIRED/, 'case/default port cannot disguise the DEV repository as preproduction')
})

test('institutional folders are mandatory, but no test folder or document UUID registry is needed', () => {
  const config = settings()
  assert.ok(validatePilotEnvironment(config))
  config.dispatchPilot.testFolderIds = 'obsolete and deliberately invalid'
  config.dispatchPilot.documentIds = 'obsolete and deliberately invalid'
  assert.ok(validatePilotEnvironment(config), 'obsolete fields are not dependencies')
  config.officeInboxNodeIds = {}
  assert.throws(() => validatePilotEnvironment(config), /DISPATCH_INSTITUTIONAL_SCOPE_REQUIRED/)
})

test('insecure URLs and accidental target changes are rejected before any lease or PUT', () => {
  for (const target of ['http://dev.invalid', 'https://user:secret@dev.invalid', 'https://dev.invalid/?credential=secret', 'https://dev.invalid/other', 'invalid']) {
    const config = settings()
    config.alfrescoTarget = target
    config.dispatchPilot.environments.dev.expectedTarget = target
    assert.throws(() => validatePilotEnvironment(config), /DISPATCH_PILOT_ENVIRONMENT_REQUIRED/)
  }
})

test('institutional destination is explicit and cannot resolve to the configured DEV origin', () => {
  const config = settings()
  config.alfrescoTarget = 'https://institutional.invalid'
  Object.assign(config.dispatchPilot, { environment: 'institutional', writeProfile: 'institutional',
    externalWritersFenced: true, leasePath: process.cwd() + '/institutional-fixture.lock' })
  config.dispatchPilot.environments.institutional = {
    enabled: true, expectedTarget: config.alfrescoTarget, acknowledgement: pilotAcknowledgements.institutional,
  }
  assert.equal(validatePilotEnvironment(config).environment, 'institutional')
  config.alfrescoTarget = devTarget
  config.dispatchPilot.environments.institutional.expectedTarget = devTarget
  assert.throws(() => validatePilotEnvironment(config), /DISPATCH_PILOT_ENVIRONMENT_REQUIRED/)
})

test('DEV acceptance requires its exact mapped folders, active expiry and scoped profile', () => {
  const folderIds = Array.from({ length: 5 }, (_, index) =>
    `20000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`)
  const config = {
    alfrescoTarget: devTarget,
    officeInboxNodeIds: {
      DSA: { porAtender: folderIds[0], emitidos: folderIds[1] },
      DTI: { porAtender: folderIds[2] },
    },
    proposalFolderNodeIds: { DSA: folderIds[3] },
    officialEmission: { draftFolders: { DSA: folderIds[4] } },
    documentClosure: { independentFolderId: '' },
    documentWriteAcceptance: {
      expiry: Date.now() + 60_000,
      folderIds: new Set(folderIds),
      readOnlyDocumentIds: new Set(['20000000-0000-4000-8000-000000000006']),
    },
    dispatchPilot: {
      writesEnabled: true,
      environment: 'dev',
      writeProfile: 'dev-acceptance',
      externalWritersFenced: false,
      leasePath: 'C:\\institutional\\acceptance.lock',
      environments: {
        dev: { enabled: true, acknowledgement: pilotAcknowledgements.dev, expectedTarget: devTarget },
        preprod: { enabled: false, acknowledgement: '', expectedTarget: '' },
      },
    },
  }
  const scope = validatePilotEnvironment(config)
  assert.equal(scope.environment, 'dev')
  assert.equal(scope.writerScope.globallyFenced, false)

  config.officeInboxNodeIds.DTI.emitidos = '20000000-0000-4000-8000-000000000006'
  assert.throws(() => validatePilotEnvironment(config), /DOCUMENT_DEV_ACCEPTANCE_PREFLIGHT_REQUIRED/)
  delete config.officeInboxNodeIds.DTI.emitidos
  config.dispatchPilot.writeProfile = 'institutional'
  config.dispatchPilot.externalWritersFenced = true
  assert.throws(() => validatePilotEnvironment(config), /DOCUMENT_DEV_ACCEPTANCE_PROFILE_REQUIRED/)
})

test('closure can acquire the shared document lease with dispatch independently disabled', () => {
  const config = settings()
  config.dispatchPersistence = 'alfresco'
  config.dispatchPilot.leasePath = path.join(os.tmpdir(), `closure-writer-${randomUUID()}.lock`)
  assert.equal(dispatchWritesAvailable(config), false, 'a dispatch flag alone never authorizes writes without the shared lease')
  config.dispatchPilot.writesEnabled = false
  config.documentClosure = { writesEnabled: true }
  const release = acquirePilotLease(config)
  try {
    assert.equal(pilotLeaseIsHeld(config), true)
    assert.equal(dispatchWritesAvailable(config), false, 'a closure-only lease does not authorize dispatch')
    config.dispatchPilot.writesEnabled = true
    assert.equal(dispatchWritesAvailable(config), true)
  } finally {
    release()
  }
  assert.equal(dispatchWritesAvailable(config), false, 'release immediately removes write readiness')
})

test('closure writes are read-only when the shared dispatch lease is unavailable', () => {
  const config = { documentClosure: { writesEnabled: true, independentFolderId: 'configured' }, other: 'preserved' }
  const gated = closureSettingsForLease(config, false)
  assert.equal(gated.documentClosure.writesEnabled, false)
  assert.equal(gated.documentClosure.independentFolderId, 'configured')
  assert.equal(gated.other, 'preserved')
  assert.equal(config.documentClosure.writesEnabled, true)
  assert.equal(closureSettingsForLease(config, true), config)
})

test('continuous emission alone holds the exclusive lease against a second process', () => {
  const config = settings()
  config.dispatchPersistence = 'alfresco'
  config.dispatchPilot.writeProfile = 'continuous-emission'
  config.dispatchPilot.writesEnabled = false
  config.dispatchPilot.leasePath = path.join(os.tmpdir(), `continuous-writer-${randomUUID()}.lock`)
  config.documentWriteAcceptance = { folderIds: new Set(['existing-dsa-folder']), allowedEmissionCodes: new Set(['DSA']) }
  config.officialEmission = { writesEnabled: true, expectedTarget: devTarget }
  const child = `
    import { acquirePilotLease } from ${JSON.stringify(new URL('./dispatchPilot.js', import.meta.url).href)}
    const config = JSON.parse(process.argv[1])
    config.documentWriteAcceptance = { folderIds: new Set(['existing-dsa-folder']), allowedEmissionCodes: new Set(['DSA']) }
    try { acquirePilotLease(config)(); console.log('ACQUIRED') }
    catch (error) { console.log(error.message) }
  `
  const run = () => {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', child, JSON.stringify(config)], {
      encoding: 'utf8', timeout: 15000,
    })
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stderr)
    return result.stdout.trim().split('\n').at(-1).trim()
  }
  const release = acquirePilotLease(config)
  try {
    assert.equal(pilotLeaseIsHeld(config), true)
    assert.equal(run(), 'DISPATCH_PILOT_LEASE_UNAVAILABLE')
  } finally { release() }
  assert.equal(run(), 'ACQUIRED')
})
