import test from 'node:test'
import assert from 'node:assert/strict'
import { buildDirectorWorkload } from './directorWorkload.js'

const unit = { id: 'current-unit', name: 'Current unit' }
const hierarchy = { revision: 'fixture-r1', recipients: [
  { id: 'same', dependency: 'dsa', functionalRole: 'jefe-unidad', unit },
  { id: 'staff', dependency: 'dsa', functionalRole: 'especialista', unit: null },
  { id: 'outside', dependency: 'dti', functionalRole: 'especialista' },
] }
const original = { id: 'pdf', name: 'fixture.pdf', properties: { 'gd:estado': 'fixture-state' } }
const assigned = { id: 'head-work', userId: 'same', functionalRole: 'jefe-unidad', dependency: 'dsa',
  status: 'ASIGNADO', assignedAt: '2026-11-27T10:00:00Z', unit: { id: 'old-unit', name: 'Previous unit' } }
const record = (recipients, documentId = 'pdf') => ({ senderDependency: 'dsa', documentId, priority: 'Alta', recipients })
const coverage = { hasOwnFolders: true, foldersConfigured: 2, foldersCompleted: 2, pagesRead: 3,
  incompletePagination: 0, discoveryFailures: 0, knownNodeOmissions: 0 }
const read = (dispatches, discoveryCoverage = coverage) =>
  buildDirectorWorkload('dsa', hierarchy, { dispatches, discoveryCoverage, actorNodes: new Map([['pdf', original]]) })

test('deduplicates identical assignments and preserves equivalent, historical and discrepant records', () => {
  const former = { ...assigned, id: 'former', userId: 'former' }
  const movedRole = { ...assigned, id: 'role-change', functionalRole: 'especialista' }
  const chain = { ...assigned, id: 'chain', userId: 'staff', functionalRole: 'especialista', status: 'DESPACHADO' }
  const result = read([record([assigned, former, movedRole, chain, { ...assigned, id: 'done', status: 'ATENDIDO' }]), record([assigned]),
    record([{ ...assigned, id: 'inaccessible' }], 'hidden-pdf')])
  assert.deepEqual(result.people.map(person => [person.id, person.unit?.id]), [['same', 'current-unit'], ['staff', undefined]])
  assert.deepEqual(result.assignments.map(row => [row.id, row.responsibleStatus]), [
    ['chain', 'CURRENT'], ['former', 'NOT_CURRENT'], ['head-work', 'CURRENT'], ['role-change', 'ROLE_CHANGED'],
  ])
  assert.ok(result.assignments.every(row => row.deadlineSnapshot === null))
  assert.equal(result.assignments[0].recordedUnit.id, 'old-unit')
  assert.equal(result.assignments[0].document.status, 'fixture-state')
  assert.equal(result.coverage.status, 'PARTIAL')
  assert.equal(result.coverage.knownNodeOmissions, 1)
  assert.ok(!JSON.stringify(result).includes('hidden-pdf'))
})

test('withholds conflicting assignment IDs and reports partial coverage only through counts', () => {
  const result = read([record([assigned, { ...assigned, userId: 'other' }])], {
    ...coverage, foldersCompleted: 1, incompletePagination: 1, discoveryFailures: 1, knownNodeOmissions: 2,
  })
  assert.deepEqual(result.assignments, [])
  assert.equal(result.coverage.status, 'PARTIAL')
  assert.equal(result.coverage.incompletePagination, 1)
  assert.equal(result.coverage.knownNodeOmissions, 2)
  assert.equal(result.coverage.conflictingAssignmentIds, 1)
})
