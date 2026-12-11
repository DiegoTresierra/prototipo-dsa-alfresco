import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { sha256, stableJson } from './emissionReconciliation.js'
import { createOfficialNumberingIntent } from './officialNumberingIntent.js'

const target = 'https://numbering.invalid'
const scope = { documentCode: 'DTI', documentType: 'OFICIO', cycle: 2026 }
const request = { ...scope, number: 8, requestKey: 'first', documentId: 'pdf-8' }
const payload = { requestKey: request.requestKey, context: { actorId: 'director', hash: 'a'.repeat(64) } }

async function setup(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'numbering-journal-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  return path.join(directory, 'official.lock')
}

test('pending and confirmed requests survive reopening and prevent issuing again across a cycle change', async t => {
  const lease = await setup(t)
  await createOfficialNumberingIntent(target, lease).begin(scope, payload, request)
  const reopened = createOfficialNumberingIntent(target, lease)
  await assert.rejects(reopened.assertAttempt(request.requestKey, payload.context), /NUMBERING_RESULT_UNCERTAIN/)
  await assert.rejects(reopened.check(scope, { ...payload, requestKey: 'new' }), /NUMBERING_RESULT_UNCERTAIN/)
  assert.equal(await reopened.check({ ...scope, cycle: 2027 }, { ...payload, requestKey: 'new' }), false)
  await reopened.confirm(scope, payload, request)
  const confirmed = createOfficialNumberingIntent(target, lease)
  await confirmed.assertAttempt(request.requestKey, payload.context, request.documentId)
  await assert.rejects(confirmed.assertCoverage(scope, []), /NUMBERING_COVERAGE_NOT_VERIFIED/)
  await confirmed.assertCoverage(scope, [request])
  await confirmed.assertCoverage({ ...scope, cycle: 2027 }, [])
  await assert.rejects(confirmed.assertAttempt(request.requestKey, payload.context), /NUMBERING_RESULT_UNCERTAIN/)
  await assert.rejects(confirmed.assertAttempt(request.requestKey, payload.context, 'other'), /NUMBERING_RETRY_CONFLICT/)
})

test('legacy markers are kept after a matching receipt and migration holds only fence matching series', async t => {
  const lease = await setup(t)
  const directory = lease + '.pending-numbering'
  await fs.mkdir(directory)
  const file = path.join(directory, sha256(stableJson([target, scope.documentType, scope.documentCode, scope.cycle])))
  const original = sha256(stableJson([scope.documentType, scope.documentCode, scope.cycle,
    request.number, request.requestKey, payload.context.actorId, payload.context.hash]))
  await fs.writeFile(file, original)
  const journal = createOfficialNumberingIntent(target, lease, [{ ...scope, documentType: 'INFORME' }])
  await assert.rejects(journal.check(scope, payload), /NUMBERING_RESULT_UNCERTAIN/)
  await assert.rejects(journal.check({ ...scope, documentType: 'INFORME' }, payload), /OFFICIAL_LEGACY_NUMBERING_RECONCILIATION_REQUIRED/)
  assert.equal(await journal.check({ ...scope, documentType: 'CARTA' }, payload), false)
  await journal.confirm(scope, payload, request)
  assert.equal(await fs.readFile(file, 'utf8'), original)
})
