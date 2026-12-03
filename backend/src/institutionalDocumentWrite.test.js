import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { acquirePilotLease, pilotLeaseIsHeld } from './dispatchPilot.js'
import { createAlfrescoDispatchRepository } from './alfrescoDispatchRepository.js'
import { beginInstitutionalWriteIntent } from './institutionalDocumentWrite.js'
import { documentTrialHttpGate } from './documentWriteTrial.js'
import { actor, attentionFixture, originalId, responseId } from './testFixtures/attention.js'

test('institutional mode does not apply the temporary trial method gate', () => {
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const result = documentTrialHttpGate(null, { method, path: '/api/institutional-operation' }, {
      status: () => ({ json: () => 'blocked' }),
    }, () => 'allowed')
    assert.equal(result, 'allowed')
  }
})

test('DEV acceptance scope keeps inventoried legacy documents read-only', async () => {
  const settings = {
    alfrescoTarget: 'https://dev.invalid',
    dispatchPilot: { writeProfile: 'dev-acceptance' },
    documentWriteAcceptance: { readOnlyDocumentIds: new Set([originalId]) },
  }
  await assert.rejects(
    beginInstitutionalWriteIntent(settings, originalId, { status: 'changed' }),
    /DOCUMENT_DEV_ACCEPTANCE_LEGACY_READ_ONLY/,
  )
})

async function institutionalFixture(t, options = {}) {
  const f = attentionFixture()
  const dispatch = await f.seed()
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-institutional-write-'))
  const leasePath = path.join(directory, 'writer.lock')
  const folderIds = Object.values(f.settings.officeInboxNodeIds).flatMap(folders => Object.values(folders))
  f.settings.documentWriteAcceptance = {
    expiry: Date.now() + 60_000,
    folderIds: new Set(folderIds),
    readOnlyDocumentIds: new Set(),
  }
  Object.assign(f.settings.dispatchPilot, { writeProfile: 'dev-acceptance', externalWritersFenced: true,
    writesEnabled: false, attentionWritesEnabled: true, leasePath, ...options })
  let release
  const start = () => {
    release?.()
    release = acquirePilotLease(f.settings)
    return createAlfrescoDispatchRepository(f.settings, f.fetchImpl)
  }
  t.after(() => { release?.(); fs.rmSync(directory, { recursive: true, force: true }) })
  const staff = actor('staff', 'especialista')
  const input = { documentId: originalId, assignmentId: dispatch.recipients.find(recipient => recipient.userId === 'staff').id,
    requestKey: 'institutional-attention', responseDocumentId: null }
  return { ...f, start, staff, input, leasePath }
}

test('institutional attention works without dispatch or a trial UUID and only affects its owner', async t => {
  const f = await institutionalFixture(t)
  const repo = f.start()
  await assert.rejects(repo.attendAssignment(f.input, actor('head', 'jefe-unidad')), /ATTENTION_ASSIGNMENT_NOT_OWNED/)
  const result = await repo.attendAssignment(f.input, f.staff)
  assert.equal(result.assignment.status, 'ATENDIDO')
  assert.equal(result.summary.pending, 1)
  assert.equal(f.envelope().history.filter(event => event.action === 'ASSIGNMENT_ATTENDED').length, 1)
  assert.equal(f.nodes.get(originalId).properties['gd:estado'], 'unchanged')
  assert.deepEqual(fs.readdirSync(f.leasePath + '.pending-documents'), [])
})

test('a durable document marker prevents a different attention after an uncertain PUT and restart', async t => {
  const f = await institutionalFixture(t)
  const repo = f.start()
  f.state.originalPutStatus = 502
  await assert.rejects(repo.attendAssignment(f.input, f.staff))
  assert.equal(fs.readdirSync(f.leasePath + '.pending-documents').length, 1)
  const resumed = f.start()
  f.state.originalPutStatus = 200
  await assert.rejects(resumed.attendAssignment({ ...f.input, requestKey: 'new-key' }, f.staff), /RECONCILIATION_REQUIRED/)
  await assert.rejects(resumed.attendAssignment(f.input, f.staff), /RECONCILIATION_REQUIRED/)
  assert.equal(f.envelope().history.filter(event => event.action === 'ASSIGNMENT_ATTENDED').length, 0)
})

test('restart reconciles the same attention when Alfresco has the exact committed envelope', async t => {
  const f = await institutionalFixture(t)
  const repo = f.start()
  f.state.failAfterCommit = true
  await assert.rejects(repo.attendAssignment(f.input, f.staff), /OUTCOME_UNKNOWN/)
  const resumed = f.start()
  const confirmed = await resumed.reconcileAttention(f.input, f.staff)
  assert.equal(confirmed.outcome, 'CONFIRMED')
  assert.equal(confirmed.assignment.status, 'ATENDIDO')
  assert.deepEqual(await resumed.reconcileAttention({ ...f.input, requestKey: 'other-key' }, f.staff), { outcome: 'INDETERMINATE' })
  await assert.rejects(resumed.reconcileAttention(f.input, actor('head', 'jefe-unidad')), /ATTENTION_ASSIGNMENT_NOT_OWNED/)
  await assert.rejects(resumed.reconcileAttention({ ...f.input, responseDocumentId: responseId }, f.staff), /DISPATCH_REQUEST_CONFLICT/)
  assert.equal((await resumed.attendAssignment(f.input, f.staff)).assignment.status, 'ATENDIDO')
  assert.equal(f.envelope().history.filter(event => event.action === 'ASSIGNMENT_ATTENDED').length, 1)
  assert.deepEqual(fs.readdirSync(f.leasePath + '.pending-documents'), [])
})

test('response linking uses a separate lease and switch with dispatch and attention both off', async t => {
  const f = await institutionalFixture(t, { attentionWritesEnabled: false, responseLinkWritesEnabled: true })
  const repo = f.start()
  f.addResponse()
  const response = await repo.linkResponse({ documentId: originalId, assignmentId: null,
    requestKey: 'institutional-response', responseDocumentId: responseId }, actor('director', 'direccion'))
  assert.equal(response.summary.pending, 2)
  assert.equal(f.envelope().responses[0].documentId, responseId)
  assert.ok(f.references.get(responseId).has(originalId))
  await assert.rejects(repo.attendAssignment(f.input, f.staff), /ATTENTION_ALFRESCO_WRITES_DISABLED/)
})

test('DEV acceptance holds one local writer lease without claiming global fencing', async t => {
  const f = await institutionalFixture(t, { externalWritersFenced: false })
  f.start()
  assert.equal(pilotLeaseIsHeld(f.settings), true)
  assert.equal(f.settings.dispatchPilot.externalWritersFenced, false)
})
