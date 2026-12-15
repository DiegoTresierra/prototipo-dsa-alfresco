import assert from 'node:assert/strict'
import { installOfficeCatalog } from './officeCatalog.js'
import { withOfficeScope } from './officeScope.js'
import { resolveAuthenticatedApplicationRole } from './adminGeneralAuthority.js'
import { officeReceiptTarget } from './recipientDirectory.js'
import test from 'node:test'
import { createAdminGeneralService, validateOffice } from './adminGeneralService.js'

const officeContainer = 'aaaa1111-1111-4111-8111-111111111111'
const auditContainer = 'bbbb2222-2222-4222-8222-222222222222'
const modelProperties = ['codigoOficina', 'siglaOficina', 'nombreOficina', 'descripcionOficina', 'grupoOficina', 'directorOficina', 'oficinaActiva']
const auditProperties = ['accionAdministrativa', 'usuarioResponsable', 'oficinaAfectada', 'usuarioAfectado', 'fechaOperacion', 'valorAnterior', 'valorNuevo', 'resultadoOperacion', 'detalleOperacion']
const settings = { alfrescoTarget: 'https://alfresco-dev.uandina.edu.pe', groupMappings: { dependencies: { DSA: 'GROUP_GD_DSA', DTI: 'GROUP_GD_DTI' } }, adminGeneral: { officesContainerNodeId: officeContainer, auditContainerNodeId: auditContainer } }

test('office input validates institutional identifiers and prevents active state by default', () => {
  const office = validateOffice({ codigoOficina: 'TEST_1', siglaOficina: 'TST', nombreOficina: 'Unidad de prueba', grupoOficina: 'GROUP_GD_DSA' })
  assert.equal(office.oficinaActiva, false)
  assert.throws(() => validateOffice({ ...office, siglaOficina: 'TST<svg>' }), /ADMIN_GENERAL_OFFICE/)
  assert.throws(() => validateOffice({ ...office, grupoOficina: 'GROUP_ALFRESCO_ADMINISTRATORS' }), /ADMIN_GENERAL_OFFICE/)
})

test('capabilities never report writes until the pilot lease and shared-writer gate are ready', async () => {
  const fetchImpl = async (url) => {
    if (url.includes(`/nodes/${officeContainer}?`)) return json({ entry: { id: officeContainer, name: 'Oficinas_Institucionales', nodeType: 'cm:folder', isFolder: true, allowableOperations: ['create'] } })
    if (url.includes(`/nodes/${auditContainer}?`)) return json({ entry: { id: auditContainer, name: 'Auditoria_Administrativa', nodeType: 'cm:folder', isFolder: true, allowableOperations: ['create'] } })
    if (url.includes('/service/api/classes/gdo_oficina')) return json({ properties: modelProperties.map(name => ({ name: `gdo:${name}` })) })
    if (url.includes('/service/api/classes/gdo_eventoAdministrativo')) return json({ properties: auditProperties.map(name => ({ name: `gdo:${name}` })) })
    throw new Error('unexpected test request')
  }
  const service = createAdminGeneralService({ settings, authorization: 'Basic test', fetchImpl, writesReady: false })
  const capabilities = await service.capabilities()
  assert.equal(capabilities.officesRead, true)
  assert.equal(capabilities.officeContainerCreateAllowed, true)
  assert.equal(capabilities.auditAppendAllowed, true)
  assert.equal(capabilities.pilotLeaseReady, false)
  assert.equal(capabilities.officeCreate, false)
  assert.equal(capabilities.officeEdit, false)
  assert.equal(capabilities.membershipManage, false)
  assert.equal(capabilities.directorAssign, false)
  await assert.rejects(service.createOffice({ codigoOficina: 'ABC', siglaOficina: 'ABC', nombreOficina: 'Oficina', grupoOficina: 'GROUP_GD_ABC' }, 'pilot-admin-test'), /ADMIN_GENERAL_WRITES_NOT_READY/)
})

test('director capability requires the configured, administrable functional group', async () => {
  const fetchImpl = async url => {
    if (url.includes(`/nodes/${officeContainer}?`)) return json({ entry: { id: officeContainer, name: 'Oficinas_Institucionales', nodeType: 'cm:folder', isFolder: true, allowableOperations: ['create'] } })
    if (url.includes(`/nodes/${auditContainer}?`)) return json({ entry: { id: auditContainer, name: 'Auditoria_Administrativa', nodeType: 'cm:folder', isFolder: true, allowableOperations: ['create'] } })
    if (url.includes('/service/api/classes/gdo_oficina')) return json({ properties: modelProperties.map(name => ({ name: `gdo:${name}` })) })
    if (url.includes('/service/api/classes/gdo_eventoAdministrativo')) return json({ properties: auditProperties.map(name => ({ name: `gdo:${name}` })) })
    if (url.includes('/groups/GROUP_GD_DIRECCION/members')) return json({ list: { entries: [], pagination: { hasMoreItems: false, skipCount: 0 } } })
    if (url.includes('/groups/GROUP_GD_DIRECCION')) return json({ entry: { id: 'GROUP_GD_DIRECCION' } })
    if (url.includes('/people/-me-')) return json({ entry: { id: 'directory-reader', enabled: true, capabilities: { isAdmin: false } } })
    if (url.includes(`/nodes/${officeContainer}/children`)) return json({ list: { entries: [], pagination: { hasMoreItems: false, skipCount: 0 } } })
    throw new Error('unexpected test request')
  }
  const service = createAdminGeneralService({ settings: { ...settings, distributionService: { username: 'directory-reader', password: 'test' }, groupMappings: { ...settings.groupMappings, functions: { direccion: 'GROUP_GD_DIRECCION' } } }, authorization: 'Basic test', fetchImpl, writesReady: true })
  const capabilities = await service.capabilities()
  assert.equal(capabilities.officeCreate, true)
  assert.equal(capabilities.directorAssign, true)
})

test('legacy recovery assessment ignores unlinked historical events but checks every paginated event', async () => {
  const auditEvents = [
    { id: 'legacy-a', nodeType: 'gdo:eventoAdministrativo', properties: {
      'gdo:accionAdministrativa': 'CREAR_OFICINA:INICIADA', 'gdo:resultadoOperacion': 'INICIADA',
      'gdo:detalleOperacion': JSON.stringify({ phase: 'INICIADA' }),
    } },
    { id: 'completed-a', nodeType: 'gdo:eventoAdministrativo', properties: {
      'gdo:accionAdministrativa': 'CREAR_OFICINA:COMPLETADA', 'gdo:resultadoOperacion': 'COMPLETADA',
      'gdo:detalleOperacion': JSON.stringify({ operationId: 'office-op-0001', phase: 'COMPLETADA' }),
    } },
  ]
  const fetchImpl = async url => {
    const path = new URL(url).pathname
    if (path.endsWith('/service/api/classes/gdo_oficina')) return json({ properties: modelProperties.map(name => ({ name: `gdo:${name}` })) })
    if (path.endsWith('/service/api/classes/gdo_eventoAdministrativo')) return json({ properties: auditProperties.map(name => ({ name: `gdo:${name}` })) })
    if (path.endsWith(`/nodes/${auditContainer}`)) return json({ entry: { id: auditContainer, name: 'Auditoria_Administrativa', nodeType: 'cm:folder', isFolder: true } })
    if (path.endsWith(`/nodes/${auditContainer}/children`)) {
      const skipCount = Number(new URL(url).searchParams.get('skipCount') || 0)
      const entries = auditEvents.slice(skipCount, skipCount + 1)
      return json({ list: { entries: entries.map(entry => ({ entry })), pagination: {
        skipCount, hasMoreItems: skipCount + entries.length < auditEvents.length, totalItems: auditEvents.length,
      } } })
    }
    throw new Error(`unexpected request ${path}`)
  }
  const service = createAdminGeneralService({ settings, authorization: 'Bearer test', fetchImpl })
  const assessment = await service.assessLegacyLeaseRecovery()
  assert.equal(assessment.auditReadComplete, true)
  assert.equal(assessment.auditEventCount, 2)
  assert.equal(assessment.correlatedOperationCount, 1)
  assert.equal(assessment.unlinkedHistoricalEventCount, 1)
  assert.equal(assessment.pendingOperationCount, 0)
  assert.equal(assessment.safeToRecover, true)
})

test('administrative audit reading returns every page without merging or changing stored events', async () => {
  const stored = [
    { id: 'audit-start', name: 'start', nodeType: 'gdo:eventoAdministrativo', createdAt: '2026-12-15T10:00:00.000Z', properties: { 'gdo:accionAdministrativa': 'CREAR_OFICINA:INICIADA' } },
    { id: 'audit-done', name: 'done', nodeType: 'gdo:eventoAdministrativo', createdAt: '2026-12-15T10:00:02.000Z', properties: { 'gdo:accionAdministrativa': 'CREAR_OFICINA:COMPLETADA' } },
    { id: 'audit-legacy', name: 'legacy', nodeType: 'gdo:eventoAdministrativo', properties: { 'gdo:accionAdministrativa': 'EDITAR_OFICINA:COMPLETADA' } },
  ]
  const snapshot = structuredClone(stored)
  const fetchImpl = async url => {
    const parsed = new URL(url)
    if (parsed.pathname.endsWith(`/nodes/${auditContainer}`)) return json({ entry: { id: auditContainer, name: 'Auditoria_Administrativa', nodeType: 'cm:folder', isFolder: true } })
    if (parsed.pathname.endsWith(`/nodes/${auditContainer}/children`)) {
      const skipCount = Number(parsed.searchParams.get('skipCount') || 0)
      const entries = stored.slice(skipCount, skipCount + 2)
      return json({ list: { entries: entries.map(entry => ({ entry })), pagination: {
        skipCount, hasMoreItems: skipCount + entries.length < stored.length, totalItems: stored.length,
      } } })
    }
    throw new Error(`unexpected request ${parsed.pathname}`)
  }
  const service = createAdminGeneralService({ settings, authorization: 'Bearer audit-reader', fetchImpl })
  const events = await service.listAudit()
  assert.equal(events.length, 3)
  assert.deepEqual(new Set(events.map(item => item.id)), new Set(['audit-start', 'audit-done', 'audit-legacy']))
  assert.deepEqual(stored, snapshot)
})

test('legacy recovery assessment blocks unfinished operations and reports read-only office state', async () => {
  const office = { id: '33333333-3333-4333-8333-333333333333', parentId: officeContainer,
    name: 'GDO_OFICINA_TST', nodeType: 'gdo:oficina', properties: {
      'gdo:codigoOficina': 'TST', 'gdo:siglaOficina': 'TST', 'gdo:nombreOficina': 'Unidad TST',
      'gdo:descripcionOficina': '', 'gdo:grupoOficina': 'GROUP_GD_TST', 'gdo:oficinaActiva': false,
    } }
  const pending = { id: 'pending-a', nodeType: 'gdo:eventoAdministrativo', properties: {
    'gdo:accionAdministrativa': 'CREAR_OFICINA:INICIADA', 'gdo:resultadoOperacion': 'INICIADA',
    'gdo:oficinaAfectada': 'TST', 'gdo:valorNuevo': JSON.stringify({ codigoOficina: 'TST', siglaOficina: 'TST',
      nombreOficina: 'Unidad TST', grupoOficina: 'GROUP_GD_TST', oficinaActiva: false }),
    'gdo:detalleOperacion': JSON.stringify({ operationId: 'office-op-0002', phase: 'INICIADA' }),
  } }
  const fetchImpl = async url => {
    const path = new URL(url).pathname
    if (path.endsWith('/service/api/classes/gdo_oficina')) return json({ properties: modelProperties.map(name => ({ name: `gdo:${name}` })) })
    if (path.endsWith('/service/api/classes/gdo_eventoAdministrativo')) return json({ properties: auditProperties.map(name => ({ name: `gdo:${name}` })) })
    if (path.endsWith(`/nodes/${auditContainer}`)) return json({ entry: { id: auditContainer, name: 'Auditoria_Administrativa', nodeType: 'cm:folder', isFolder: true } })
    if (path.endsWith(`/nodes/${auditContainer}/children`)) return json({ list: { entries: [{ entry: pending }], pagination: { skipCount: 0, hasMoreItems: false } } })
    if (path.endsWith(`/nodes/${officeContainer}`)) return json({ entry: { id: officeContainer, name: 'Oficinas_Institucionales', nodeType: 'cm:folder', isFolder: true } })
    if (path.endsWith(`/nodes/${officeContainer}/children`)) return json({ list: { entries: [{ entry: office }], pagination: { skipCount: 0, hasMoreItems: false } } })
    if (path.endsWith('/groups/GROUP_GD_TST')) return json({ entry: { id: 'GROUP_GD_TST', zones: ['AUTH.ALF'], parentIds: [] } })
    throw new Error(`unexpected request ${path}`)
  }
  const service = createAdminGeneralService({ settings, authorization: 'Bearer test', fetchImpl })
  const assessment = await service.assessLegacyLeaseRecovery()
  assert.equal(assessment.safeToRecover, false)
  assert.equal(assessment.pendingOperationCount, 1)
  assert.equal(assessment.pendingOperations[0].resourceState, 'OFFICE_MATCHES_AUDIT')
})

test('office creation writes only through the injected Alfresco mock and appends audit phases', async () => {
  const nodes = new Map([
    [officeContainer, { id: officeContainer, name: 'Oficinas_Institucionales', nodeType: 'cm:folder', isFolder: true, allowableOperations: ['create'] }],
    [auditContainer, { id: auditContainer, name: 'Auditoria_Administrativa', nodeType: 'cm:folder', isFolder: true, allowableOperations: ['create'] }],
  ])
  const byParent = new Map([[officeContainer, []], [auditContainer, []]])
  let createdGroup
  let groupPosts = 0
  let loseCreatedOfficeResponse = false
  let otherOffice = false
  let dispatchRecords = []
  let assignmentRecords = []
  const membersByGroup = new Map()
  let failNextMembershipPost = false
  let membershipPosts = 0
  const model = name => ({ properties: (name === 'gdo_oficina' ? modelProperties : auditProperties).map(property => ({ name: `gdo:${property}` })) })
  const fetchImpl = async (url, options = {}) => {
    const path = new URL(url).pathname
    if (path.endsWith('/service/api/classes/gdo_oficina')) return json(model('gdo_oficina'))
    if (path.endsWith('/service/api/classes/gdo_eventoAdministrativo')) return json(model('gdo_eventoAdministrativo'))
    const childMatch = path.match(/\/nodes\/([^/]+)\/children$/)
    if (childMatch && options.method === 'GET') {
      const parent = decodeURIComponent(childMatch[1])
      return json({ list: { entries: (byParent.get(parent) || []).map(entry => ({ entry })), pagination: { hasMoreItems: false, skipCount: 0 } } })
    }
    const nodeMatch = path.match(/\/nodes\/([^/]+)$/)
    if (nodeMatch && options.method === 'GET') {
      const node = nodes.get(decodeURIComponent(nodeMatch[1]))
      return node ? json({ entry: node }) : json({}, 404)
    }
    if (nodeMatch && options.method === 'PUT') {
      const node = nodes.get(decodeURIComponent(nodeMatch[1]))
      if (!node) return json({}, 404)
      Object.assign(node.properties, JSON.parse(options.body).properties)
      return json({ entry: node })
    }
    if (path.endsWith('/groups/GROUP_GD_TST')) return json({ entry: { id: 'GROUP_GD_TST', allowableOperations: ['update'] } })
    if (path.endsWith('/groups/GROUP_GD_DIRECCION')) return json({ entry: { id: 'GROUP_GD_DIRECCION', allowableOperations: ['update'] } })
    if (path.endsWith('/groups/GROUP_GD_NEW')) return createdGroup ? json({ entry: { ...createdGroup, allowableOperations: ['update'] } }) : json({}, 404)
    const fixturePerson = { id: 'fixture-person', firstName: 'Fixture', lastName: 'Account', enabled: true, capabilities: { isAdmin: false } }
    const fixtureDirector = { id: 'fixture-director', firstName: 'Fixture', lastName: 'Director', enabled: true, capabilities: { isAdmin: false } }
    const page = entries => json({ list: { entries: entries.map(entry => ({ entry })), pagination: { hasMoreItems: false } } })
    if (path.endsWith('/people/fixture-person')) return json({ entry: fixturePerson })
    const directorMatch = path.match(/\/people\/([^/]+)$/)
    if (directorMatch && /^fixture-director(?:-[a-z]+)?$/.test(decodeURIComponent(directorMatch[1]))) {
      const id = decodeURIComponent(directorMatch[1])
      return json({ entry: { ...fixtureDirector, id } })
    }
    const personProfileMatch = path.match(/\/people\/([^/]+)$/)
    if (personProfileMatch) return json({}, 404)
    const personGroupMatch = path.match(/\/people\/([^/]+)\/groups$/)
    if (personGroupMatch) {
      const id = decodeURIComponent(personGroupMatch[1])
      if (id === 'fixture-person' && otherOffice) return page([{ id: 'GROUP_GD_DSA' }])
      return page([...membersByGroup].filter(([, members]) => members.some(member => member.id === id)).map(([groupId]) => ({ id: groupId })))
    }
    if (path.endsWith('/queries/people')) return page([fixturePerson])
    const membersMatch = path.match(/\/groups\/(GROUP_[^/]+)\/members$/)
    if (membersMatch) {
      const groupId = decodeURIComponent(membersMatch[1])
      const members = membersByGroup.get(groupId) || []
      if (options.method === 'POST') {
        membershipPosts += 1
        const member = JSON.parse(options.body)
        membersByGroup.set(groupId, [...members, member])
        if (failNextMembershipPost) { failNextMembershipPost = false; throw new Error('membership response lost') }
        return json({ entry: member }, 201)
      }
      assert.equal(options.method, 'GET')
      return page(members)
    }
    const deleteMemberMatch = path.match(/\/groups\/(GROUP_[^/]+)\/members\/PERSON\/([^/]+)$/)
    if (deleteMemberMatch && options.method === 'DELETE') {
      const groupId = decodeURIComponent(deleteMemberMatch[1])
      const id = decodeURIComponent(deleteMemberMatch[2])
      membersByGroup.set(groupId, (membersByGroup.get(groupId) || []).filter(member => member.id !== id))
      return json({}, 204)
    }
    if (path.endsWith('/groups') && options.method === 'POST') {
      const body = JSON.parse(options.body)
      assert.equal(body.id, 'GD_NEW')
      assert.equal(body.parentIds, undefined)
      assert.equal(byParent.get(auditContainer).at(-1).properties['gdo:resultadoOperacion'], 'INICIADA')
      groupPosts += 1
      createdGroup = { id: 'GROUP_GD_NEW', displayName: body.displayName, zones: ['APP.DEFAULT', 'AUTH.ALF'], parentIds: [], allowableOperations: ['update'] }
      membersByGroup.set('GROUP_GD_NEW', [])
      throw new Error('group creation response lost')
    }
    if (childMatch && options.method === 'POST') {
      const parent = decodeURIComponent(childMatch[1])
      const body = JSON.parse(options.body)
      const entry = { id: parent === officeContainer ? (body.name.endsWith('_ALT') ? '44444444-4444-4444-8444-444444444444' : body.name.endsWith('_NEW') ? '33333333-3333-4333-8333-333333333333' : '11111111-1111-4111-8111-111111111111') : `22222222-2222-4222-8222-${String((byParent.get(parent) || []).length + 1).padStart(12, '0')}`,
        parentId: parent, name: body.name, nodeType: body.nodeType, createdAt: '2026-12-14T12:00:00.000Z', isFolder: body.nodeType === 'gdo:oficina',
        properties: body.properties, allowableOperations: ['update'] }
      nodes.set(entry.id, entry)
      byParent.get(parent).push(entry)
      if (parent === officeContainer && loseCreatedOfficeResponse) {
        loseCreatedOfficeResponse = false
        throw new Error('office creation response lost')
      }
      return json({ entry }, 201)
    }
    throw new Error(`unexpected mock request ${options.method || 'GET'} ${path}`)
  }
  const service = createAdminGeneralService({ settings: { ...settings, groupMappings: { dependencies: { TST: 'GROUP_GD_TST', DSA: 'GROUP_GD_DSA' }, functions: { direccion: 'GROUP_GD_DIRECCION' } } }, authorization: 'Basic test', fetchImpl, writesReady: true, readAssignments: async () => assignmentRecords, readUnits: async () => [], readDispatches: async () => dispatchRecords })
  const actor = 'pilot-admin-test'
  const input = { nombreOficina: 'Oficina de prueba' }
  await assert.rejects(service.createOffice({ ...input, siglaOficina: ' ' }, actor), /ADMIN_GENERAL_OFFICE_ACRONYM_INVALID/)
  await assert.rejects(service.createOffice({ ...input, siglaOficina: 'TS/T' }, actor), /ADMIN_GENERAL_OFFICE_ACRONYM_INVALID/)
  await assert.rejects(service.createOffice({ ...input, siglaOficina: 'NODIR' }, actor), /ADMIN_GENERAL_OFFICE_DIRECTOR_REQUIRED/)
  const unauthorized = createAdminGeneralService({ settings, authorization: 'Basic test', fetchImpl, writesReady: true })
  await assert.rejects(unauthorized.createOffice({ ...input, siglaOficina: 'tst', directorOficina: 'fixture-director' }, actor), /ADMIN_GENERAL_GROUP_NOT_APPROVED_FOR_LINKING/)
  assert.equal(byParent.get(officeContainer).length, 0)
  assert.equal(byParent.get(auditContainer).length, 0)
  const created = await service.createOffice({ operationId: 'op-test-1', codigoOficina: 'OTHER', siglaOficina: ' tst ', nombreOficina: 'Oficina de prueba', grupoOficina: 'GROUP_GD_OTHER', directorOficina: 'fixture-director' }, 'pilot-admin-test')
  assert.equal(created.codigoOficina, 'TST')
  assert.equal(created.siglaOficina, 'TST')
  assert.equal(created.grupoOficina, 'GROUP_GD_TST')
  assert.equal(created.registeredAt, '2026-12-14T12:00:00.000Z')
  assert.equal(created.oficinaActiva, false)
  assert.equal(created.directorOficina, 'fixture-director')
  await assert.rejects(service.createOffice({ ...input, siglaOficina: 'tst', directorOficina: 'fixture-director' }, actor), /ADMIN_GENERAL_OFFICE_DUPLICATE/)
  await assert.rejects(service.updateOffice(created.id, { siglaOficina: 'NEW' }, actor), /ADMIN_GENERAL_OFFICE_IDENTITY_CHANGE_NOT_SUPPORTED/)
  assert.deepEqual(byParent.get(auditContainer).filter(entry => entry.properties['gdo:accionAdministrativa']?.startsWith('CREAR_OFICINA:')).map(entry => entry.properties['gdo:resultadoOperacion']), ['INICIADA', 'COMPLETADA'])
  const newOffice = { ...input, directorOficina: 'fixture-director-new', siglaOficina: 'new', operationId: 'op-new-office' }
  await assert.rejects(service.createOffice(newOffice, actor), /ADMIN_GENERAL_ALFRESCO_UNAVAILABLE/)
  assert.equal(groupPosts, 1)
  assert.equal(byParent.get(officeContainer).length, 1)
  await assert.rejects(service.createOffice({ ...newOffice, operationId: 'other-office-operation' }, actor), /ADMIN_GENERAL_GROUP_NOT_APPROVED_FOR_LINKING/)
  loseCreatedOfficeResponse = true
  await assert.rejects(service.createOffice(newOffice, actor), /ADMIN_GENERAL_ALFRESCO_UNAVAILABLE/)
  const recovered = await service.createOffice(newOffice, actor)
  assert.equal(recovered.grupoOficina, 'GROUP_GD_NEW')
  assert.equal(recovered.oficinaActiva, false)
  assert.equal(groupPosts, 1)
  assert.equal(byParent.get(officeContainer).length, 2)
  membersByGroup.set('GROUP_GD_DSA', [{ memberType: 'PERSON', id: 'fixture-director-second' }])
  const changedDirector = await service.assignDirector('NEW', { directorOficina: 'fixture-director-second', operationId: 'op-change-director' }, actor)
  assert.equal(changedDirector.directorOficina, 'fixture-director-second')
  assert.ok(membersByGroup.get('GROUP_GD_NEW').some(member => member.id === 'fixture-director-new'))
  assert.ok(membersByGroup.get('GROUP_GD_NEW').some(member => member.id === 'fixture-director-second'))
  assert.ok(!membersByGroup.get('GROUP_GD_DIRECCION').some(member => member.id === 'fixture-director-new'))
  assert.ok(membersByGroup.get('GROUP_GD_DIRECCION').some(member => member.id === 'fixture-director-second'))
  await assert.rejects(service.assignDirector('NEW', { directorOficina: 'fixture-director-second', operationId: 'op-same-director' }, actor), /ADMIN_GENERAL_DIRECTOR_UNCHANGED/)
  dispatchRecords = [{ recipients: [{ userId: 'fixture-director-second', status: 'ASIGNADO' }] }]
  await assert.rejects(service.assignDirector('NEW', { directorOficina: 'fixture-person', operationId: 'op-pending-director' }, actor), /ADMIN_GENERAL_DIRECTOR_RESPONSIBILITIES/)
  assert.equal((await service.listOffices()).find(item => item.codigoOficina === 'NEW').directorOficina, 'fixture-director-second')
  dispatchRecords = []
  const phases = byParent.get(auditContainer).filter(entry => entry.properties['gdo:oficinaAfectada'] === 'NEW' && entry.properties['gdo:accionAdministrativa']?.startsWith('CREAR_OFICINA:'))
  assert.deepEqual(phases.map(entry => entry.properties['gdo:accionAdministrativa']),
    ['CREAR_OFICINA:INICIADA', 'CREAR_OFICINA:PARCIAL', 'CREAR_OFICINA:GRUPO_CREADO', 'CREAR_OFICINA:COMPLETADA'])
  assert.ok(phases[2].properties['gdo:detalleOperacion'].includes(createdGroup.displayName))
  const participant = { userId: 'fixture-person', operationId: 'op-add-member' }
  assert.equal((await service.officeMembers('NEW')).canAdd, true)
  assert.deepEqual((await service.participantCandidates('NEW', 'fixture')).map(person => person.id), ['fixture-person'])
  otherOffice = true
  const crossOfficeService = createAdminGeneralService({ settings, authorization: 'Basic test', fetchImpl, writesReady: true })
  await assert.rejects(crossOfficeService.addParticipant('NEW', participant, actor), /ADMIN_GENERAL_PARTICIPANT_OTHER_OFFICE/)
  otherOffice = false
  failNextMembershipPost = true
  await assert.rejects(service.addParticipant('NEW', participant, actor), /ADMIN_GENERAL_ALFRESCO_UNAVAILABLE/)
  assert.equal((await service.addParticipant('NEW', participant, actor)).id, 'fixture-person')
  assert.deepEqual((await service.officeMembers('NEW')).members,
    [{ id: 'fixture-director-new', name: 'Fixture Director', enabled: true }, { id: 'fixture-director-second', name: 'Fixture Director', enabled: true }, { id: 'fixture-person', name: 'Fixture Account', enabled: true }])
  assert.equal((await service.officeMembers('NEW', { summary: true })).count, 3)
  assert.deepEqual(await service.participantCandidates('NEW', 'fixture'), [])
  await assert.rejects(service.addParticipant('NEW', { ...participant, operationId: 'op-duplicate' }, actor), /ADMIN_GENERAL_PARTICIPANT_DUPLICATE/)
  assert.ok(membershipPosts >= 3)
  assert.deepEqual(await service.officeRemovalStatus('NEW', 'fixture-person', async () => [{ userId: 'fixture-person' }]),
    { allowed: false, reason: 'ADMIN_GENERAL_PARTICIPANT_RESPONSIBILITIES' })
  assert.deepEqual(await service.officeRemovalStatus('NEW', 'fixture-person', async () => []),
    { allowed: false, reason: 'ADMIN_GENERAL_DOCUMENT_COVERAGE_REQUIRED' })
  const officeRemoval = await service.officeRemovalStatus('NEW')
  assert.equal(officeRemoval.allowed, false)
  assert.ok(officeRemoval.blockers.includes('ADMIN_GENERAL_OFFICE_MEMBERS_MUST_BE_REASSIGNED'))
  assert.equal(officeRemoval.checks.retireableState.status, 'VERIFIED')
  await assert.rejects(service.retireOffice('NEW', actor, { operationId: 'retire-test-0001' }), /ADMIN_GENERAL_OFFICE_MEMBERS_MUST_BE_REASSIGNED/)
  assert.equal(byParent.get(auditContainer).some(entry => entry.properties['gdo:accionAdministrativa']?.startsWith('RETIRAR_OFICINA:')), false)
  const membershipAudit = byParent.get(auditContainer).filter(entry => entry.properties['gdo:usuarioAfectado'] === 'fixture-person')
  assert.deepEqual(membershipAudit.map(entry => entry.properties['gdo:accionAdministrativa']),
    ['INCORPORAR_PARTICIPANTE:INICIADA', 'INCORPORAR_PARTICIPANTE:PARCIAL', 'INCORPORAR_PARTICIPANTE:COMPLETADA'])
  // Complete a previous inactive registration, including a lost folder POST response.
  const root = 'aaaaaaaa-1111-4111-8111-111111111111'
  const folders = []
  let lose = true
  let altGroup
  const api = async (url, options) => {
    const { pathname, searchParams } = new URL(url)
    if (pathname.endsWith('/groups/GROUP_GD_ALT')) return altGroup ? json({ entry: altGroup }) : json({}, 404)
    if (pathname.endsWith('/groups') && options.method === 'POST') {
      const group = JSON.parse(options.body)
      assert.equal(group.id, 'GD_ALT')
      assert.equal(altGroup, undefined)
      altGroup = { id: 'GROUP_GD_ALT', displayName: group.displayName, zones: ['APP.DEFAULT', 'AUTH.ALF'], parentIds: [] }
      return json({ entry: altGroup }, 201)
    }
    if (pathname.endsWith('/people/-me-')) return json({ entry: { id: 'reader', enabled: true, capabilities: { isAdmin: false } } })
    const group = pathname.match(/service\/api\/groups\/(.+)\/children$/)
    if (group) {
      const data = (membersByGroup.get('GROUP_' + group[1]) || []).map(m => ({ authorityType: 'USER', shortName: m.id }))
      return json({ data, paging: { totalItems: data.length, skipCount: 0 } })
    }
    if (pathname.endsWith('/groups/GROUP_GD_ESPECIALISTA')) return json({ entry: { id: 'GROUP_GD_ESPECIALISTA' } })
    const match = pathname.match(/nodes\/([^/]+)(?:\/children)?$/)
    const key = match?.[1]
    if (key === root || folders.some(f => f.id === key)) {
      if (options.method === 'POST') {
        const entry = { ...JSON.parse(options.body), id: crypto.randomUUID(), parentId: key, isFolder: true,
          permissions: { isInheritanceEnabled: true }, allowableOperations: ['update', 'create', 'updatePermissions'] }
        folders.push(entry)
        if (lose && entry.name === 'Emitidos') { lose = false; throw new Error('lost') }
        return json({ entry }, 201)
      }
      if (options.method === 'PUT') {
        const entry = folders.find(f => f.id === key)
        entry.permissions = JSON.parse(options.body).permissions
        return json({ entry })
      }
      const entry = folders.find(f => f.parentId === key && f.name === searchParams.get('relativePath'))
      return entry ? json({ entry }) : json({}, 404)
    }
    return fetchImpl(url, options)
  }
  const runtime = () => ({ ...settings, adminGeneral: { ...settings.adminGeneral, documentRootId: root },
    distributionService: { username: 'reader', password: 'fixture' },
    groupMappings: { dependencies: { DSA: 'GROUP_GD_DSA' }, functions: { direccion: 'GROUP_GD_DIRECCION',
      'jefe-unidad': 'GROUP_GD_JEFE_UNIDAD', especialista: 'GROUP_GD_ESPECIALISTA' } },
    officeInboxNodeIds: { DSA: { emitidos: 'source' } }, officeGroupIds: { DSA: 'GROUP_GD_DSA' },
    officialEmission: { draftFolders: {}, directTypes: { DSA: ['OFICIO'] } }, proposalFolderNodeIds: {},
    dispatchPilot: { writeProfile: 'continuous-emission' },
    documentWriteAcceptance: { folderIds: new Set(['source']), readOnlyDocumentIds: new Set(), allowedEmissionCodes: new Set(['DSA-*']) } })
  const options = { settings: runtime(), authorization: 'Basic test', fetchImpl: api, writesReady: true, provisioningReady: true,
    readAssignments: async () => [], readDispatches: async () => [] }
  const admin = createAdminGeneralService(options)
  await admin.addParticipant('NEW', { ...participant, operationId: 'op-role-specialist', functionalRole: 'especialista' }, actor)
  assert.equal(membersByGroup.get('GROUP_GD_ESPECIALISTA')[0].id, 'fixture-person')
  await assert.rejects(admin.addParticipant('NEW', { ...participant, functionalRole: 'jefe-unidad' }, actor), /RESPONSIBILITIES/)
  const activate = () => admin.provisionOffice('NEW', { operationId: 'op-activate' }, actor)
  await assert.rejects(activate(), /OFFICE_DIRECTOR_MEMBERSHIP_INVALID/)
  membersByGroup.delete('GROUP_GD_DSA')
  await assert.rejects(activate(), /ALFRESCO_UNAVAILABLE/)
  assert.equal((await installOfficeCatalog(runtime(), api)()).officeInboxNodeIds.NEW, undefined)
  assert.equal((await activate()).oficinaActiva, true)
  assert.equal((await activate()).oficinaActiva, true)
  assert.equal(folders.length, 7)
  assert.equal(groupPosts, 1)
  const restored = runtime()
  const snapshot = installOfficeCatalog(restored, api)
  await withOfficeScope(await snapshot(), async () => {
    const dirs = restored.officeInboxNodeIds.NEW
    assert.equal(officeReceiptTarget(restored, 'DSA', 'NEW').destination, dirs.porAtender)
    assert.equal(restored.officialEmission.draftFolders.NEW, dirs.borradores)
    assert.equal(restored.documentWriteAcceptance.allowedEmissionCodes.has('NEW-*'), true)
    const user = { id: 'fixture-director-second', enabled: true }
    const groups = ['GROUP_GD_NEW', 'GROUP_GD_DIRECCION']
    assert.equal((await resolveAuthenticatedApplicationRole(restored, user, groups, api)).roleId, 'director-new')
    assert.equal((await resolveAuthenticatedApplicationRole(restored, user, [...groups, 'GROUP_GD_DSA'], api)).roleId, null)
    const employee = { id: 'fixture-person', enabled: true }
    const specialist = ['GROUP_GD_NEW', 'GROUP_GD_ESPECIALISTA']
    assert.equal((await resolveAuthenticatedApplicationRole(restored, employee, specialist, api)).roleId, null)
    restored.resolveActiveUnit = async () => ({ id: 'unit' })
    assert.equal((await resolveAuthenticatedApplicationRole(restored, employee, specialist, api)).roleId, 'especialista-new')
  })
  assert.equal(restored.officeInboxNodeIds.NEW, undefined)
  const fresh = { operationId: 'new-auto-provision', nombreOficina: 'Otra oficina', siglaOficina: 'ALT',
    directorOficina: 'fixture-director-alt' }
  const active = await admin.createOffice(fresh, actor)
  assert.equal(active.oficinaActiva, true)
  assert.equal((await admin.createOffice(fresh, actor)).id, active.id)
  assert.equal(folders.length, 14)
  assert.deepEqual((await snapshot()).dynamicGroups.sort(), ['ALT', 'NEW'])
  folders[0].permissions.locallySet.push({ authorityId: 'GROUP_EVERYONE', name: 'Consumer' })
  assert.equal((await snapshot()).officeInboxNodeIds.NEW, undefined)

  membersByGroup.set('GROUP_GD_NEW', [...membersByGroup.get('GROUP_GD_NEW'), { id: 'GROUP_GD_NESTED', memberType: 'GROUP' }])
  membersByGroup.set('GROUP_GD_NESTED', [
    { id: 'fixture-person', memberType: 'PERSON' },
    { id: 'fixture-unassigned', name: 'Cuenta sin función', memberType: 'PERSON' },
  ])
  const expanded = await service.officeMembers('NEW')
  assert.equal(expanded.nestedGroups, true)
  assert.deepEqual(expanded.members.map(person => person.id).sort(), ['fixture-director-new', 'fixture-director-second', 'fixture-person', 'fixture-unassigned'].sort())
  assert.equal((await service.officeMembers('NEW', { summary: true })).count, 4)
})

test('existing DSA link is previewed from configured folders and persists only catalog plus audit nodes', async () => {
  const folders = { emitidos: '33333333-3333-4333-8333-333333333333', porAtender: '44444444-4444-4444-8444-444444444444', porConocimiento: '55555555-5555-4555-8555-555555555555' }
  const fullSettings = { ...settings, groupMappings: { dependencies: { DSA: 'GROUP_GD_DSA' } }, officeGroupIds: { DSA: 'GROUP_GD_DSA' },
    officeInboxNodeIds: { DSA: folders }, hierarchyReadStorage: 'alfresco', hierarchyService: { storage: 'alfresco',
      containerNodeId: '66666666-6666-4666-8666-666666666666', auditContainerNodeId: '77777777-7777-4777-8777-777777777777' } }
  const nodes = new Map([
    [officeContainer, { id: officeContainer, name: 'Oficinas_Institucionales', nodeType: 'cm:folder', isFolder: true, allowableOperations: ['create'] }],
    [auditContainer, { id: auditContainer, name: 'Auditoria_Administrativa', nodeType: 'cm:folder', isFolder: true, allowableOperations: ['create'] }],
    ...Object.values(folders).map(id => [id, { id, nodeType: 'cm:folder', isFolder: true, allowableOperations: [] }]),
  ])
  const byParent = new Map([[officeContainer, []], [auditContainer, []]])
  const fetchImpl = async (url, options = {}) => {
    const path = new URL(url).pathname
    if (path.endsWith('/service/api/classes/gdo_oficina')) return json({ properties: modelProperties.map(name => ({ name: `gdo:${name}` })) })
    if (path.endsWith('/service/api/classes/gdo_eventoAdministrativo')) return json({ properties: auditProperties.map(name => ({ name: `gdo:${name}` })) })
    const childMatch = path.match(/\/nodes\/([^/]+)\/children$/)
    if (childMatch && options.method === 'GET') {
      const parent = decodeURIComponent(childMatch[1])
      return json({ list: { entries: (byParent.get(parent) || []).map(entry => ({ entry })), pagination: { hasMoreItems: false, skipCount: 0 } } })
    }
    const nodeMatch = path.match(/\/nodes\/([^/]+)$/)
    if (nodeMatch && options.method === 'GET') {
      const node = nodes.get(decodeURIComponent(nodeMatch[1]))
      return node ? json({ entry: node }) : json({}, 404)
    }
    if (path.endsWith('/groups/GROUP_GD_DSA')) return json({ entry: { id: 'GROUP_GD_DSA' } })
    if (childMatch && options.method === 'POST') {
      const parent = decodeURIComponent(childMatch[1])
      const body = JSON.parse(options.body)
      const entry = { id: parent === officeContainer ? '88888888-8888-4888-8888-888888888888' : `99999999-9999-4999-8999-${String((byParent.get(parent) || []).length + 1).padStart(12, '0')}`,
        parentId: parent, name: body.name, nodeType: body.nodeType, isFolder: body.nodeType === 'gdo:oficina', properties: body.properties, allowableOperations: ['update'] }
      nodes.set(entry.id, entry); byParent.get(parent).push(entry)
      return json({ entry }, 201)
    }
    throw new Error(`unexpected mock request ${options.method || 'GET'} ${path}`)
  }
  const service = createAdminGeneralService({ settings: fullSettings, authorization: 'Basic test', fetchImpl, writesReady: true })
  const plan = await service.planExistingOfficeLinks()
  assert.equal(plan.find(item => item.code === 'DSA').status, 'READY')
  assert.equal(plan.find(item => item.code === 'DTI').status, 'BLOCKED')
  const result = await service.linkExistingOffices('pilot-admin-test', ['DSA'])
  assert.equal(result[0].status, 'LINKED')
  assert.equal(result[0].office.oficinaActiva, true)
  assert.equal(byParent.get(auditContainer).length, 2)
  assert.equal(byParent.get(officeContainer).length, 1)
})

function json(value, status = 200) {
  return { ok: status < 400, status, json: async () => value }
}
