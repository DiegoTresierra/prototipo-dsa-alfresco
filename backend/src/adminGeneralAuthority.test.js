import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveAuthenticatedApplicationRole, resolvePersistedOfficeDirector, verifyAdminGeneralIdentity, revalidateAdminGeneralSession } from './adminGeneralAuthority.js'

const settings = {
  alfrescoTarget: 'https://alfresco.example.invalid',
  distributionService: { username: 'directory-reader', password: 'x' },
  adminGeneral: { pilotUserId: 'pilot-admin-test', administratorsGroupId: 'GROUP_TEST_ADMINISTRATORS' },
  groupMappings: { dependencies: { DSA: 'GROUP_DSA' }, functions: { direccion: 'GROUP_DIRECTION' } },
}

function fixtureFetch({ adminMember = true, adminEnabled = true, adminCapability = true } = {}) {
  return async (url, options = {}) => {
    const path = new URL(url).pathname
    if (path.endsWith('/people/-me-')) {
      const isDirectoryReader = options.headers.Authorization.startsWith('Basic ')
      return Response.json({ entry: isDirectoryReader
        ? { id: 'directory-reader', enabled: true, capabilities: { isAdmin: false } }
        : { id: 'pilot-admin-test', enabled: adminEnabled, capabilities: { isAdmin: adminCapability } } })
    }
    if (path.endsWith('/groups/TEST_ADMINISTRATORS/children')) return Response.json({
      data: adminMember ? [{ shortName: 'pilot-admin-test', authorityType: 'USER' }] : [],
      paging: { skipCount: 0, totalItems: adminMember ? 1 : 0 },
    })
    if (path.endsWith('/people/pilot-admin-test')) return Response.json({ entry: {
      id: 'pilot-admin-test', enabled: adminEnabled, capabilities: { isAdmin: adminCapability },
    } })
    return Response.json({}, { status: 404 })
  }
}

test('only the explicitly approved active Alfresco administrator with current group membership is recognized', async () => {
  const identity = { id: 'pilot-admin-test', enabled: true, capabilities: { isAdmin: true } }
  assert.equal(await verifyAdminGeneralIdentity(settings, identity, fixtureFetch()), true)
  assert.deepEqual(await resolveAuthenticatedApplicationRole(settings, identity, [], fixtureFetch()), {
    roleId: 'admin-general', dependency: null, functionalRole: 'administrador-general', authorizationStatus: 'active',
  })
  assert.equal(await verifyAdminGeneralIdentity(settings, { ...identity, id: 'Other_Admin' }, fixtureFetch()), false)
  assert.equal((await resolveAuthenticatedApplicationRole(settings, { ...identity, id: 'Other_Admin' }, ['GROUP_ALFRESCO_ADMINISTRATORS'], fixtureFetch())).authorizationStatus, 'incomplete')
  assert.equal(await verifyAdminGeneralIdentity(settings, { ...identity, enabled: false }, fixtureFetch()), false)
  assert.equal(await verifyAdminGeneralIdentity(settings, { ...identity, capabilities: { isAdmin: false } }, fixtureFetch()), false)
  assert.equal(await verifyAdminGeneralIdentity(settings, identity, fixtureFetch({ adminMember: false })), false)
})

test('administrator session is revalidated against Alfresco identity and group membership', async () => {
  const session = { alfresco: { id: 'pilot-admin-test' }, authorization: 'Bearer fixture',
    authorizationStatus: 'active', roleId: 'admin-general' }
  const person = await revalidateAdminGeneralSession(settings, session, fixtureFetch())
  assert.equal(person.id, 'pilot-admin-test')
  await assert.rejects(revalidateAdminGeneralSession(settings, { ...session, roleId: 'director-dsa' }, fixtureFetch()),
    { code: 'ADMIN_GENERAL_FORBIDDEN' })
})

test('ambiguous office memberships cannot be overridden by a persisted Director and former directors are revoked', async () => {
  const officeContainer = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const officeSettings = { ...settings, adminGeneral: { ...settings.adminGeneral, officesContainerNodeId: officeContainer },
    groupMappings: { dependencies: { DSA: 'GROUP_GD_DSA', DTI: 'GROUP_GD_DTI' }, functions: { direccion: 'GROUP_GD_DIRECCION' } } }
  const person = { id: 'new-director', enabled: true, capabilities: { isAdmin: false } }
  const groups = ['GROUP_GD_DSA', 'GROUP_GD_TST', 'GROUP_GD_DIRECCION']
  const fetchImpl = async url => {
    const path = new URL(url).pathname
    if (path.endsWith('/people/-me-')) return Response.json({ entry: { id: 'directory-reader', enabled: true, capabilities: { isAdmin: false } } })
    if (path.endsWith(`/nodes/${officeContainer}`)) return Response.json({ entry: { id: officeContainer, name: 'Oficinas_Institucionales', nodeType: 'cm:folder', isFolder: true } })
    if (path.endsWith(`/nodes/${officeContainer}/children`)) return Response.json({ list: { entries: [
      { entry: { id: 'dsa-office', parentId: officeContainer, nodeType: 'gdo:oficina', properties: {
        'gdo:oficinaActiva': true, 'gdo:codigoOficina': 'DSA', 'gdo:grupoOficina': 'GROUP_GD_DSA', 'gdo:directorOficina': 'legacy-dsa-director',
      } } },
      { entry: { id: 'office-node', parentId: officeContainer, nodeType: 'gdo:oficina', properties: {
        'gdo:oficinaActiva': true, 'gdo:codigoOficina': 'TST', 'gdo:grupoOficina': 'GROUP_GD_TST', 'gdo:directorOficina': 'new-director',
      } } },
    ], pagination: { skipCount: 0, hasMoreItems: false } } })
    return Response.json({}, { status: 404 })
  }
  const role = await resolveAuthenticatedApplicationRole(officeSettings, person, groups, fetchImpl)
  assert.equal(role.roleId, null)
  assert.equal(role.authorizationStatus, 'incomplete')
  const old = await resolveAuthenticatedApplicationRole(officeSettings, { ...person, id: 'old-director' }, groups, fetchImpl)
  assert.equal(old.authorizationStatus, 'incomplete')
  assert.equal(old.roleId, null)
  const authority = await resolvePersistedOfficeDirector(officeSettings, person, groups, {
    roleId: 'director-dsa', dependency: 'DSA', functionalRole: 'direccion', authorizationStatus: 'active',
  }, fetchImpl)
  assert.equal(authority.overrides, true)
  assert.equal(authority.identity, null)
})
