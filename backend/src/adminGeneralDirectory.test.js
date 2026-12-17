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

test('unverified or conflicting assignments do not hide the office catalogue or appear as verified relations', async () => {
  const directory = {
    listDependencyCatalog: async () => [{ id: 'DSA' }, { id: 'DTI' }, { id: 'NEW' }],
    listCandidates: async () => [],
    listDependencyMembers: async dep => dep === 'DSA' ? [{ id: 'unverified' }] : [],
  }
  const hierarchyReadService = { readDependency: async (dep, options) => {
    assert.equal(options.allowUnverifiedBindings, true)
    if (dep === 'dti') throw Object.assign(new Error(), { code: 'HIERARCHY_UNIT_MULTIPLE_ACTIVE_HEADS' })
    if (dep === 'dsa') return { units: [], recipients: [], assignments: [], unverifiedBindings: 1 }
    return { units: [], recipients: [{ id: 'assigned', functionalRole: 'especialista' }],
      assignments: [{ userId: 'assigned', unitId: 'unit-new', unitName: 'Unidad nueva' }] }
  } }
  const result = await readAdminGeneralDirectory({ directory, hierarchyReadService })
  assert.deepEqual(result.offices.map(office => [office.id, office.hierarchyIssue]), [
    ['DSA', 'HIERARCHY_ASSIGNMENT_MEMBERSHIP_INVALID'], ['DTI', 'HIERARCHY_UNIT_MULTIPLE_ACTIVE_HEADS'], ['NEW', null],
  ])
  assert.equal(result.offices[0].unverifiedAssignments, 1)
  assert.equal(result.users.find(user => user.id === 'unverified').unit, null)
  assert.equal(result.users.find(user => user.id === 'assigned').unit.id, 'unit-new')
})
