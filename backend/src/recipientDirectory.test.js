import test from 'node:test'
import assert from 'node:assert/strict'
import { listRecipientDependencies, readRecipientDirectory } from './recipientDirectory.js'

const baseSettings = {
  groupMappings: { dependencies: { DSA: 'GROUP_GD_DSA', DTI: 'GROUP_GD_DTI' } },
  officeGroupIds: { DSA: 'GROUP_GD_DSA', DTI: 'GROUP_GD_DTI' },
  officeInboxNodeIds: { DSA: { porAtender: 'dsa-inbox' }, DTI: { porAtender: 'dti-inbox' } },
}
const directorSession = { authorizationStatus: 'active', functionalRole: 'direccion', dependency: 'DSA', capabilities: ['documents:write'] }

test('dependency catalog includes own office and only configured authorized receiving offices', () => {
  assert.deepEqual(listRecipientDependencies(directorSession, baseSettings).map(item => [item.id, item.receivingConfigured, item.currentEmissionFlowSupportsReception]), [
    ['DSA', true, false], ['DTI', true, true],
  ])
  assert.deepEqual(listRecipientDependencies({ ...directorSession, dependency: 'DTI' }, baseSettings).map(item => item.id), ['DSA', 'DTI'])
  assert.throws(() => listRecipientDependencies({ ...directorSession, functionalRole: 'especialista' }, baseSettings), /RECIPIENT_DIRECTORY_FORBIDDEN/)
  assert.throws(() => listRecipientDependencies({ ...directorSession, capabilities: [] }, baseSettings), /RECIPIENT_DIRECTORY_FORBIDDEN/)
})

function fixtures(directors) {
  const unit = { id: 'unit-1', name: 'Unidad de ejemplo', code: 'DSA-01', description: 'Descripción registrada', dependency: 'dsa', status: 'ACTIVA' }
  const head = { id: 'head-1', displayName: 'Jefatura Uno', dependency: 'dsa', functionalRole: 'jefe-unidad' }
  const specialist = { id: 'specialist-1', displayName: 'Especialista Uno', dependency: 'dsa', functionalRole: 'especialista' }
  const unassigned = { id: 'specialist-unassigned', displayName: 'No asignado', dependency: 'dsa', functionalRole: 'especialista' }
  return {
    hierarchyReadService: { async readDependency(dependency) {
      assert.equal(dependency, 'dsa')
      return {
        units: [unit],
        recipients: [head, specialist, unassigned],
        assignments: [
          { laneId: 'jefes', userId: head.id, unitId: unit.id },
          { laneId: 'especialistas', userId: specialist.id, unitId: unit.id, unitHeadUserId: head.id },
        ],
      }
    } },
    directory: { async listCandidates({ dependency, role }) {
      assert.equal(dependency, 'DSA')
      assert.equal(role, 'direccion')
      return directors
    } },
  }
}

test('recipient response uses active hierarchy relations and omits personal fields not needed by selectors', async () => {
  const director = { id: 'director-1', displayName: 'Directora Uno', dependency: 'DSA', enabled: true, email: 'private@example.test', groups: ['GROUP_SECRET'] }
  const result = await readRecipientDirectory({ dependency: 'dsa', session: directorSession, settings: baseSettings, ...fixtures([director]) })
  assert.equal(result.source, 'alfresco')
  assert.equal(result.directorResolution, 'UNIQUE')
  assert.equal(result.principals[0].id, director.id)
  assert.deepEqual(result.specialists.map(item => [item.id, item.unit.id, item.supervisor.id]), [['specialist-1', 'unit-1', 'head-1']])
  assert.equal(result.units[0].description, 'Descripción registrada')
  assert.equal(result.specialists[0].functions, 'Funciones no registradas')
  assert.equal(result.specialists[0].specialty, 'Especialidad no registrada')
  assert.equal(JSON.stringify(result).includes('private@example.test'), false)
  assert.equal(JSON.stringify(result).includes('GROUP_SECRET'), false)
  assert.equal(result.specialists.some(item => item.id === 'specialist-unassigned'), false)
})

test('ambiguous or absent Direction is reported without choosing a principal', async () => {
  const one = { id: 'director-1', displayName: 'Directora Uno', dependency: 'DSA', enabled: true }
  const two = { id: 'director-2', displayName: 'Director Dos', dependency: 'DSA', enabled: true }
  for (const [candidates, expected] of [[[one, two], 'AMBIGUOUS'], [[], 'NOT_FOUND']]) {
    const result = await readRecipientDirectory({ dependency: 'DSA', session: directorSession, settings: baseSettings, ...fixtures(candidates) })
    assert.equal(result.directorResolution, expected)
    assert.equal(result.principals.some(person => person.role === 'direccion'), false)
  }
})

test('unknown and non-authorized dependencies are rejected before hierarchy reads', async () => {
  const hierarchyReadService = { readDependency: async () => assert.fail('must not read unallowed dependency') }
  const directory = { listCandidates: async () => assert.fail('must not read unallowed dependency') }
  await assert.rejects(readRecipientDirectory({ dependency: 'OTHER', session: directorSession, settings: baseSettings, hierarchyReadService, directory }), /RECIPIENT_DEPENDENCY_NOT_ALLOWED/)
  await assert.rejects(readRecipientDirectory({ dependency: 'DTI', session: { ...directorSession, capabilities: [] }, settings: baseSettings, hierarchyReadService, directory }), /RECIPIENT_DIRECTORY_FORBIDDEN/)
})
