import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { acquirePilotLease } from './dispatchPilot.js'
import { createAlfrescoDispatchRepository } from './alfrescoDispatchRepository.js'
import { documentTrialHttpGate, documentTrialTransport, parseDocumentWriteTrial } from './documentWriteTrial.js'
import { actor, attentionFixture, originalId, responseId } from './testFixtures/attention.js'

const unit = { id: '00000000-0000-4000-8000-000000000099', name: 'Unidad sintética', dependency: 'dsa' }
const scope = () => JSON.stringify({ documentId: originalId, unitId: unit.id, directorId: 'director',
  headId: 'head', specialistId: 'staff', expiresAt: new Date(Date.now() + 60_000).toISOString() })
const head = { id: 'head', functionalRole: 'jefe-unidad', dependency: 'dsa', unit }
const specialist = { id: 'staff', functionalRole: 'especialista', dependency: 'dsa', unit }

function trialFixture(t) {
  const f = attentionFixture()
  const settings = f.settings
  settings.documentWriteTrial = parseDocumentWriteTrial(scope())
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'document-write-trial-'))
  settings.dispatchPilot.trialExternalWritersPaused = true
  settings.dispatchPilot.leasePath = path.join(temp, 'writer.lock')
  settings.organizationalHierarchyProvider = { resolveSpecialists: async () => ({
    verified: true, source: 'alfresco', unit, members: [{ userId: 'staff' }],
  }) }
  const release = acquirePilotLease(settings)
  t.after(() => { release(); fs.rmdirSync(temp) })
  const transport = documentTrialTransport(settings.documentWriteTrial, settings.alfrescoTarget, f.fetchImpl)
  const repo = createAlfrescoDispatchRepository(settings, transport.read, { trialTransport: transport })
  const director = actor('director', 'direccion')
  const root = { documentId: originalId, requestKey: 'trial-root', senderUserId: 'director', senderDependency: 'dsa',
    senderRole: 'direccion', unitId: unit.id, recipientUserIds: ['head'], originAssignmentId: null,
    instruction: 'Ensayo sintético', priority: 'Normal' }
  const dispatch = (input = root, session = director) =>
    repo.withDocument(input.documentId, () => repo.createDispatch(input, session, { resolveDestination: async () => [head] }))
  const derive = (originAssignmentId) => dispatch({ ...root, unitId: undefined, recipientUserIds: ['staff'],
    recipients: [specialist], requestKey: 'trial-child', originAssignmentId, senderUserId: 'head', senderRole: 'jefe-unidad' },
  actor('head', 'jefe-unidad'))
  const attendInput = (assignmentId) => ({ documentId: originalId, assignmentId, requestKey: 'trial-attend', responseDocumentId: null })
  const attend = (input, session = actor('staff', 'especialista')) => repo.attendAssignment(input, session)
  const puts = () => f.state.calls.filter(call => call.method === 'PUT')
  return { ...f, repo, root, director, dispatch, derive, attend, attendInput, transport, puts }
}

test('the HTTP and outbound restrictions deny unrelated writes, even to the authorized UUID', async (t) => {
  const f = trialFixture(t)
  const trial = f.settings.documentWriteTrial
  const decision = (method, requestPath) => {
    const response = { status: (code) => ({ json: () => code }) }
    return documentTrialHttpGate(trial, { method, path: requestPath }, response, () => 'allowed')
  }
  for (const endpoint of ['/api/documents/assignments/response', '/api/documents/official-emissions', '/api/documents/closure',
    '/api/documents/retry-director-delivery', '/api/hierarchy/units', '/api/settings/response-times',
    '/api/alfresco/api/-default-/public/alfresco/versions/1/nodes/folder/children']) {
    assert.equal(decision('POST', endpoint), 403)
    assert.equal(decision('PUT', endpoint), 403)
  }
  assert.equal(decision('POST', '/api/documents/dispatch'), 'allowed')
  assert.equal(decision('POST', '/api/documents/assignments/attend'), 'allowed')
  const url = f.settings.alfrescoTarget + '/alfresco/api/-default-/public/alfresco/versions/1/nodes/'
  for (const suffix of [originalId, originalId + '/content', responseId]) {
    await assert.rejects(f.transport.read(url + suffix, { method: 'PUT' }), /OUTBOUND_DENIED/)
  }
  const options = { method: 'PUT', body: JSON.stringify({ properties: { 'gd:asignaciones': '{}' }, permissions: {} }) }
  assert.throws(() => f.transport.writeEnvelope(url + originalId, options, 'attend'), /OUTBOUND_DENIED/)
  await assert.rejects(f.repo.linkResponse({ documentId: originalId }, f.director), /OPERATION_DENIED/)
  assert.equal(f.puts().length, 0)
})

test('dispatch and attention can be enabled separately and only the three trial stages can write', async (t) => {
  const f = trialFixture(t)
  f.settings.dispatchPilot.attentionWritesEnabled = false
  const first = await f.dispatch()
  const child = await f.derive(first.recipients[0].id)
  const input = f.attendInput(child.recipients[0].id)
  await assert.rejects(f.attend(input), /ATTENTION_ALFRESCO_WRITES_DISABLED/)
  f.settings.dispatchPilot.writesEnabled = false
  f.settings.dispatchPilot.attentionWritesEnabled = true
  await assert.rejects(f.dispatch(), /DISPATCH_ALFRESCO_WRITES_DISABLED/)
  const baseline = structuredClone(f.nodes.get(originalId))
  const before = f.envelope()
  const result = await f.attend(input)
  assert.equal(result.assignment.status, 'ATENDIDO')
  const after = f.envelope()
  assert.deepEqual(after.dispatches[0], before.dispatches[0])
  assert.deepEqual(after.history.slice(0, -1), before.history)
  assert.deepEqual(after.dispatches[1].recipients[0].deadlineSnapshot, before.dispatches[1].recipients[0].deadlineSnapshot)
  assert.equal(after.history.at(-1).actorUserId, 'staff')
  assert.equal(after.history.at(-1).action, 'ASSIGNMENT_ATTENDED')
  assert.ok(after.history.at(-1).at)
  const afterNode = f.nodes.get(originalId)
  for (const key of ['content', 'permissions', 'aspectNames', 'parentId', 'createdByUser']) assert.deepEqual(afterNode[key], baseline[key])
  assert.equal(afterNode.properties['gd:estado'], baseline.properties['gd:estado'])
  assert.equal(after.revision, 3)
  await f.attend(input)
  assert.equal(f.puts().length, 3)
  assert.deepEqual(f.references, new Map())
})

test('the scoped writer rejects other documents, users, dependencies, units and inactive competence', async (t) => {
  const f = trialFixture(t)
  await assert.rejects(f.dispatch({ ...f.root, documentId: responseId }), /SCOPE_DENIED/)
  await assert.rejects(f.dispatch(f.root, actor('other-head', 'direccion')), /SCOPE_DENIED/)
  await assert.rejects(f.dispatch(f.root, { ...f.director, dependency: 'DTI' }), /SCOPE_DENIED/)
  await assert.rejects(f.dispatch({ ...f.root, unitId: responseId }), /RECIPIENT_DENIED/)
  f.state.revokedActor = 'director'
  await assert.rejects(f.dispatch(), /INSTITUTIONAL_IDENTITY_REJECTED/)
  f.state.revokedActor = null
  f.state.denyActor = true
  await assert.rejects(f.dispatch(), /READ_DENIED/)
  f.state.denyActor = false
  f.settings.organizationalHierarchyProvider.resolveSpecialists = async () => ({ verified: false })
  await assert.rejects(f.dispatch(), /SUPERVISION_NOT_VERIFIED/)
  assert.equal(f.puts().length, 0)
})

test('the shared mutex serializes stages and only the same recorded request is reusable', async (t) => {
  const f = trialFixture(t)
  const [first, duplicate, parallel] = await Promise.allSettled([f.dispatch(), f.dispatch(),
    f.dispatch({ ...f.root, requestKey: 'another-key' })])
  assert.equal(first.value.id, duplicate.value.id)
  assert.match(parallel.reason.message, /REVISION_CONFLICT/)
  const child = await f.derive(first.value.recipients[0].id)
  const input = f.attendInput(child.recipients[0].id)
  await assert.rejects(f.attend({ ...input, assignmentId: first.value.recipients[0].id }), /NOT_OWNED/)
  await assert.rejects(f.attend({ ...input, responseDocumentId: responseId }), /DIRECT_ATTENTION_REQUIRED/)
  const [a, b] = await Promise.all([f.attend(input), f.attend(input)])
  assert.equal(a.assignment.id, b.assignment.id)
  assert.equal(f.puts().length, 3)
})

test('a lost response permits a verified replay but seals new writes in the window', async (t) => {
  const f = trialFixture(t)
  f.state.failAfterCommit = true
  await assert.rejects(f.dispatch(), /OUTCOME_UNKNOWN/)
  const recovered = await f.dispatch()
  assert.equal(recovered.id, f.envelope().dispatches[0].id)
  await assert.rejects(f.derive(recovered.recipients[0].id), /RECONCILIATION_REQUIRED/)
  assert.equal(f.puts().length, 1)
})

test('an indeterminate write without a durable record is never repeated in the same window', async (t) => {
  const f = trialFixture(t)
  f.state.originalPutStatus = 502
  await assert.rejects(f.dispatch(), /OUTCOME_UNKNOWN/)
  f.state.originalPutStatus = 200
  await assert.rejects(f.dispatch(), /RECONCILIATION_REQUIRED/)
  assert.equal(f.puts().length, 1)
})

test('invalid scope fails closed and the common lease excludes an attention-only backend', async (t) => {
  const f = trialFixture(t)
  assert.throws(() => parseDocumentWriteTrial('null'), /CONFIG_INVALID/)
  assert.throws(() => parseDocumentWriteTrial(scope().replace('"headId":"head"', '"headId":"staff"')), /CONFIG_INVALID/)
  const secondary = { ...f.settings, dispatchPilot: { ...f.settings.dispatchPilot, writesEnabled: false } }
  assert.throws(() => acquirePilotLease({ ...secondary, dispatchPilot: { ...secondary.dispatchPilot, trialExternalWritersPaused: false } }), /PREFLIGHT_REQUIRED/)
  assert.throws(() => acquirePilotLease(secondary), /LEASE_UNAVAILABLE/)
})
