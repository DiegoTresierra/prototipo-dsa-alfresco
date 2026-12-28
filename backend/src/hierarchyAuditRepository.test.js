import test from 'node:test'
import assert from 'node:assert/strict'
import { createHierarchyAuditRepository } from './hierarchyAuditRepository.js'

const mainId = '11111111-1111-4111-8111-111111111111'
const labId = '33333333-3333-4333-8333-333333333333'
const auditId = '22222222-2222-4222-8222-222222222222'
const eventType = 'gdo:eventoJerarquia'
const settings = {
  alfrescoTarget: 'https://alfresco.test',
  hierarchyService: {
    username: 'fixture_hierarchy', password: 'not-a-real-secret',
    containerNodeId: mainId, labContainerNodeId: labId, auditContainerNodeId: auditId, storage: 'alfresco',
  },
}

function response(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function fakeAlfresco({ auditStatus = 200, identity = null, postStatus = 201, commitThenDisconnect = false, oneItemPages = false } = {}) {
  const root = { id: auditId, name: 'GD_JERARQUIAS_AUDITORIA', nodeType: 'cm:folder', isFolder: true, allowableOperations: ['create'] }
  const nodes = new Map([[auditId, root]])
  const children = []
  const calls = []
  let nextId = 0
  let disconnect = commitThenDisconnect
  const fetchImpl = async (url, options = {}) => {
    const parsed = new URL(url)
    const method = options.method || 'GET'
    const body = options.body ? JSON.parse(options.body) : undefined
    calls.push({ method, pathname: parsed.pathname, body })
    if (parsed.pathname.endsWith('/authentication/versions/1/tickets')) return response(201, { entry: { id: 'fake-ticket' } })
    if (parsed.pathname.endsWith('/people/-me-')) return response(200, { entry: identity || {
      id: 'fixture_hierarchy', enabled: true, capabilities: { isAdmin: false },
    } })
    if (parsed.pathname.endsWith(`/nodes/${auditId}`) && method === 'GET') {
      return auditStatus === 200 ? response(200, { entry: root }) : response(auditStatus, { error: 'audit container access failed' })
    }
    const childrenMatch = parsed.pathname.match(/\/nodes\/([^/]+)\/children$/)
    if (childrenMatch && method === 'GET') {
      const parentId = decodeURIComponent(childrenMatch[1])
      if (parentId !== auditId) return response(404, { error: 'missing parent' })
      const skip = Number(parsed.searchParams.get('skipCount') || 0)
      const requested = Number(parsed.searchParams.get('maxItems') || 100)
      const max = oneItemPages ? 1 : requested
      const entries = children.slice(skip, skip + max).map((id) => ({ entry: nodes.get(id) }))
      return response(200, { list: { entries, pagination: { hasMoreItems: skip + entries.length < children.length } } })
    }
    if (childrenMatch && method === 'POST') {
      if (postStatus !== 201 && !disconnect) return response(postStatus, { error: 'create failed' })
      const parentId = decodeURIComponent(childrenMatch[1])
      nextId++
      const id = `20000000-0000-4000-8000-${String(nextId).padStart(12, '0')}`
      const entry = { id, name: body.name, nodeType: body.nodeType, parentId, properties: body.properties, allowableOperations: [] }
      nodes.set(id, entry)
      children.push(id)
      if (disconnect) { disconnect = false; throw new Error('simulated lost response after commit') }
      return response(201, { entry })
    }
    const nodeMatch = parsed.pathname.match(/\/nodes\/([^/]+)$/)
    if (nodeMatch && method === 'GET') {
      const entry = nodes.get(decodeURIComponent(nodeMatch[1]))
      return entry ? response(200, { entry }) : response(404, { error: 'node not found' })
    }
    return response(404, { error: 'unexpected request' })
  }
  return { fetchImpl, calls, nodes, children }
}

function repository(fake, options = {}) {
  return createHierarchyAuditRepository(settings, { fetchImpl: fake.fetchImpl, allowWrites: true, ...options })
}

function event(overrides = {}) {
  return {
    operationId: 'operation-2026-11-20-0001',
    phase: 'COMPLETADA',
    action: 'ESPECIALISTA_ASIGNADO',
    dependency: 'DSA',
    actorId: 'director-dsa',
    unitId: '77777777-0000-4000-8000-000000000011',
    assignmentId: '77777777-0000-4000-8000-000000000012',
    userId: 'especialista-dsa-1',
    beforeData: { estado: 'SIN_ASIGNAR' },
    afterData: { estado: 'ACTIVA', rol: 'especialista' },
    beforeRevision: 'a'.repeat(64),
    afterRevision: 'b'.repeat(64),
    ...overrides,
  }
}

test('creates and verifies an event node with the service identity and functional actor', async () => {
  const fake = fakeAlfresco()
  const repo = repository(fake)
  const created = await repo.createEvent(event({ occurredAt: '2026-11-20T10:00:00.000Z' }))
  assert.equal(created.nodeType, eventType)
  assert.equal(created.parentId, auditId)
  assert.equal(created.actorEvento, 'director-dsa')
  assert.equal(created.dependenciaEvento, 'DSA')
  assert.equal(created.accionEvento, 'ESPECIALISTA_ASIGNADO')
  assert.equal(created.fechaEvento, '2026-11-20T10:00:00.000Z')
  assert.equal(fake.calls.filter(call => call.pathname.endsWith('/tickets')).length, 1)
  assert.ok(fake.calls.some(call => call.method === 'GET' && call.pathname.endsWith('/people/-me-')))
  const post = fake.calls.find((call) => call.method === 'POST' && call.pathname.endsWith('/children'))
  assert.equal(post.body.nodeType, eventType)
  assert.equal(post.body.properties['gdo:actorEvento'], 'director-dsa')
  assert.equal(post.body.content, undefined)
  assert.deepEqual(Object.keys(repo).sort(), ['createEvent', 'getContainer', 'getEvent', 'listEvents'].sort())
})

test('reads by UUID and paginates while filtering dependency and operation in the repository', async () => {
  const fake = fakeAlfresco({ oneItemPages: true })
  const repo = repository(fake)
  const one = await repo.createEvent(event({ occurredAt: '2026-11-20T10:00:00.000Z' }))
  await repo.createEvent(event({ operationId: 'operation-2026-11-20-0002', userId: 'specialist-2', occurredAt: '2026-11-20T11:00:00.000Z' }))
  await repo.createEvent(event({ operationId: 'operation-2026-11-20-0003', dependency: 'DTI', actorId: 'director-dti', occurredAt: '2026-11-20T12:00:00.000Z' }))

  const found = await repo.getEvent(one.id, { dependency: 'DSA' })
  assert.equal(found.id, one.id)
  const filtered = await repo.listEvents({ dependency: 'DSA', page: 1, pageSize: 1 })
  assert.equal(filtered.pagination.totalItems, 2)
  assert.equal(filtered.pagination.totalPages, 2)
  assert.equal(filtered.pagination.hasMoreItems, true)
  assert.equal(filtered.events[0].idOperacionEvento, 'operation-2026-11-20-0002')
  const operation = await repo.listEvents({ dependency: 'DSA', operationId: 'operation-2026-11-20-0001' })
  assert.equal(operation.pagination.totalItems, 1)
  assert.equal(operation.events[0].id, one.id)
  await assert.rejects(repo.getEvent(one.id, { dependency: 'DTI' }), /HIERARCHY_AUDIT_EVENT_OUT_OF_SCOPE/)
})

test('filters audit events by operation, phase and inclusive date range before paging', async () => {
  const fake = fakeAlfresco({ oneItemPages: true })
  const repo = repository(fake)
  await repo.createEvent(event({ operationId: 'unit-old', action: 'UNIDAD_CREADA', occurredAt: '2026-11-20T09:00:00.000Z', afterData: { entity: 'unidad', name: 'Unidad vieja' } }))
  await repo.createEvent(event({ operationId: 'unit-new', action: 'UNIDAD_CREADA', phase: 'PARCIAL', occurredAt: '2026-11-22T23:59:00.000Z', afterData: { entity: 'unidad', name: 'Unidad nueva' } }))
  await repo.createEvent(event({ operationId: 'unit-edit', action: 'UNIDAD_EDITADA', occurredAt: '2026-11-22T20:00:00.000Z', beforeData: { entity: 'unidad', kind: 'edicion-unidad', name: 'Antes' }, afterData: { entity: 'unidad', kind: 'edicion-unidad', name: 'Después' } }))
  await repo.createEvent(event({ operationId: 'head-new', action: 'JEFE_ASIGNADO', occurredAt: '2026-11-22T12:00:00.000Z', afterData: { entity: 'asignacion', role: 'jefe-unidad', unitId: 'u', userId: 'h' } }))
  const result = await repo.listEvents({ dependency: 'dsa', operationType: 'unidad', phase: 'PARCIAL', from: '2026-11-22', to: '2026-11-22', page: 1, pageSize: 1 })
  assert.equal(result.pagination.totalItems, 1)
  assert.equal(result.events[0].idOperacionEvento, 'unit-new')
  assert.equal(result.events[0].operationType, 'unidad')
  const edits = await repo.listEvents({ dependency: 'DSA', operationType: 'edicion-unidad', page: 1, pageSize: 10 })
  assert.equal(edits.pagination.totalItems, 1)
  assert.equal(edits.events[0].accionEvento, 'UNIDAD_EDITADA')
})

test('requires mandatory fields and valid phase/action before writing; rejects sensitive JSON keys', async () => {
  const fake = fakeAlfresco()
  const repo = repository(fake)
  await assert.rejects(repo.createEvent(event({ actorId: '' })), /HIERARCHY_AUDIT_ACTOR_REQUIRED/)
  await assert.rejects(repo.createEvent(event({ phase: 'EDITED' })), /HIERARCHY_AUDIT_PHASE_INVALID/)
  await assert.rejects(repo.createEvent(event({ action: 'UPDATE' })), /HIERARCHY_AUDIT_ACTION_INVALID/)
  await assert.rejects(repo.createEvent(event({ beforeData: { password: 'do-not-log' } })), /HIERARCHY_AUDIT_SENSITIVE_DATA_REJECTED/)
  assert.equal(fake.calls.length, 0)
})

test('uses a deterministic composite key, reuses exact retries, and rejects key collisions with different data', async () => {
  const fake = fakeAlfresco()
  const repo = repository(fake)
  const first = await repo.createEvent(event())
  const retry = await repo.createEvent(event())
  assert.equal(retry.id, first.id)
  assert.equal(retry.reused, true)
  assert.equal(fake.calls.filter((call) => call.method === 'POST' && call.pathname.endsWith('/children')).length, 1)
  await assert.rejects(repo.createEvent(event({ actorId: 'different-director' })), /HIERARCHY_AUDIT_DUPLICATE_CONFLICT/)
})

test('recovers a committed but uncertain POST by querying the deterministic key', async () => {
  const fake = fakeAlfresco({ commitThenDisconnect: true })
  const repo = repository(fake)
  const result = await repo.createEvent(event())
  assert.equal(result.outcomeRecovered, true)
  assert.equal(fake.calls.filter((call) => call.method === 'POST' && call.pathname.endsWith('/children')).length, 1)
})

test('reports authentication, permission, missing node and conflict failures safely', async () => {
  const invalidIdentity = fakeAlfresco({ identity: { id: 'other-user', enabled: true, capabilities: { isAdmin: false } } })
  await assert.rejects(repository(invalidIdentity).listEvents({ dependency: 'DSA' }), /HIERARCHY_SERVICE_IDENTITY_INVALID/)

  const unauthorized = fakeAlfresco({ auditStatus: 401 })
  await assert.rejects(repository(unauthorized).listEvents({ dependency: 'DSA' }), (error) => error.status === 401)

  const forbidden = fakeAlfresco({ auditStatus: 403 })
  await assert.rejects(repository(forbidden).listEvents({ dependency: 'DSA' }), (error) => error.status === 403)

  const fake = fakeAlfresco()
  const repo = repository(fake)
  await assert.rejects(repo.getEvent('30000000-0000-4000-8000-000000000001', { dependency: 'DSA' }), (error) => error.status === 404)

  const conflict = fakeAlfresco({ postStatus: 409 })
  await assert.rejects(repository(conflict).createEvent(event()), (error) => error.status === 409 && error.code === 'HIERARCHY_ALFRESCO_HTTP_409')
})

test('rejects identical container IDs and is append-only through its public API', async () => {
  const fake = fakeAlfresco()
  const invalidSettings = { ...settings, hierarchyService: { ...settings.hierarchyService, labContainerNodeId: auditId } }
  const invalidRepo = createHierarchyAuditRepository(invalidSettings, { fetchImpl: fake.fetchImpl, allowWrites: true })
  await assert.rejects(invalidRepo.createEvent(event()), /HIERARCHY_CONTAINERS_MUST_BE_DISTINCT/)
  await assert.rejects(repository(fake, { allowWrites: false }).createEvent(event()), /HIERARCHY_AUDIT_WRITES_DISABLED/)
  await repository(fake).createEvent(event())
  assert.equal(fake.calls.some((call) => call.method === 'PUT' || call.method === 'DELETE'), false)
})

test('audit reads need no laboratory folder and never enable administrative writes', async () => {
  const fake = fakeAlfresco()
  const readSettings = { ...settings, hierarchyService: { ...settings.hierarchyService, labContainerNodeId: '' } }
  const repo = createHierarchyAuditRepository(readSettings, { fetchImpl: async (url, options) => {
    assert.ok(options.method === 'GET' || options.method === 'POST' && new URL(url).pathname.endsWith('/authentication/versions/1/tickets'))
    return fake.fetchImpl(url, options)
  } })
  assert.equal((await repo.listEvents({ dependency: 'DSA' })).pagination.totalItems, 0)
  await assert.rejects(repo.createEvent(event()), /HIERARCHY_AUDIT_CONTAINER_CONFIGURATION_INVALID/)
  assert.ok(fake.calls.every(call => call.method === 'GET' || call.method === 'POST' && call.pathname.endsWith('/tickets')))
})

test('writes and reads direction member add, removal, partial and reconciliation events with the existing schema', async () => {
  const fake = fakeAlfresco()
  const repo = repository(fake)
  const common = { operationId: 'direction-member-op-1', dependency: 'DSA', actorId: 'director-dsa',
    userId: 'office-user-7', beforeData: { kind: 'integrante-direccion', member: false },
    afterData: { kind: 'integrante-direccion', member: true } }
  const started = await repo.createEvent({ ...common, phase: 'INICIADA', action: 'INTEGRANTE_DIRECCION_INCORPORADO' })
  const completed = await repo.createEvent({ ...common, phase: 'COMPLETADA', action: 'INTEGRANTE_DIRECCION_INCORPORADO' })
  const partial = await repo.createEvent({ ...common, phase: 'PARCIAL', action: 'INTEGRANTE_DIRECCION_RETIRADO', errorCode: 'MEMBERSHIP_OUTCOME_UNKNOWN' })
  const reconciliation = await repo.createEvent({ ...common, phase: 'RECONCILIACION', action: 'INTEGRANTE_DIRECCION_RETIRADO' })
  assert.equal(started.actorEvento, 'director-dsa')
  assert.equal(completed.idUsuarioEvento, 'office-user-7')
  assert.equal(partial.codigoErrorEvento, 'MEMBERSHIP_OUTCOME_UNKNOWN')
  assert.equal(reconciliation.dependenciaEvento, 'DSA')
  const result = await repo.listEvents({ dependency: 'DSA', operationId: common.operationId,
    operationType: 'integrante-direccion', page: 1, pageSize: 10 })
  assert.equal(result.pagination.totalItems, 4)
  assert.ok(result.events.every(item => item.operationType === 'integrante-direccion'))
})

test('direction member audit actions require an affected user and reject unknown actions', async () => {
  const fake = fakeAlfresco()
  const repo = repository(fake)
  await assert.rejects(repo.createEvent(event({ action: 'INTEGRANTE_DIRECCION_INCORPORADO', userId: '' })), /HIERARCHY_AUDIT_USER_ID_REQUIRED/)
  await assert.rejects(repo.createEvent(event({ action: 'INTEGRANTE_DIRECCION_RETIRADO', userId: null })), /HIERARCHY_AUDIT_USER_ID_REQUIRED/)
  await assert.rejects(repo.createEvent(event({ action: 'INTEGRANTE_DIRECCION_TRANSFERIDO' })), /HIERARCHY_AUDIT_ACTION_INVALID/)
  assert.equal(fake.calls.length, 0)
})
