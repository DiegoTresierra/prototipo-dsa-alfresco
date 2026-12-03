import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveAuthenticatedApplicationRole, verifyAdminGeneralIdentity, revalidateAdminGeneralSession } from './adminGeneralAuthority.js'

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
