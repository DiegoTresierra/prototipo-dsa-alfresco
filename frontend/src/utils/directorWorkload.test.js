import test from 'node:test'
import assert from 'node:assert/strict'
import { createDeadlineSnapshot } from '../../../backend/src/assignmentDeadline.js'
import { filterWorkload, summarizeWorkload, workloadCount } from './directorWorkload.js'

const deadlineSnapshot = createDeadlineSnapshot({ priority: 'Alta', startedAt: '2026-11-27T18:00:00Z',
  settings: { source: 'DEFAULT', values: [{ priority: 'ALTA', value: 1, unit: 'DIAS' }] } })
const received = {
  people: [{ id: 'head', unit: { id: 'unit' } }, { id: 'staff', unit: null }],
  assignments: [
    { id: 'a', status: 'ASIGNADO', responsibleStatus: 'CURRENT', userId: 'head', document: { id: 'original' }, deadlineSnapshot },
    { id: 'b', status: 'DESPACHADO', responsibleStatus: 'CURRENT', userId: 'head', document: { id: 'original' } },
    { id: 'c', status: 'ASIGNADO', responsibleStatus: 'CURRENT', userId: 'staff', document: { id: 'original' } },
    { id: 'd', status: 'ASIGNADO', responsibleStatus: 'NOT_CURRENT', userId: 'former', document: { id: 'original' } },
  ],
}

test('combined filters change rows while preserving totals, per-person counts and discrepancies', () => {
  const before = structuredClone(received)
  const summary = summarizeWorkload(received, Date.parse('2026-12-01T04:59:59Z'))
  assert.equal(summary.visible, 4)
  assert.deepEqual(summary.counts, { ULTIMO_DIA: 1, SIN_PLAZO_REGISTRADO: 3 })
  assert.equal(Object.values(summary.counts).reduce((sum, value) => sum + value), summary.visible)
  assert.deepEqual(filterWorkload(summary.groups, {}).map(row => row.visible), [2, 1])
  const filtered = filterWorkload(summary.groups, { unit: 'unit', responsible: 'head', deadline: 'ULTIMO_DIA' })
  assert.equal(filtered.length, 1)
  assert.equal(filtered[0].visible, 2)
  assert.deepEqual(filtered[0].counts, { ULTIMO_DIA: 1, SIN_PLAZO_REGISTRADO: 1 })
  assert.deepEqual(filtered[0].assignments.map(row => row.id), ['a'])
  assert.deepEqual(summary.discrepancies.map(row => row.id), ['d'])
  assert.deepEqual(filterWorkload(summary.groups, { unit: 'unassigned' }).map(row => row.id), ['staff'])
  assert.deepEqual(received, before)
})

test('rollover in Lima updates the global breakdown and missing coverage stays explicit', () => {
  const after = summarizeWorkload(received, Date.parse('2026-12-01T05:00:00Z'))
  assert.equal(after.counts.VENCIDO, 1)
  assert.equal(after.counts.ULTIMO_DIA, undefined)
  assert.equal(workloadCount(0, 'INDETERMINATE'), 'Carga no verificable')
  assert.equal(workloadCount(0, 'PARTIAL'), 'Carga no verificable')
  assert.equal(workloadCount(4, 'PARTIAL'), '4 encargos visibles')
  assert.equal(workloadCount(4, 'INDETERMINATE'), '4 encargos visibles')
  assert.equal(workloadCount(0, 'COMPLETE'), '0 encargos')
})
