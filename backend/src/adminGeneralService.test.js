import assert from 'node:assert/strict'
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
  const participants = []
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
    if (path.endsWith('/groups/GROUP_GD_TST')) return json({ entry: { id: 'GROUP_GD_TST' } })
    if (path.endsWith('/groups/GROUP_GD_NEW')) return createdGroup ? json({ entry: createdGroup }) : json({}, 404)
    const fixturePerson = { id: 'fixture-person', firstName: 'Fixture', lastName: 'Account', enabled: true, capabilities: { isAdmin: false } }
    const page = entries => json({ list: { entries: entries.map(entry => ({ entry })), pagination: { hasMoreItems: false } } })
    if (path.endsWith('/people/fixture-person')) return json({ entry: fixturePerson })
    if (path.endsWith('/people/fixture-person/groups')) return page(otherOffice ? [{ id: 'GROUP_GD_DSA' }] : participants.length ? [{ id: 'GROUP_GD_NEW' }] : [])
    if (path.endsWith('/queries/people')) return page([fixturePerson])
    if (path.endsWith('/groups/GROUP_GD_NEW/members')) {
      if (options.method === 'POST') {
        membershipPosts += 1
        assert.deepEqual(JSON.parse(options.body), { id: 'fixture-person', memberType: 'PERSON' })
        participants.push({ id: 'fixture-person', memberType: 'PERSON' })
        throw new Error('membership response lost')
      }
      assert.equal(options.method, 'GET')
      return page(participants)
    }
    if (path.endsWith('/groups') && options.method === 'POST') {
      const body = JSON.parse(options.body)
      assert.equal(body.id, 'GD_NEW')
      assert.equal(body.parentIds, undefined)
      assert.equal(byParent.get(auditContainer).at(-1).properties['gdo:resultadoOperacion'], 'INICIADA')
      groupPosts += 1
      createdGroup = { id: 'GROUP_GD_NEW', displayName: body.displayName, zones: ['APP.DEFAULT', 'AUTH.ALF'], parentIds: [] }
      throw new Error('group creation response lost')
    }
    if (childMatch && options.method === 'POST') {
      const parent = decodeURIComponent(childMatch[1])
      const body = JSON.parse(options.body)
      const entry = { id: parent === officeContainer ? (body.name.endsWith('_NEW') ? '33333333-3333-4333-8333-333333333333' : '11111111-1111-4111-8111-111111111111') : `22222222-2222-4222-8222-${String((byParent.get(parent) || []).length + 1).padStart(12, '0')}`,
        parentId: parent, name: body.name, nodeType: body.nodeType, isFolder: body.nodeType === 'gdo:oficina',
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
  const service = createAdminGeneralService({ settings: { ...settings, groupMappings: { dependencies: { TST: 'GROUP_GD_TST' } } }, authorization: 'Basic test', fetchImpl, writesReady: true })
  const actor = 'pilot-admin-test'
  const input = { nombreOficina: 'Oficina de prueba' }
  await assert.rejects(service.createOffice({ ...input, siglaOficina: ' ' }, actor), /ADMIN_GENERAL_OFFICE_ACRONYM_INVALID/)
  await assert.rejects(service.createOffice({ ...input, siglaOficina: 'TS/T' }, actor), /ADMIN_GENERAL_OFFICE_ACRONYM_INVALID/)
  const unauthorized = createAdminGeneralService({ settings, authorization: 'Basic test', fetchImpl, writesReady: true })
  await assert.rejects(unauthorized.createOffice({ ...input, siglaOficina: 'tst' }, actor), /ADMIN_GENERAL_GROUP_NOT_APPROVED_FOR_LINKING/)
  assert.equal(byParent.get(officeContainer).length, 0)
  assert.equal(byParent.get(auditContainer).length, 0)
  const created = await service.createOffice({ operationId: 'op-test-1', codigoOficina: 'OTHER', siglaOficina: ' tst ', nombreOficina: 'Oficina de prueba', grupoOficina: 'GROUP_GD_OTHER' }, 'pilot-admin-test')
  assert.equal(created.codigoOficina, 'TST')
  assert.equal(created.siglaOficina, 'TST')
  assert.equal(created.grupoOficina, 'GROUP_GD_TST')
  assert.equal(created.oficinaActiva, false)
  await assert.rejects(service.createOffice({ ...input, siglaOficina: 'tst' }, actor), /ADMIN_GENERAL_OFFICE_DUPLICATE/)
  await assert.rejects(service.updateOffice(created.id, { siglaOficina: 'NEW' }, actor), /ADMIN_GENERAL_OFFICE_IDENTITY_CHANGE_NOT_SUPPORTED/)
  assert.equal(byParent.get(auditContainer).length, 2)
  assert.deepEqual(byParent.get(auditContainer).map(entry => entry.properties['gdo:resultadoOperacion']), ['INICIADA', 'COMPLETADA'])
  const newOffice = { ...input, siglaOficina: 'new', operationId: 'op-new-office' }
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
  const phases = byParent.get(auditContainer).filter(entry => entry.properties['gdo:oficinaAfectada'] === 'NEW')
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
  await assert.rejects(service.addParticipant('NEW', participant, actor), /ADMIN_GENERAL_ALFRESCO_UNAVAILABLE/)
  assert.equal((await service.addParticipant('NEW', participant, actor)).id, 'fixture-person')
  assert.deepEqual((await service.officeMembers('NEW')).members,
    [{ id: 'fixture-person', name: 'Fixture Account', enabled: true }])
  assert.equal((await service.officeMembers('NEW', { summary: true })).count, 1)
  assert.deepEqual(await service.participantCandidates('NEW', 'fixture'), [])
  await assert.rejects(service.addParticipant('NEW', { ...participant, operationId: 'op-duplicate' }, actor), /ADMIN_GENERAL_PARTICIPANT_DUPLICATE/)
  assert.equal(membershipPosts, 1)
  assert.deepEqual(await service.officeRemovalStatus('NEW', 'fixture-person', async () => [{ userId: 'fixture-person' }]),
    { allowed: false, reason: 'ADMIN_GENERAL_PARTICIPANT_RESPONSIBILITIES' })
  assert.deepEqual(await service.officeRemovalStatus('NEW', 'fixture-person', async () => []),
    { allowed: false, reason: 'ADMIN_GENERAL_DOCUMENT_COVERAGE_REQUIRED' })
  assert.deepEqual(await service.officeRemovalStatus('NEW'), { allowed: false, reason: 'ADMIN_GENERAL_RELATION_INVENTORY_REQUIRED' })
  const membershipAudit = byParent.get(auditContainer).filter(entry => entry.properties['gdo:usuarioAfectado'] === 'fixture-person')
  assert.deepEqual(membershipAudit.map(entry => entry.properties['gdo:accionAdministrativa']),
    ['INCORPORAR_PARTICIPANTE:INICIADA', 'INCORPORAR_PARTICIPANTE:PARCIAL', 'INCORPORAR_PARTICIPANTE:COMPLETADA'])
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
