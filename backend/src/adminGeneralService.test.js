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
    if (childMatch && options.method === 'POST') {
      const parent = decodeURIComponent(childMatch[1])
      const body = JSON.parse(options.body)
      const entry = { id: parent === officeContainer ? '11111111-1111-4111-8111-111111111111' : `22222222-2222-4222-8222-${String((byParent.get(parent) || []).length + 1).padStart(12, '0')}`,
        parentId: parent, name: body.name, nodeType: body.nodeType, isFolder: body.nodeType === 'gdo:oficina',
        properties: body.properties, allowableOperations: ['update'] }
      nodes.set(entry.id, entry)
      byParent.get(parent).push(entry)
      return json({ entry }, 201)
    }
    throw new Error(`unexpected mock request ${options.method || 'GET'} ${path}`)
  }
  const service = createAdminGeneralService({ settings: { ...settings, groupMappings: { dependencies: { TST: 'GROUP_GD_TST' } } }, authorization: 'Basic test', fetchImpl, writesReady: true })
  const created = await service.createOffice({ operationId: 'op-test-1', codigoOficina: 'TST', siglaOficina: 'TST', nombreOficina: 'Oficina de prueba', grupoOficina: 'GROUP_GD_TST' }, 'pilot-admin-test')
  assert.equal(created.codigoOficina, 'TST')
  assert.equal(created.oficinaActiva, false)
  assert.equal(byParent.get(auditContainer).length, 2)
  assert.deepEqual(byParent.get(auditContainer).map(entry => entry.properties['gdo:resultadoOperacion']), ['INICIADA', 'COMPLETADA'])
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
