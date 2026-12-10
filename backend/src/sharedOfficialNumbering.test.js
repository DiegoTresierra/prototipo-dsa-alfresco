import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createSharedOfficialNumbering } from './sharedOfficialNumbering.js'
import { validatePilotEnvironment } from './dispatchPilot.js'

test('continuous preflight rejects an institutional label for DEV and requires an absolute shared database', () => {
  const target = 'https://dev.invalid'
  const settings = {
    alfrescoTarget: target, dispatchPersistence: 'alfresco', officeInboxNodeIds: { DTI: { emitidos: 'folder' } },
    dispatchPilot: { writeProfile: 'continuous-emission', environment: 'institutional',
      environments: { dev: { expectedTarget: target }, institutional: { expectedTarget: target } } },
    officialEmission: { writesEnabled: true, sharedDatabase: path.resolve('numbering.sqlite'), expectedTarget: target },
    documentWriteAcceptance: { allowedEmissionCodes: new Set(['DTI']), folderIds: new Set(['folder']) },
  }
  assert.throws(() => validatePilotEnvironment(settings, 'emit'), /OFFICIAL_CONTINUOUS_TARGET_INVALID/)
  settings.dispatchPilot.environment = 'dev'
  delete settings.dispatchPilot.environments.institutional
  assert.equal(validatePilotEnvironment(settings, 'emit').environment, 'dev')
  settings.officialEmission.sharedDatabase = 'numbering.sqlite'
  assert.throws(() => validatePilotEnvironment(settings, 'emit'), /OFFICIAL_CONTINUOUS_PREFLIGHT_REQUIRED/)
})

test('separate processes share claims and preserve confirmed requests and numbers across reopening', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'numbering-coordination-'))
  const filename = path.join(directory, 'numbering.sqlite')
  fs.writeFileSync(filename, '')
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const target = 'https://numbering.invalid'
  const store = createSharedOfficialNumbering(target, filename)
  const scope = { documentCode: 'DTI', documentType: 'OFICIO', cycle: 2026 }
  const payload = { context: { actorId: 'director', hash: 'fixture-hash' } }
  const record = { number: 1, requestKey: 'request-1', documentId: 'pdf-1' }
  const uncertainScope = { ...scope, documentType: 'INFORME' }
  const uncertain = { number: 1, requestKey: 'request-lost', documentId: 'pdf-reconciled' }
  try {
    await store.withClaim('sequence', 'test-series', async () => {
      const otherProcess = `
        import { createSharedOfficialNumbering } from ${JSON.stringify(new URL('./sharedOfficialNumbering.js', import.meta.url).href)}
        const store = createSharedOfficialNumbering(process.argv[1], process.argv[2])
        try {
          await store.withClaim('sequence', 'test-series', () => process.exit(8))
        } catch (error) {
          if (error.message !== 'OFFICIAL_NUMBERING_BUSY') throw error
        } finally { store.close() }
      `
      await promisify(execFile)(process.execPath, ['--input-type=module', '-e', otherProcess, target, filename])
      store.begin(scope, payload, record)
      assert.throws(() => store.check(scope, payload), /NUMBERING_RESULT_UNCERTAIN/)
      assert.throws(() => store.begin({ ...scope, cycle: 2027 }, payload, record), /NUMBERING_RESULT_UNCERTAIN/)
      store.confirm(scope, payload, record)
    })
    await store.withClaim('document', 'pdf-1', async () => {
      const another = createSharedOfficialNumbering(target, filename)
      try {
        await assert.rejects(another.withClaim('document', 'pdf-1', () => assert.fail('another writer entered')), /DOCUMENT_WRITE_BUSY/)
        await another.withClaim('document', 'pdf-2', () => {})
      } finally { another.close() }
    })
    store.begin(uncertainScope, payload, uncertain)
  } finally { store.close() }
  const reopened = createSharedOfficialNumbering(target, filename)
  try {
    assert.equal(reopened.maximum(scope), 1)
    assert.doesNotThrow(() => reopened.assertAttempt(record.requestKey, payload.context, record.documentId))
    assert.throws(() => reopened.assertAttempt(record.requestKey, payload.context), /NUMBERING_RESULT_UNCERTAIN/)
    assert.throws(() => reopened.assertAttempt(record.requestKey, payload.context, 'different-pdf'), /NUMBERING_RETRY_CONFLICT/)
    assert.throws(() => reopened.check(uncertainScope, payload), /NUMBERING_RESULT_UNCERTAIN/)
    reopened.confirm(uncertainScope, payload, uncertain)
    assert.equal(reopened.maximum(uncertainScope), 1)
    const rejected = { ...record, number: 2, requestKey: 'rejected' }
    reopened.begin(scope, payload, rejected)
    reopened.abort(scope, payload, rejected)
    assert.equal(reopened.maximum(scope), 1)
    assert.equal(reopened.check(scope, payload), false)
  } finally { reopened.close() }
})
