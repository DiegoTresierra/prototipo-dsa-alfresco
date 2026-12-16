import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveManagedPersonnel } from './managedPersonnel.js'

test('managed personnel can refresh from pending to an active scoped role', async () => {
  const person = { id: 'member', enabled: true, capabilities: { isAdmin: false } }
  const office = { codigoOficina: 'DSA', nombreOficina: 'Servicios', grupoOficina: 'GROUP_GD_DSA', oficinaActiva: true }
  const registry = new Map([['DSA', office]])
  let groups = [], assignments = [], unit = null, general = true
  const directory = {
    getConfiguredGroupsForPerson: async () => groups,
    isGeneralMember: async () => general,
    isOfficeParticipant: async () => office.oficinaActiva,
  }
  const settings = { adminGeneral: { documentRootId: 'configured' },
    groupMappings: { dependencies: { DSA: office.grupoOficina } }, resolveActiveUnit: async () => unit }
  const repository = { listAssignments: async () => ({ assignments }) }
  const check = () => resolveManagedPersonnel({ settings, registry, directory, repository, person, groups: [],
    mapped: { userId: person.id, authorizationStatus: 'incomplete', roleId: null } })
  assert.equal((await check()).pendingAssignment.reason, 'no-office')
  groups = [office.grupoOficina]
  assert.deepEqual((await check()).pendingAssignment, { reason: 'no-function', office: 'Servicios' })
  assignments = [{ userId: person.id, dependency: 'DSA', role: 'jefe-unidad' }]
  office.oficinaActiva = false
  assert.equal((await check()).pendingAssignment.reason, 'inactive-office')
  office.oficinaActiva = true
  assert.equal(await check(), null)
  unit = { id: 'unit', name: 'Unidad' }
  const active = await check()
  assert.equal(active.roleId, 'jefe-unidad-dsa')
  assert.deepEqual(active.unit, unit)
  assignments.push({ userId: person.id, dependency: 'DTI', role: 'especialista' })
  assert.equal(await check(), null)
  general = false
  assert.equal(await check(), null)
  directory.getConfiguredGroupsForPerson = async () => { throw new Error('offline') }
  await assert.rejects(check(), /offline/)
})
