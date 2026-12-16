import assert from 'node:assert/strict'
import test from 'node:test'
import { readAdminGeneralDirectory } from './adminGeneralDirectory.js'

test('read-only administrative directory uses configured offices and persisted hierarchy without inventing a director', async () => {
  const directory = {
    listDependencyCatalog: async () => [{ id: 'DSA', acronym: 'DSA', name: 'Gestión Documental - DSA' }],
    listCandidates: async ({ role }) => role === 'direccion' ? [
      { id: 'director-a', displayName: 'Directora A' }, { id: 'director-b', displayName: 'Director B' },
    ] : [],
  }
  const hierarchyReadService = { readDependency: async () => ({
    units: [{ id: 'unit-1', name: 'Unidad', code: 'U1', description: 'Descripción real', status: 'ACTIVA' }],
    recipients: [{ id: 'head-1', displayName: 'Jefe', functionalRole: 'jefe-unidad' }],
    assignments: [{ userId: 'head-1', unitId: 'unit-1', unitName: 'Unidad' }],
  }) }
  const result = await readAdminGeneralDirectory({ directory, hierarchyReadService, search: 'jefe' })
  assert.equal(result.source, 'alfresco')
  assert.equal(result.offices[0].directorResolution, 'AMBIGUOUS')
  assert.equal(result.offices[0].directors.length, 2)
  assert.equal(result.offices[0].units[0].description, 'Descripción real')
  assert.deepEqual(result.users.map(user => user.id), ['head-1'])
  assert.equal(result.users[0].unit.id, 'unit-1')
  assert.equal(result.offices[0].description, null)
})

test('administrative user read includes active dependency-group members and persisted office metadata', async () => {
  const directory = {
    listDependencyCatalog: async () => [{ id: 'DSA', acronym: 'DSA', name: 'Group DSA' }],
    listCandidates: async () => [],
    listDependencyMembers: async () => [{ id: 'member-1', displayName: 'Miembro institucional', functionalRole: null }],
  }
  const result = await readAdminGeneralDirectory({ directory,
    hierarchyReadService: { readDependency: async () => ({ units: [], recipients: [], assignments: [] }) },
    persistedOffices: [{ id: 'office-node', codigoOficina: 'DSA', siglaOficina: 'DSA', nombreOficina: 'Dirección de Servicios Académicos', descripcionOficina: 'Descripción del modelo', oficinaActiva: true }],
  })
  assert.equal(result.offices[0].source, 'PERSISTED_ALFRESCO_OFFICE')
  assert.equal(result.offices[0].description, 'Descripción del modelo')
  assert.equal(result.offices[0].administrativeStatus, 'ACTIVA')
  assert.equal(result.users[0].id, 'member-1')
  assert.equal(result.users[0].role, 'sin-función documental identificada')
})

test('preserved group cannot restore a retired office to the administrative directory', async () => {
  const directory = { listDependencyCatalog: async () => [{ id: 'alt' }] }
  const result = await readAdminGeneralDirectory({ directory, hierarchyReadService: {}, retired: new Set(['ALT']) })
  assert.deepEqual(result.offices, [])
  assert.deepEqual(result.users, [])
})
