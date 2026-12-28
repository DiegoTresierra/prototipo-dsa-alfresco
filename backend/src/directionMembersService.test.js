import test from 'node:test'
import assert from 'node:assert/strict'
import { createDirectionMembersService } from './directionMembersService.js'

function setup({ auditFailOnComplete = false } = {}) {
  const office = { codigoOficina: 'DSA', grupoOficina: 'GROUP_GD_DSA', directorOficina: 'director', oficinaActiva: true }
  const groupMembers = new Set()
  const events = []
  const groups = new Set()
  const mutations = []
  const client = {
    getGroupDetails: async id => { if (!groups.has(id)) throw Object.assign(new Error('missing'), { status: 404 }); return { id } },
    createGroup: async ({ id }) => { groups.add(id); return { id } },
    getGroupMembers: async () => [...groupMembers].map(id => ({ id })),
    addGroupMember: async (_group, id) => { mutations.push(['ADD', id]); groupMembers.add(id); return { id } },
    removeGroupMember: async (_group, id) => { mutations.push(['REMOVE', id]); groupMembers.delete(id) },
  }
  const fetchImpl = async url => {
    const path = new URL(url).pathname
    if (path.endsWith('/authentication/versions/1/tickets')) return Response.json({ entry: { id: 'ticket' } }, { status: 201 })
    if (path.endsWith('/people/-me-')) return Response.json({ entry: { id: 'svc', enabled: true, capabilities: { isAdmin: false } } })
    return Response.json({ error: 'unused' }, { status: 404 })
  }
  // Isolate the service boundary while exercising its complete operation protocol.
  const service = createDirectionMembersService({ settings: { alfrescoTarget: 'https://fake', hierarchyService: { username: 'svc', password: 'x', storage: 'alfresco', containerNodeId: '11111111-1111-4111-8111-111111111111' } }, fetchImpl, alfrescoClient: client,
    auditRepository: { createEvent: async event => { if (auditFailOnComplete && event.phase === 'COMPLETADA') throw new Error('audit unavailable'); events.push(event) } },
    resolveOffice: async () => office, listAvailableUsers: async () => [{ id: 'candidate', enabled: true, dependency: 'DSA' }],
    isDirector: async id => id === office.directorOficina, hasIncompatibleAssignment: async () => false, writesEnabled: true })
  return { service, events, groupMembers, groups, office, mutations }
}

test('creates dynamic group, lists members, adds and removes eligible office user with audit lifecycle', async () => {
  const f = setup()
  const result = await f.service.add('DSA', 'candidate', 'director', 'op-add')
  assert.equal(result.groupId, 'GROUP_GD_DSA_APOYO_DIRECCION')
  assert.deepEqual(f.events.map(event => event.phase), ['INICIADA', 'COMPLETADA'])
  assert.equal((await f.service.list('DSA', 'director'))[0].id, 'candidate')
  await f.service.remove('DSA', 'candidate', 'director', 'op-remove')
  assert.equal(f.events.at(-1).action, 'INTEGRANTE_DIRECCION_RETIRADO')
})

test('protects titular and rejects duplicate, foreign, incompatible or unauthorized assignments', async () => {
  const f = setup()
  await assert.rejects(f.service.add('DSA', 'director', 'director', 'op-1'), /DIRECTION_MEMBERS_USER_INVALID/)
  await assert.rejects(f.service.remove('DSA', 'director', 'director', 'op-1r'), /DIRECTION_MEMBERS_USER_INVALID/)
  await assert.rejects(f.service.add('DSA', 'outside', 'director', 'op-2'), /DIRECTION_MEMBERS_CANDIDATE_INVALID/)
  await assert.rejects(f.service.add('DSA', 'candidate', 'other', 'op-3'), /DIRECTION_MEMBERS_DIRECTOR_REQUIRED/)
  assert.deepEqual(f.mutations, [])
  assert.deepEqual(f.events, [])
  await f.service.add('DSA', 'candidate', 'director', 'op-4')
  await assert.rejects(f.service.add('DSA', 'candidate', 'director', 'op-5'), /DIRECTION_MEMBERS_DUPLICATE/)
  assert.deepEqual(f.mutations, [['ADD', 'candidate']])
})

test('audits an uncertain post-mutation failure as partial', async () => {
  const f = setup({ auditFailOnComplete: true })
  await assert.rejects(f.service.add('DSA', 'candidate', 'director', 'op-partial'), error => error.partialCommit === true)
  assert.equal(f.events.at(-1).phase, 'PARCIAL')
})
