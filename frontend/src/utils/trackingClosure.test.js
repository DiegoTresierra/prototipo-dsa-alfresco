import test from 'node:test'
import assert from 'node:assert/strict'
import { trackingClosure } from './trackingClosure.js'

const historical = { dependency: 'DSA', at: '2026-12-16T15:07:52.076Z', actorUserId: 'director' }
const document = { id: 'original', closedInterventions: [historical] }
const assignments = [{ dependency: 'dsa', status: 'ATENDIDO' }]

test('uses a filed historical record when the exact lookup is unavailable', () => {
  const state = trackingClosure(document, assignments)
  assert.equal(state.closed, true)
  assert.deepEqual(state.finalClosure, historical)
})

test('a local closure cannot certify another dependency or override an active assignment', () => {
  const state = trackingClosure(document, assignments, {
    trackingScope: { dependencies: ['dsa', 'dti'], activeDependencies: ['dti'] },
  })
  assert.equal(state.closed, false)
  assert.equal(state.inProcess, true)
  assert.equal(state.finalClosure, null)
})

test('a recorded destination prevents global closure even before its first assignment', () => {
  const state = trackingClosure({ ...document, recipientDependencyId: 'DTI' }, assignments)
  assert.equal(state.closed, false)
  assert.equal(state.finalClosure, null)
})

test('uses a receipt bound to the exact original and rejects a different document', () => {
  const receipt = { ...historical, dependency: 'dsa', documentId: document.id, schemaVersion: 2,
    executionMode: 'ALFRESCO', operationId: 'operation', processId: 'process' }
  const result = { evaluation: { scope: { dependency: 'dsa' } }, closed: true, closureReceipt: receipt,
    closedAt: receipt.at, closedBy: receipt.actorUserId, closureProcessId: receipt.processId }
  assert.deepEqual(trackingClosure({ id: document.id }, assignments, result).finalClosure, receipt)
  assert.equal(trackingClosure({ id: 'other' }, assignments, result).closed, false)
})

test('an explicit uncertainty takes precedence over historical closure', () => {
  const state = trackingClosure(document, assignments, { closed: false, uncertain: true })
  assert.equal(state.closed, false)
  assert.equal(state.finalClosure, null)
})
