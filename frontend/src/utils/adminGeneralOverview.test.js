import test from 'node:test'
import assert from 'node:assert/strict'
import { adminGeneralOverviewCounts, formatAdminActivityDate, recentAdminActivity } from './adminGeneralOverview.js'

const offices = [
  { id: 'office-1', codigoOficina: 'DSA', nombreOficina: 'Dirección de Servicios Académicos', oficinaActiva: true, directorOficina: 'director-dsa' },
  { id: 'office-2', codigoOficina: 'DTI', nombreOficina: 'Dirección de Tecnología', oficinaActiva: false, directorOficina: '' },
]
const directory = {
  source: 'alfresco',
  users: [{ id: 'director-dsa' }, { id: 'SPECIALIST' }, { id: 'specialist' }],
  offices: [
    { id: 'DSA', persistentId: 'office-1', source: 'PERSISTED_ALFRESCO_OFFICE', directorResolution: 'UNIQUE', directors: [{ id: 'director-dsa' }] },
    { id: 'DTI', persistentId: 'office-2', source: 'PERSISTED_ALFRESCO_OFFICE', directorResolution: 'NOT_FOUND', directors: [] },
    { id: 'NEW', persistentId: null, source: 'CONFIGURED_ALFRESCO_GROUP' },
  ],
}

test('overview counts only persisted offices, unique directory users, active offices with a unique Director, and offices without one', () => {
  assert.deepEqual(adminGeneralOverviewCounts({ offices, officesAvailable: true, directory, directoryAvailable: true }), {
    registeredOffices: 2,
    registeredUsers: 2,
    activeOffices: 1,
    officesWithoutDirector: 1,
  })
})

test('office operational counts are unavailable when the real directory does not cover every persisted office', () => {
  const incomplete = { ...directory, offices: directory.offices.filter(office => office.id !== 'DTI') }
  assert.deepEqual(adminGeneralOverviewCounts({ offices, officesAvailable: true, directory: incomplete, directoryAvailable: true }), {
    registeredOffices: 2,
    registeredUsers: 2,
    activeOffices: null,
    officesWithoutDirector: null,
  })
  assert.equal(adminGeneralOverviewCounts({ offices, officesAvailable: false, directory: null, directoryAvailable: false }).registeredOffices, null)
})

test('recent activity collapses phases, uses readable labels and never exposes technical identifiers', () => {
  const activity = recentAdminActivity([
    { id: 'event-old', createdAt: '2026-12-12T12:00:00Z', properties: {
      'gdo:accionAdministrativa': 'CREAR_OFICINA:INICIADA', 'gdo:oficinaAfectada': 'DSA',
      'gdo:detalleOperacion': JSON.stringify({ operationId: 'operation-private', phase: 'INICIADA' }),
    } },
    { id: 'event-new', createdAt: '2026-12-12T13:00:00Z', properties: {
      'gdo:accionAdministrativa': 'CREAR_OFICINA:COMPLETADA', 'gdo:oficinaAfectada': 'DSA',
      'gdo:detalleOperacion': JSON.stringify({ operationId: 'operation-private', phase: 'COMPLETADA' }),
    } },
  ], offices, [])
  assert.equal(activity.length, 1)
  assert.equal(activity[0].operation, 'Creó una oficina')
  assert.equal(activity[0].related, 'Dirección de Servicios Académicos')
  assert.equal(activity[0].result, 'Completada')
  assert.equal(JSON.stringify(activity).includes('operation-private'), false)
  assert.equal(JSON.stringify(activity).includes('event-new'), true)
})

test('admin activity date formatting uses Lima time and handles missing values', () => {
  assert.equal(formatAdminActivityDate(null), 'Fecha no disponible')
  assert.match(formatAdminActivityDate(Date.parse('2026-12-12T05:00:00Z')), /12\/12\/26/)
})
