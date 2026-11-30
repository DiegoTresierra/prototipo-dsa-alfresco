import test from 'node:test'
import assert from 'node:assert/strict'
import { closureIntentHash, closureOperationId, closureProcessId } from './ordinaryClosureContract.js'
import { classifyReceivedAssignment } from './receivedAssignmentState.js'

const node = { id: 'fixture-pdf', nodeType: 'cm:content', aspectNames: [], properties: {} }
const empty = { documentId: node.id, revision: 0, dispatches: [], history: [] }
const classify = (pdf = node, envelope = empty, receiptVerified = true) => classifyReceivedAssignment(pdf, envelope, 'dsa', receiptVerified)
const records = (...statuses) => ({ ...empty, dispatches: [{ senderDependency: 'dsa', recipients: statuses.map(status => ({ dependency: 'dsa', status })) }] })

test('classifies the local encargo without treating attended or cancelled history as unassigned', () => {
  assert.equal(classify(), 'UNASSIGNED')
  assert.equal(classify(node, records('ASIGNADO')), 'ACTIVE')
  assert.equal(classify(node, records('ATENDIDO', 'DESPACHADO')), 'ACTIVE')
  assert.equal(classify(node, records('ATENDIDO', 'ATENDIDO')), 'HISTORY')
  assert.equal(classify(node, records('ANULADO')), 'HISTORY')
  assert.equal(classify(node, { ...empty, dispatches: [{ senderDependency: 'dti', recipients: [{ dependency: 'dti', status: 'ASIGNADO' }] }] }), 'UNASSIGNED')
})

test('missing actor evidence, incompatible metadata and legacy projections cannot prove unassigned', () => {
  assert.equal(classify(node, null), 'UNVERIFIABLE')
  assert.equal(classify(node, empty, false), 'UNVERIFIABLE')
  assert.equal(classify({ ...node, properties: undefined }), 'UNVERIFIABLE')
  assert.equal(classify({ ...node, aspectNames: ['gd:tramite'] }), 'UNVERIFIABLE')
  assert.equal(classify({ ...node, properties: { 'gd:responsableActual': 'fixture-old' } }), 'UNVERIFIABLE')
  assert.equal(classify({ ...node, properties: { 'gd:estado': 'ESTADO_HISTORICO' } }), 'UNVERIFIABLE')
})

test('formal local closure is excluded and an uncertain closure is not classified as unassigned', () => {
  const { documentId } = empty
  const authority = { userId: 'fixture-direction', functionalRole: 'direccion', dependency: 'dsa', reference: 'fixture', groupIds: ['fixture-group'] }
  const id = closureOperationId(documentId, authority.userId, 'fixture-close')
  const processId = closureProcessId(documentId, 'dsa')
  const at = '2026-11-30T10:00:00.000Z'
  const operation = { schemaVersion: 2, executionMode: 'ALFRESCO', id, processId, documentId, dependency: 'dsa',
    actorUserId: authority.userId, requestKey: 'fixture-close', reason: 'Test closure', expectedEnvelopeRevision: 0,
    phase: 'COMMITTED', at, sourceHash: 'a'.repeat(64), evaluationHash: 'b'.repeat(64) }
  operation.payloadHash = closureIntentHash(operation)
  const process = { schemaVersion: 2, executionMode: 'ALFRESCO', id: processId, documentId, dependency: 'dsa',
    state: 'CERRADA', authority, at, reason: operation.reason, sourceEnvelopeRevision: 0, committedEnvelopeRevision: 2,
    evidence: { sourceHash: operation.sourceHash, evaluationHash: operation.evaluationHash, assignmentIds: [] },
    events: [{ id: id + '-closed', operationId: id, action: 'CLOSE_INTERVENTION', actorUserId: authority.userId, at,
      requestKey: operation.requestKey, payloadHash: operation.payloadHash }] }
  assert.equal(classify(node, { ...empty, revision: 2, closureProcesses: [process], closureOperations: [operation] }), 'CLOSED')
  assert.equal(classify(node, { ...empty, revision: 1, closureProcesses: [], closureOperations: [{ ...operation, phase: 'PREPARED' }] }), 'UNVERIFIABLE')
})
