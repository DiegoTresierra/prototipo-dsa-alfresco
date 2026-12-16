import test from 'node:test'
import assert from 'node:assert/strict'
import { createHierarchyDirectory } from './hierarchyDirectory.js'

const serviceUsername = 'fixture_hierarchy'
const settings = {
  alfrescoTarget: 'https://alfresco.test',
  hierarchyService: { username: serviceUsername, password: 'not-a-real-secret', containerNodeId: '11111111-1111-4111-8111-111111111111', storage: 'alfresco' },
  groupMappings: {
    dependencies: { DSA: 'GROUP_GD_DSA', DTI: 'GROUP_GD_DTI' },
    functions: { direccion: 'GROUP_GD_DIRECCION', 'jefe-unidad': 'GROUP_GD_JEFE_UNIDAD', especialista: 'GROUP_GD_ESPECIALISTA' },
  },
}

test('classic institutional membership recovers both heads without relying on the incomplete v1 listing or unit mapping', async () => {
  const fake = fakeDirectory({ memberships: {
    GROUP_GD_DSA: ['head-one', 'head-two'], GROUP_GD_JEFE_UNIDAD: ['head-one', 'head-two'],
  }, people: { 'head-one': {}, 'head-two': {} } })
  const candidates = await createHierarchyDirectory(settings, { fetchImpl: fake.fetchImpl }).listCandidates({ dependency: 'DSA', role: 'jefe-unidad' })
  assert.deepEqual(candidates.map(person => person.id), ['head-one', 'head-two'])
  assert.equal(fake.calls.some(call => call.pathname.endsWith('/members')), false)
  assert.ok(candidates.every(person => person.groups.includes('GROUP_GD_DSA') && person.groups.includes('GROUP_GD_JEFE_UNIDAD')))
})

function response(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function fakeDirectory({ groupFailures = {}, people = {}, memberships = {} } = {}) {
  const calls = []
  const fetchImpl = async (url, options = {}) => {
    const parsed = new URL(url)
    const method = options.method || 'GET'
    calls.push({ method, pathname: parsed.pathname })
    if (parsed.pathname.endsWith('/authentication/versions/1/tickets')) return response(201, { entry: { id: 'fake-ticket' } })
    if (parsed.pathname.endsWith('/people/-me-')) return response(200, { entry: { id: serviceUsername, enabled: true, capabilities: { isAdmin: false } } })
    if (parsed.pathname.endsWith('/groups/GROUP_GD_UAC_USUARIOS')) {
      return response(200, { entry: { id: 'GROUP_GD_UAC_USUARIOS', displayName: 'Usuarios de Gestión Documental UAC' } })
    }
    const groupMatch = parsed.pathname.match(/\/service\/api\/groups\/([^/]+)\/children$/)
    if (groupMatch) {
      const groupId = `GROUP_${decodeURIComponent(groupMatch[1])}`
      if (groupFailures[groupId]) return response(groupFailures[groupId], { error: 'group access denied' })
      const page = (memberships[groupId] || []).map((id) => ({ shortName: id, authorityType: 'USER' }))
      return response(200, { data: page, paging: { skipCount: 0, totalItems: page.length } })
    }
    const personMatch = parsed.pathname.match(/\/people\/([^/]+)$/)
    if (personMatch) {
      const id = decodeURIComponent(personMatch[1])
      const person = people[id]
      return person ? response(200, { entry: { id, enabled: true, displayName: id, capabilities: { isAdmin: false }, ...person } })
        : response(404, { error: 'person not found' })
    }
    return response(404, { error: 'unexpected request' })
  }
  return { fetchImpl, calls }
}

test('lists enabled, unambiguous candidates belonging to the requested dependency and function groups, including Alfresco administrators', async () => {
  const fake = fakeDirectory({
    memberships: {
      GROUP_GD_DSA: ['dsa-specialist', 'disabled', 'admin', serviceUsername, 'dsa-jefe', 'ambiguous'],
      GROUP_GD_DTI: ['dti-specialist', 'dti-admin', 'ambiguous'],
      GROUP_GD_ESPECIALISTA: ['dsa-specialist', 'disabled', 'admin', 'dti-specialist', 'dti-admin'],
      GROUP_GD_JEFE_UNIDAD: ['dsa-jefe'],
      GROUP_GD_DIRECCION: [],
    },
    people: {
      'dsa-specialist': { displayName: 'Especialista DSA' },
      disabled: { enabled: false },
      admin: { capabilities: { isAdmin: true } },
      'dti-admin': { capabilities: { isAdmin: true } },
      [serviceUsername]: {},
      'dsa-jefe': {},
      'dti-specialist': {},
      ambiguous: {},
    },
  })
  const directory = createHierarchyDirectory(settings, { fetchImpl: fake.fetchImpl })
  const candidates = await directory.listCandidates({ dependency: 'DSA', role: 'especialista' })
  assert.deepEqual(candidates.map((person) => person.id), ['admin', 'dsa-specialist'])
  assert.equal(candidates.find(person => person.id === 'admin').dependency, 'DSA')
  assert.equal(candidates.find(person => person.id === 'admin').role, 'especialista')
  assert.ok(fake.calls.some((call) => call.pathname.endsWith('/groups/GD_DTI/children')))
})

test('validates enabled status, dependency, exact function group and rejects ambiguous memberships', async () => {
  const fake = fakeDirectory({
    memberships: {
      GROUP_GD_DSA: ['dsa-specialist', 'disabled', 'wrong-role', 'ambiguous'],
      GROUP_GD_DTI: ['dti-specialist', 'dti-admin', 'ambiguous'],
      GROUP_GD_ESPECIALISTA: ['dsa-specialist', 'dti-specialist', 'dti-admin', 'disabled', 'ambiguous'],
      GROUP_GD_JEFE_UNIDAD: ['wrong-role'],
      GROUP_GD_DIRECCION: [],
    },
    people: {
      'dsa-specialist': {}, 'dti-specialist': {}, 'dti-admin': { capabilities: { isAdmin: true } },
      disabled: { enabled: false }, 'wrong-role': {}, ambiguous: {},
    },
  })
  const directory = createHierarchyDirectory(settings, { fetchImpl: fake.fetchImpl })
  await assert.rejects(directory.validateAssignmentCandidate('disabled', { dependency: 'DSA', role: 'especialista' }), /HIERARCHY_USER_DISABLED/)
  await assert.rejects(directory.validateAssignmentCandidate('dti-specialist', { dependency: 'DSA', role: 'especialista' }), /HIERARCHY_USER_DEPENDENCY_MISMATCH/)
  await assert.rejects(directory.validateAssignmentCandidate('dti-admin', { dependency: 'DSA', role: 'especialista' }), /HIERARCHY_USER_DEPENDENCY_MISMATCH/)
  await assert.rejects(directory.validateAssignmentCandidate('wrong-role', { dependency: 'DSA', role: 'especialista' }), /HIERARCHY_USER_FUNCTION_MISMATCH/)
  await assert.rejects(directory.validateAssignmentCandidate('ambiguous', { dependency: 'DSA', role: 'especialista' }), /HIERARCHY_USER_MEMBERSHIP_AMBIGUOUS/)
  assert.equal((await directory.validateAssignmentCandidate('dsa-specialist', { dependency: 'DSA', role: 'especialista' })).enabled, true)
})

test('rejects missing membership, admins without the functional group, and technical service identities', async () => {
  const fake = fakeDirectory({
    memberships: { GROUP_GD_DSA: ['admin', serviceUsername], GROUP_GD_ESPECIALISTA: ['admin', serviceUsername] },
    people: { admin: { capabilities: { isAdmin: true } }, [serviceUsername]: {} },
  })
  const directory = createHierarchyDirectory(settings, { fetchImpl: fake.fetchImpl })
  await assert.rejects(directory.validateAssignmentCandidate('outsider', { dependency: 'DSA', role: 'especialista' }), /HIERARCHY_USER_NOT_IN_CONFIGURED_GROUPS/)
  assert.equal((await directory.validateAssignmentCandidate('admin', { dependency: 'DSA', role: 'especialista' })).enabled, true)
  await assert.rejects(directory.validateAssignmentCandidate(serviceUsername, { dependency: 'DSA', role: 'especialista' }), /HIERARCHY_TECHNICAL_ACCOUNT_NOT_ASSIGNABLE/)
  await assert.rejects(directory.listCandidates({ dependency: 'DSA', role: 'director' }), /HIERARCHY_ASSIGNMENT_ROLE_INVALID/)
})

test('does not mask Alfresco authentication or group permission failures', async () => {
  const fake = fakeDirectory({ groupFailures: { GROUP_GD_DSA: 403 } })
  const directory = createHierarchyDirectory(settings, { fetchImpl: fake.fetchImpl })
  await assert.rejects(directory.listCandidates({ dependency: 'DSA', role: 'especialista' }), (error) => error.status === 403 && error.code === 'HIERARCHY_ALFRESCO_HTTP_403')
})

test('distinguishes a missing Alfresco person (404) from a REST permission failure (403)', async () => {
  const fake = fakeDirectory({
    memberships: { GROUP_GD_DSA: ['missing-person', 'active-person'], GROUP_GD_ESPECIALISTA: ['missing-person', 'active-person'] },
    people: { 'active-person': {} },
  })
  const directory = createHierarchyDirectory(settings, { fetchImpl: fake.fetchImpl })
  await assert.rejects(directory.validateAssignmentCandidate('missing-person', { dependency: 'DSA', role: 'especialista' }),
    (error) => error.status === 404 && error.code === 'HIERARCHY_USER_NOT_FOUND')
  assert.deepEqual((await directory.listCandidates({ dependency: 'DSA', role: 'especialista' })).map((person) => person.id), ['active-person'])
})

test('managed personnel can receive an initial function, and only a persisted assignment makes it effective', async () => {
  const fake = fakeDirectory({ memberships: {
    GROUP_GD_DSA: ['new', 'external', 'ambiguous', 'head'],
    GROUP_GD_DTI: ['ambiguous'],
    GROUP_GD_UAC_USUARIOS: ['new', 'ambiguous', 'head'],
    GROUP_GD_JEFE_UNIDAD: ['head'],
  }, people: { new: {}, external: {}, ambiguous: {}, head: {} } })
  let persistedRole
  const directory = createHierarchyDirectory({ ...settings,
    adminGeneral: { generalUsersGroupId: 'GROUP_GD_UAC_USUARIOS' },
    canUseManagedHierarchy: office => office === 'DSA',
    hasPersistedHierarchyAssignment: (id, office, role) => id === 'new' && office === 'DSA' && role === persistedRole,
  }, fake)
  for (const role of ['jefe-unidad', 'especialista']) {
    persistedRole = null
    const options = { dependency: 'DSA', role }
    assert.equal((await directory.validateAssignmentCandidate('new', { ...options, firstAssignment: true })).role, role)
    assert.ok(!(await directory.listCandidates(options)).some(candidate => candidate.id === 'new'))
    persistedRole = role
    assert.ok((await directory.listCandidates(options)).some(candidate => candidate.id === 'new'))
    await assert.rejects(directory.validateAssignmentCandidate('external', { ...options, firstAssignment: true }), /MEMBERSHIP_INCOMPLETE/)
    await assert.rejects(directory.validateAssignmentCandidate('ambiguous', { ...options, firstAssignment: true }), /AMBIGUOUS/)
  }
  await assert.rejects(directory.validateAssignmentCandidate('head', {
    dependency: 'DSA', role: 'especialista', firstAssignment: true,
  }), /FUNCTION_MISMATCH/)
  await assert.rejects(directory.validateAssignmentCandidate('new', {
    dependency: 'DTI', role: 'especialista', firstAssignment: true,
  }), /DEPENDENCY_MISMATCH/)
})
