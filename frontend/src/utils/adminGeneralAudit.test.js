import assert from 'node:assert/strict'
import test from 'node:test'
import { filterAdminAuditOperations, formatAdminAuditDateTime, groupAdminAuditOperations } from './adminGeneralAudit.js'

function event(id, operationId, phase, { action = 'CREAR_OFICINA', date = '2026-12-11T15:26:01.902+0000', result = phase,
  office = 'DSA', actor = 'Admin_ALF', affected = '', before, after } = {}) {
  return { id, properties: {
    'gdo:accionAdministrativa': `${action}:${phase}`,
    'gdo:usuarioResponsable': actor,
    'gdo:usuarioAfectado': affected,
    'gdo:oficinaAfectada': office,
    'gdo:fechaOperacion': date,
    'gdo:resultadoOperacion': result,
    'gdo:detalleOperacion': JSON.stringify({ operationId, phase }),
    ...(before ? { 'gdo:valorAnterior': JSON.stringify(before) } : {}),
    ...(after ? { 'gdo:valorNuevo': JSON.stringify(after) } : {}),
  } }
}

test('groups all paginated stages by operationId, preserves source events and sorts the timeline', () => {
  const firstPage = [event('start', 'op-a', 'INICIADA'), event('group', 'op-a', 'GRUPO_CREADO')]
  const secondPage = [event('done', 'op-a', 'COMPLETADA'), event('other', 'op-b', 'COMPLETADA')]
  const source = [...firstPage, ...secondPage]
  const snapshot = structuredClone(source)
  const grouped = groupAdminAuditOperations(source, { offices: [{ codigoOficina: 'DSA', nombreOficina: 'Dirección de Servicios Académicos' }] })
  assert.equal(grouped.length, 2)
  const operation = grouped.find(item => item.operationId === 'op-a')
  assert.equal(operation.result, 'completed')
  assert.equal(operation.operation, 'Creación de oficina')
  assert.deepEqual(operation.stages.map(stage => stage.id), ['start', 'group', 'done'])
  assert.equal(operation.office, 'Dirección de Servicios Académicos')
  assert.deepEqual(source, snapshot)
})

test('does not join separate operations on the same office and keeps legacy events separate', () => {
  const grouped = groupAdminAuditOperations([
    event('a1', 'create-1', 'INICIADA'), event('a2', 'create-1', 'COMPLETADA'),
    event('b1', 'edit-1', 'INICIADA', { action: 'EDITAR_OFICINA' }),
    event('legacy-1', '', 'COMPLETADA'), event('legacy-2', '', 'COMPLETADA'),
  ])
  assert.equal(grouped.length, 4)
  assert.equal(grouped.filter(item => item.officeCode === 'DSA').length, 4)
  assert.equal(grouped.filter(item => item.id.startsWith('legacy:')).length, 2)
})

test('only explicit successful final events complete and only live operations are in progress', () => {
  const grouped = groupAdminAuditOperations([
    event('done', 'done', 'COMPLETADA'),
    event('active', 'active', 'INICIADA'),
    event('old', 'old', 'INICIADA'),
    event('partial', 'partial', 'PARCIAL', { result: 'REVISION_REQUERIDA' }),
    event('failed', 'failed', 'ERROR', { result: 'ERROR' }),
    event('rejected', 'rejected', 'RECHAZADA'),
  ], { activeOperations: [{ operationId: 'active' }] })
  const byId = Object.fromEntries(grouped.map(item => [item.operationId, item.result]))
  assert.deepEqual(byId, { done: 'completed', active: 'in-progress', old: 'verify', partial: 'observations', failed: 'failed', rejected: 'rejected' })
  assert.ok(grouped.find(item => item.operationId === 'failed').observations.length > 0)
})

test('marks conflicting event metadata for review and exposes safe before/after changes', () => {
  const grouped = groupAdminAuditOperations([
    event('old', 'edit', 'INICIADA', { action: 'EDITAR_OFICINA', actor: 'admin', before: { nombreOficina: 'Anterior' } }),
    event('new', 'edit', 'COMPLETADA', { action: 'EDITAR_OFICINA', actor: 'admin', after: { nombreOficina: 'Nueva', password: 'must-not-show' } }),
    event('conflict', 'edit', 'COMPLETADA', { action: 'EDITAR_OFICINA', actor: 'other', office: 'DTI' }),
  ])[0]
  assert.equal(grouped.result, 'observations')
  assert.deepEqual(grouped.changes, [{ label: 'Nombre de oficina', before: 'Anterior', after: 'Nueva' }])
  assert.equal(JSON.stringify(grouped).includes('must-not-show'), false)
})

test('formats source timestamps in Lima and searches operation, office, actor and affected person', () => {
  const grouped = groupAdminAuditOperations([
    event('one', 'one', 'COMPLETADA', { date: '2026-12-11T15:26:01.902+0000', affected: 'persona-1' }),
  ], { users: [{ id: 'Admin_ALF', displayName: 'Administradora' }, { id: 'persona-1', displayName: 'Persona afectada' }],
    offices: [{ codigoOficina: 'DSA', nombreOficina: 'Dirección de Servicios Académicos' }] })
  assert.deepEqual(formatAdminAuditDateTime(grouped[0].startAt), { date: '11/12/2026', time: '10:26:01' })
  assert.equal(filterAdminAuditOperations(grouped, 'persona afectada').length, 1)
  assert.equal(filterAdminAuditOperations(grouped, 'administradora').length, 1)
  assert.equal(filterAdminAuditOperations(grouped, 'dirección de servicios').length, 1)
})

test('groups membership stages by batch while preserving individual recovery identifiers', () => {
  const memberEvent = (id, phase) => {
    const row = event(id + phase, id, phase, { action: 'INCORPORAR_PARTICIPANTE', affected: id })
    row.properties['gdo:detalleOperacion'] = JSON.stringify({ operationId: id, batchId: 'staff-batch', phase })
    return row
  }
  const events = [memberEvent('first', 'INICIADA'), memberEvent('first', 'COMPLETADA'), memberEvent('second', 'INICIADA')]
  assert.equal(groupAdminAuditOperations(events)[0].result, 'observations')
  events.push(memberEvent('second', 'COMPLETADA'))
  const grouped = groupAdminAuditOperations(events)
  assert.equal(grouped.length, 1)
  assert.equal(grouped[0].result, 'completed')
  assert.equal(grouped[0].stages.length, 4)
  assert.deepEqual(grouped[0].affectedUsers.map(user => user.id), ['first', 'second'])
})

test('a membership is a stage of registration and does not alone close the account operation', () => {
  const stages = ['INICIADA', 'CUENTA_CREADA', 'GRUPO_GENERAL_INICIADA', 'GRUPO_GENERAL_PARCIAL', 'GRUPO_GENERAL_COMPLETADA', 'COMPLETADA']
    .map(phase => event(phase, 'registration', phase, { affected: 'test',
      action: phase.startsWith('GRUPO_') ? 'INCORPORAR_GRUPO_GENERAL' : 'CREAR_USUARIO_LOCAL',
      result: phase.endsWith('COMPLETADA') ? 'COMPLETADA' : phase }))
  assert.equal(groupAdminAuditOperations(stages.slice(0, 5))[0].result, 'observations')
  const grouped = groupAdminAuditOperations(stages)
  assert.equal(grouped.length, 1)
  assert.equal(grouped[0].result, 'completed')
  assert.equal(grouped[0].stages.length, 6)
})
