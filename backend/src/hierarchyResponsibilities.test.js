import test from 'node:test'
import assert from 'node:assert/strict'
import { responsibilityReaders } from './hierarchyResponsibilities.js'
import { createHierarchyResponsibilityGuard } from './hierarchyResponsibilityGuard.js'
import { attentionFixture, originalId } from './testFixtures/attention.js'
import { withOfficeScope } from './officeScope.js'

test('responsibility changes require stable, complete inventory including secondary PDFs', async () => {
  const fixture = attentionFixture()
  await fixture.seed()
  const pdf = fixture.nodes.get(originalId)
  const folders = { emitidos: 'out', porAtender: 'in', porConocimiento: 'knowledge', cerrados: 'closed', borradores: 'draft' }
  const settings = { ...fixture.settings, officeInboxNodeIds: { DSA: folders }, dispatchPilot: { writeProfile: 'continuous-emission' },
    officialEmission: { draftFolders: {} }, proposalFolderNodeIds: {}, documentWriteAcceptance: { folderIds: new Set(Object.values(folders)) } }
  const scope = { unitId: 'unit', dependency: 'DSA', revision: 'f'.repeat(64) }
  const repository = { getRevision: async () => scope.revision,
    getUnit: async () => ({ id: scope.unitId, dependency: 'DSA', status: 'ACTIVA' }),
    listAssignments: async () => ({ assignments: ['head', 'staff'].map(userId => ({
      userId, dependency: 'DSA', status: 'ACTIVA', unitId: scope.unitId, role: userId === 'head' ? 'jefe-unidad' : 'especialista',
    })) }) }
  let mode = 'included'
  const fetchImpl = async (url, options) => {
    assert.equal(options.method, 'GET')
    const path = new URL(url).pathname
    if (path.endsWith('/people/-me-')) return Response.json({ entry: {
      id: settings.distributionService.username, enabled: true, capabilities: { isAdmin: false },
    } })
    if (path.endsWith('/' + originalId)) return Response.json({ entry: pdf })
    if (path.endsWith('/children')) {
      const entries = mode === 'included' && path.endsWith('/in/children')
        ? [{ entry: { ...pdf, association: { assocType: 'cm:contains', isPrimary: false } } }] : []
      return Response.json({ list: { entries, pagination: { count: entries.length, skipCount: 0,
        totalItems: mode === 'incomplete' ? 1 : entries.length, hasMoreItems: false } } })
    }
    return Response.json({ entry: { id: path.split('/').at(-1), isFolder: true, allowableOperations: ['updatePermissions'] } })
  }
  const guard = createHierarchyResponsibilityGuard(responsibilityReaders(settings, repository, fetchImpl))
  await withOfficeScope({ officeInboxNodeIds: settings.officeInboxNodeIds, registry: new Map() }, async () => {
    for (const [state, expected] of [['included', 'HAS_PENDING'], ['incomplete', 'INDETERMINATE'], ['empty', 'NO_PENDING']]) {
      mode = state
      assert.equal((await guard.checkHead({ ...scope, userId: 'head' })).status, expected)
      assert.equal((await guard.checkSpecialist({ ...scope, userId: 'staff' })).status, expected)
    }
  })
})
