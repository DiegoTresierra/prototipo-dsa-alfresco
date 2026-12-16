import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { institutionalAcknowledgements as ack } from './institutionalPolicy.js'
import { validatePilotEnvironment } from './dispatchPilot.js'
import { adminGeneralPilotConfigurationReady } from './adminGeneralPilot.js'

test('institutional continuous operation requires a distinct approved target, fencing and separate administration lease', () => {
  const expectedTarget = 'https://institution.invalid'
  const root = path.resolve('fixture')
  const env = { ADMIN_GENERAL_SHARED_LOCK_ROOT: root }
  const institutional = { enabled: true, expectedTarget, acknowledgement: ack.documents }
  const settings = {
    alfrescoTarget: expectedTarget, dispatchPersistence: 'alfresco',
    officeInboxNodeIds: { ALT: { emitidos: 'folder' } },
    documentWriteAcceptance: { folderIds: new Set(['folder']), allowedEmissionCodes: new Set(['ALT']) },
    officialEmission: { writesEnabled: true, acknowledgement: ack.emission, expectedTarget },
    dispatchPilot: { environment: 'institutional', writeProfile: 'continuous-emission', leasePath: path.join(root, 'dispatch'),
      externalWritersFenced: true, environments: { institutional } },
    adminGeneral: { writesEnabled: true, pilotUserId: 'fixture', administratorsGroupId: 'GROUP_ADMIN',
      expectedTarget, acknowledgement: ack.administration, noExternalWritersConfirmed: true, leasePath: path.join(root, 'admin'),
      officesContainerNodeId: 'aaaa1111-1111-4111-8111-111111111111', auditContainerNodeId: 'bbbb2222-2222-4222-8222-222222222222' },
  }
  const ready = () => adminGeneralPilotConfigurationReady(settings, env)
  const emit = () => validatePilotEnvironment(settings, 'emit')
  assert.equal(ready(), true)
  assert.equal(emit().environment, 'institutional')
  for (const patch of [{ externalWritersFenced: false }, { environments: { institutional, dev: { expectedTarget } } },
    { environments: { institutional: { ...institutional, acknowledgement: 'dev' } } }]) {
    const original = settings.dispatchPilot
    settings.dispatchPilot = { ...original, ...patch }
    assert.equal(ready(), false)
    assert.throws(emit, /DOCUMENT_INSTITUTIONAL_WRITER_NOT_READY/)
    settings.dispatchPilot = original
  }
  settings.adminGeneral.leasePath = settings.dispatchPilot.leasePath
  assert.equal(ready(), false)
  settings.officialEmission.acknowledgement = ''
  assert.throws(emit, /OFFICIAL_ENVIRONMENT_CONFIRMATION_REQUIRED/)
})
