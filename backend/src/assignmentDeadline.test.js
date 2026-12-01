import test from 'node:test'
import assert from 'node:assert/strict'
import { createDeadlineSnapshot, evaluateAssignmentDeadline, isValidDeadlineSnapshot, projectDispatchDeadlines } from './assignmentDeadline.js'

const settings = (value = 1, unit = 'DIAS') => ({ source: 'ALFRESCO', revision: 'verified-fixture', values: [{ priority: 'ALTA', value, unit }] })
const snapshot = (startedAt, value) => createDeadlineSnapshot({ priority: 'Alta', startedAt, settings: settings(value) })
const status = (deadlineSnapshot, at) => evaluateAssignmentDeadline({ status: 'ASIGNADO', deadlineSnapshot }, Date.parse(at)).status

test('starts counting the next business day in Lima independently of the hour', () => {
  for (const instant of ['2026-11-30T05:00:00.000Z', '2026-12-01T04:59:59.999Z']) {
    const deadline = snapshot(instant, 1)
    assert.equal(deadline.dueDate, '2026-12-01')
    assert.equal(deadline.calendar, 'PROVISIONAL')
    assert.equal(status(deadline, '2026-12-01T04:59:59.999Z'), 'EN_PLAZO')
    assert.equal(status(deadline, '2026-12-01T05:00:00.000Z'), 'ULTIMO_DIA')
    assert.equal(status(deadline, '2026-12-02T04:59:59.999Z'), 'ULTIMO_DIA')
    assert.equal(status(deadline, '2026-12-02T05:00:00.000Z'), 'VENCIDO')
  }
})

test('skips weekends and crosses month and year boundaries', () => {
  assert.equal(snapshot('2026-11-27T20:00:00.000Z', 1).dueDate, '2026-11-30')
  assert.equal(snapshot('2026-11-28T20:00:00.000Z', 1).dueDate, '2026-11-30')
  assert.equal(snapshot('2026-11-29T20:00:00.000Z', 1).dueDate, '2026-11-30')
  assert.equal(snapshot('2026-11-28T20:00:00.000Z', 2).dueDate, '2026-12-01')
  assert.equal(snapshot('2026-12-31T19:00:00.000Z', 2).dueDate, '2027-01-04')
  const friday = snapshot('2026-12-03T14:00:00.000Z', 1)
  assert.equal(status(friday, '2026-12-05T05:00:00.000Z'), 'VENCIDO')
})

test('snapshots priority settings and the provisional calendar and rejects altered dates', () => {
  const deadline = snapshot('2026-11-27T15:00:00.000Z', 2)
  assert.equal(deadline.dueDate, '2026-12-01')
  assert.equal(deadline.priority, 'ALTA')
  assert.equal(deadline.configRevision, 'verified-fixture')
  assert.equal(deadline.configSource, 'ALFRESCO')
  assert.equal(deadline.calendar, 'PROVISIONAL')
  assert.equal(isValidDeadlineSnapshot(deadline, 'Alta'), true)
  assert.equal(isValidDeadlineSnapshot(deadline, 'Normal'), false)
  assert.equal(isValidDeadlineSnapshot({ ...deadline, dueDate: '2026-12-02' }, 'Alta'), false)
  assert.equal(isValidDeadlineSnapshot({ ...deadline, calendar: 'CONFIGURED' }, 'Alta'), false)
})

test('keeps hour deadlines and historical elapsed-day snapshots unchanged', () => {
  const startedAt = '2026-11-27T20:00:00.000Z'
  const hour = createDeadlineSnapshot({ priority: 'Alta', startedAt, settings: settings(2, 'HORAS') })
  assert.equal(hour.dueAt, '2026-11-27T22:00:00.000Z')
  assert.equal(status(hour, '2026-11-27T21:30:00.000Z'), 'EN_PLAZO')
  assert.equal(status(hour, '2026-11-27T21:40:00.000Z'), 'POR_VENCER')
  assert.equal(status(hour, hour.dueAt), 'VENCIDO')
  const legacy = { ...hour, unit: 'DIAS', value: 1, initialDurationMs: 86400000, dueAt: '2026-11-28T20:00:00.000Z' }
  assert.equal(status(legacy, legacy.dueAt), 'VENCIDO')
  assert.equal(evaluateAssignmentDeadline({ deadlineSnapshot: legacy }).legacyDays, true)
})

test('historical assignments without verifiable deadlines and completed responsibilities stay distinct', () => {
  assert.equal(evaluateAssignmentDeadline({ status: 'ASIGNADO', assignedAt: '2026-11-01T00:00:00Z' }).status, 'SIN_PLAZO_REGISTRADO')
  assert.equal(evaluateAssignmentDeadline({ status: 'ASIGNADO', deadlineSnapshot: {} }).status, 'SIN_PLAZO_REGISTRADO')
  assert.equal(evaluateAssignmentDeadline({ status: 'ATENDIDO' }).status, 'ATENDIDO')
  assert.equal(evaluateAssignmentDeadline({ status: 'ATENDIDO', deadlineSnapshot: snapshot('2026-11-27T20:00:00.000Z', 1) }, Date.parse('2026-12-10')).status, 'ATENDIDO')
  assert.equal(evaluateAssignmentDeadline({ status: 'ANULADO' }).status, 'ANULADO')
})

test('projects authoritative deadlines for notifications without changing stored snapshots', () => {
  const business = snapshot('2026-11-27T15:00:00.000Z', 1)
  const hourly = createDeadlineSnapshot({ priority: 'Alta', startedAt: '2026-11-27T20:00:00.000Z', settings: settings(2, 'HORAS') })
  const original = { id: 'assignment-business', status: 'ASIGNADO', deadlineSnapshot: business }
  const result = projectDispatchDeadlines([{ documentId: 'doc', recipients: [
    original,
    { id: 'assignment-hourly', status: 'ASIGNADO', deadlineSnapshot: hourly },
    { id: 'assignment-attended', status: 'ATENDIDO', deadlineSnapshot: business },
    { id: 'assignment-legacy', status: 'ASIGNADO', deadlineSnapshot: { ...hourly, unit: 'DIAS', value: 1, initialDurationMs: 24 * 60 * 60 * 1000, dueAt: '2026-11-28T20:00:00.000Z' } },
  ] }], Date.parse('2026-11-30T17:00:00.000Z'))
  assert.equal(result[0].recipients[0].deadline.status, 'ULTIMO_DIA')
  assert.equal(result[0].recipients[0].deadline.dueDate, business.dueDate)
  assert.equal(result[0].recipients[1].deadline.status, 'VENCIDO')
  assert.equal(result[0].recipients[2].deadline.status, 'ATENDIDO')
  assert.equal(result[0].recipients[3].deadline.status, 'VENCIDO')
  assert.deepEqual(original.deadlineSnapshot, business)
})
