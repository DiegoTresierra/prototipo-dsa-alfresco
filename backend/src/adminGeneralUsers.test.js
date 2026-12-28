import { institutionalAcknowledgements as ack } from './institutionalPolicy.js'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { createAdminGeneralService } from './adminGeneralService.js'

const actor = 'pilot-admin-test'
const officesId = 'aaaa1111-1111-4111-8111-111111111111'
const auditId = 'bbbb2222-2222-4222-8222-222222222222'
const groupId = 'GROUP_GD_FIX'
const generalUsersGroupId = 'GROUP_GD_UAC_USUARIOS'
const operationId = 'fixture-group-operation'
const password = 'fixture-passphrase-only'
const input = { username: 'example', firstName: 'Alicia', lastName: 'Prueba', email: 'fixture@example.invalid',
  password, passwordConfirmation: password, operationId: 'create-local-account' }
const groupMarker = 'GD_FIX [UAC:' + createHash('sha256').update(JSON.stringify([operationId, actor, groupId])).digest('hex') + ']'
const offices = [{ id: 'fixture-office', parentId: officesId, nodeType: 'gdo:oficina', properties: {
  'gdo:codigoOficina': 'FIX', 'gdo:siglaOficina': 'FIX', 'gdo:nombreOficina': 'Oficina de pruebas',
  'gdo:grupoOficina': groupId, 'gdo:oficinaActiva': false,
} }]
const models = {
  gdo_oficina: ['codigoOficina', 'siglaOficina', 'nombreOficina', 'descripcionOficina', 'grupoOficina', 'directorOficina', 'oficinaActiva'],
  gdo_eventoAdministrativo: ['accionAdministrativa', 'usuarioResponsable', 'oficinaAfectada', 'usuarioAfectado', 'fechaOperacion',
    'valorAnterior', 'valorNuevo', 'resultadoOperacion', 'detalleOperacion'],
}
function fixture({ dev = false, classic, officeUnavailable = false, institutional = false, writesReady = true, loseCreateResponse = false, failMembership = false } = {}) {
  const audit = [{ id: 'group-audit-fixture', parentId: auditId, nodeType: 'gdo:eventoAdministrativo', properties: {
    'gdo:accionAdministrativa': 'CREAR_OFICINA:GRUPO_CREADO', 'gdo:oficinaAfectada': 'FIX', 'gdo:usuarioResponsable': actor,
    'gdo:resultadoOperacion': 'GRUPO_CREADO', 'gdo:valorNuevo': JSON.stringify({ codigoOficina: 'FIX', grupoOficina: groupId }),
    'gdo:detalleOperacion': JSON.stringify({ operationId, phase: 'GRUPO_CREADO', detail: groupMarker }),
  } }]
  const people = new Map([['institutional', { id: 'institutional', firstName: 'Persona', enabled: true, capabilities: { isAdmin: false } }]])
  const members = new Set()
  const generalMembers = new Set(['institutional'])
  let posts = 0
  const page = (entries, hasMoreItems = false) => Response.json({ list: { entries: entries.map(entry => ({ entry })), pagination: { hasMoreItems } } })
  const fetchImpl = async (url, options) => {
    assert.equal(options.headers.Authorization, 'Basic mock-session')
    const path = new URL(url).pathname
    if (path.includes('/service/api/groups/')) return classic(path.split('/').at(-2), Number(new URL(url).searchParams.get('skipCount')))
    if (officeUnavailable && path.endsWith('/nodes/' + officesId)) return Response.json({}, { status: 503 })
    const key = decodeURIComponent(path.split('/').at(-1))
    if (models[key]) return Response.json({ properties: models[key].map(name => ({ name: 'gdo:' + name })) })
    if (key === officesId || key === auditId) return Response.json({ entry: {
      id: key, name: key === officesId ? 'Oficinas_Institucionales' : 'Auditoria_Administrativa',
      nodeType: 'cm:folder', isFolder: true, allowableOperations: ['create'],
    } })
    if (path.endsWith('/' + officesId + '/children')) return page(offices)
    if (path.endsWith('/' + auditId + '/children')) {
      if (options.method === 'GET') return page(audit)
      const entry = { ...JSON.parse(options.body), parentId: auditId, id: 'audit-' + audit.length }
      assert.ok(!options.body.includes(password))
      audit.push(entry)
      return Response.json({ entry }, { status: 201 })
    }
    if (path.endsWith('/queries/people') || path.endsWith('/people') && options.method === 'GET') return page([...people.values()])
    if (path.endsWith('/people') && options.method === 'POST') {
      posts++
      const { password: sentPassword, ...account } = JSON.parse(options.body)
      assert.ok(sentPassword === (dev ? 'Ab12!x' : password))
      assert.ok(!Object.hasOwn(account, 'passwordConfirmation'))
      assert.ok(!Object.hasOwn(account, 'capabilities'))
      people.set(account.id, { ...account, capabilities: { isAdmin: false } })
      if (loseCreateResponse) throw new Error('mock network disconnect')
      return Response.json({ entry: account }, { status: 201 })
    }
    if (path.endsWith('/groups') && path.includes('/people/')) {
      const id = decodeURIComponent(path.split('/').at(-2))
      return page([...(members.has(id) ? [{ id: groupId }] : []), ...(generalMembers.has(id) ? [{ id: generalUsersGroupId }] : [])])
    }
    if (path.includes('/people/')) return people.has(key) ? Response.json({ entry: people.get(key) }) : Response.json({}, { status: 404 })
    if (key === groupId) return Response.json({ entry: { id: groupId, displayName: groupMarker, parentIds: [], zones: ['AUTH.ALF', 'APP.DEFAULT'] } })
    if (key === generalUsersGroupId) return Response.json({ entry: { id: generalUsersGroupId, displayName: 'Usuarios de Gestión Documental UAC', parentIds: [], zones: ['AUTH.ALF', 'APP.DEFAULT'] } })
    if (path.endsWith('/' + groupId + '/members') || path.endsWith('/' + generalUsersGroupId + '/members')) {
      const general = path.endsWith('/' + generalUsersGroupId + '/members')
      if (options.method === 'POST') {
        if (failMembership) { failMembership = false; return Response.json({}, { status: 503 }) }
        const { id, memberType } = JSON.parse(options.body)
        assert.equal(memberType, 'PERSON')
        ;(general ? generalMembers : members).add(id)
      }
      return page([...(general ? generalMembers : members)].map(id => ({ id, memberType: 'PERSON' })))
    }
    throw new Error('Unexpected mock request ' + options.method + ' ' + path)
  }
  const expectedTarget = institutional ? 'https://institution.invalid' : 'https://alfresco-dev.uandina.edu.pe'
  const service = createAdminGeneralService({ writesReady, fetchImpl, authorization: 'Basic mock-session',
    readAssignments: async () => [], readDispatches: async () => [],
    settings: { distributionService: classic ? { username: "fixture" } : {}, alfrescoTarget: expectedTarget, dispatchPersistence: 'alfresco',
      dispatchPilot: institutional ? { environment: 'institutional', writeProfile: 'continuous-emission',
        externalWritersFenced: true, environments: { institutional: { enabled: true, expectedTarget, acknowledgement: ack.documents } } } : dev ? { environment: "dev" } : {},
      adminGeneral: { localPasswordMinLength: 6, expectedTarget, pilotUserId: actor, generalUsersGroupId,
      officesContainerNodeId: officesId, auditContainerNodeId: auditId } } })
  return { service, audit, people, members, generalMembers, posts: () => posts }
}

test('creates an unaffiliated local account, verifies origin and never returns or journals credentials', async () => {
  const { service, audit, people, generalMembers, posts } = fixture()
  const result = await service.createLocalUser(input, actor)
  assert.equal(posts(), 1)
  assert.deepEqual(result, { user: { id: 'example', name: 'Alicia Prueba', enabled: true }, result: 'COMPLETADA', office: null })
  assert.equal(people.get(result.user.id).capabilities.isAdmin, false)
  const events = audit.slice(1).map(entry => entry.properties)
  assert.deepEqual(events.map(p => p['gdo:resultadoOperacion']), ['INICIADA', 'CUENTA_CREADA', 'INICIADA', 'COMPLETADA', 'COMPLETADA'])
  assert.ok(generalMembers.has(result.user.id))
  assert.ok(events.every(p => p['gdo:oficinaAfectada'] === 'SIN_DEPENDENCIA'))
  assert.ok(!JSON.stringify({ result, events }).includes(password))
  const directory = await service.listUsers({ origin: 'local', office: 'SIN_DEPENDENCIA' })
  assert.equal(directory.users.length, 1)
  assert.equal(directory.users[0].role, null)
  assert.equal(directory.users[0].origin, 'local')
  assert.equal((await service.listUsers({ origin: 'institutional' })).users[0].id, 'institutional')
  assert.equal((await service.listUsers({ origin: 'unknown' })).users.length, 0)
  const candidates = await service.directorCandidates('')
  assert.deepEqual(candidates.map(person => person.id).sort(), ['example', 'institutional'])
})

test('rejects unauthorized writes, mismatched passwords and institutional or pilot collisions', async () => {
  const { service, posts } = fixture()
  await assert.rejects(service.createLocalUser(input, 'normal-user'), /ADMIN_GENERAL_FORBIDDEN/)
  await assert.rejects(fixture({ writesReady: false }).service.createLocalUser(input, actor), /ADMIN_GENERAL_WRITES_NOT_READY/)
  await assert.rejects(service.createLocalUser({ ...input, password: 'too short' }, actor), /ADMIN_GENERAL_PASSWORD_POLICY/)
  await assert.rejects(service.createLocalUser({ ...input, passwordConfirmation: 'fixture-mismatch' }, actor), /ADMIN_GENERAL_PASSWORD_MISMATCH/)
  await assert.rejects(service.createLocalUser({ ...input, username: 'institutional' }, actor), /ADMIN_GENERAL_USER_DUPLICATE/)
  assert.equal(posts(), 0)
  await service.createLocalUser(input, actor)
  await assert.rejects(service.createLocalUser({ ...input, operationId: 'another-operation' }, actor), /ADMIN_GENERAL_USER_DUPLICATE/)
  assert.equal(posts(), 1)
})

test('recovers a lost Alfresco response and completes required group membership before optional office membership', async () => {
  const { service, members, generalMembers, posts, audit } = fixture({ loseCreateResponse: true, failMembership: true })
  assert.deepEqual(await service.localUserOffices(), [{ code: 'FIX', name: 'Oficina de pruebas' }])
  await assert.rejects(service.createLocalUser({ ...input, officeCode: 'FIX' }, actor), /ADMIN_GENERAL_GENERAL_GROUP_MEMBERSHIP_PENDING/)
  assert.equal(generalMembers.has('example'), false)
  assert.equal(members.size, 0)
  const { password: _password, passwordConfirmation: _confirmation, ...retry } = input
  const recovered = await service.createLocalUser({ ...retry, officeCode: 'FIX' }, actor)
  assert.equal(recovered.result, 'COMPLETADA')
  assert.equal(recovered.office, 'FIX')
  assert.equal(generalMembers.has('example'), true)
  assert.deepEqual([...members], ['example'])
  assert.equal(posts(), 1)
  assert.ok(audit.some(entry => entry.properties['gdo:accionAdministrativa'] === 'INCORPORAR_PARTICIPANTE:COMPLETADA'))
  assert.equal((await service.listUsers({ office: 'FIX' })).users[0].id, 'example')
})

test('institutional account creation preserves the login and is idempotent', async () => {
  const { service, posts } = fixture({ institutional: true })
  for (let i = 0; i < 2; i++) assert.equal((await service.createLocalUser(input, actor)).user.id, input.username)
  assert.equal(posts(), 1)
  assert.equal((await service.listUsers({ origin: 'local' })).users[0].id, input.username)
})

test('DEV preserves the exact username entered for a new account', async () => {
  const { service, people, posts } = fixture()
  const result = await service.createLocalUser({ ...input, username: 'Diego.Zamora' }, actor)
  assert.equal(result.user.id, 'Diego.Zamora')
  assert.ok(people.has('Diego.Zamora'))
  assert.ok(!people.has('PILOTO_diego.zamora'))
  assert.equal(posts(), 1)
})

test('a retry can finish the original DEV account that already has a PILOTO_ prefix', async () => {
  const { service, people, posts } = fixture({ failMembership: true })
  await assert.rejects(service.createLocalUser({ ...input, username: 'PILOTO_example' }, actor), /MEMBERSHIP_PENDING/)
  const result = await service.createLocalUser(input, actor)
  assert.equal(result.user.id, 'PILOTO_example')
  assert.ok(!people.has('example'))
  assert.equal(posts(), 1)
})

test('DEV accepts six characters only in the approved profile, confirmation is mandatory', async () => {
  const small = { ...input, password: 'Ab12!x', passwordConfirmation: 'Ab12!x' }
  for (const options of [{}, { institutional: true }]) {
    await assert.rejects(fixture(options).service.createLocalUser(small, actor), /PASSWORD_POLICY/)
  }
  const { service } = fixture({ dev: true })
  await assert.rejects(service.createLocalUser({ ...small, password: 'Ab12!' }, actor), /PASSWORD_POLICY/)
  await assert.rejects(service.createLocalUser({ ...small, passwordConfirmation: 'other!' }, actor), /PASSWORD_MISMATCH/)
  assert.equal((await service.createLocalUser(small, actor)).result, 'COMPLETADA')
})

test('classic group pages include nested, disabled and repeated users once, error is not zero', async () => {
  const member = shortName => ({ authorityType: 'USER', shortName })
  let broken = false
  const { people, service } = fixture({ classic: (group, skipCount) => {
    const all = group === 'GD_UAC_USUARIOS' ? [member('institutional'), { authorityType: 'GROUP', shortName: 'NESTED' }]
      : group === 'NESTED' ? [member('institutional'), member('inactive')] : [member('inactive')]
    return Response.json({ data: broken ? [] : all.slice(skipCount, skipCount + 1), paging: { skipCount, totalItems: all.length } })
  } })
  people.set('inactive', { id: 'inactive', enabled: false, firstName: 'Ana' })
  people.set('outside', { id: 'outside', enabled: true })
  const result = await service.listUsers({ limit: 1 })
  assert.deepEqual(result.counts, { total: 2, assigned: 1, unassigned: 1 })
  assert.equal(result.users[0].groupMembership, 'indirect')
  assert.equal(result.next, 1)
  assert.equal((await service.listUsers({ skip: 1 })).users[0].groupMembership, 'direct')
  const filtered = await service.listUsers({ search: 'ANA', status: 'disabled', office: 'FIX' }, async () => ({
    units: [{ id: 'unit', name: 'Unidad' }], assignments: [{ userId: 'inactive', dependency: 'fix', unitId: 'unit', role: 'especialista' }],
  }))
  assert.equal(filtered.users[0].relations[0].role, 'especialista')
  assert.equal(filtered.users[0].relations[0].unit, 'Unidad')
  broken = true
  await assert.rejects(service.listUsers(), /DIRECTORY_RESPONSE_INVALID/)
})

test('reconciles an existing membership without posting a new user or membership', async () => {
  const { service, generalMembers, audit, posts } = fixture({ failMembership: true })
  await assert.rejects(service.createLocalUser(input, actor), /MEMBERSHIP_PENDING/)
  const original = structuredClone(audit)
  await assert.rejects(service.reconcileGeneralMembership(input.operationId, actor, () => true), /REQUIRES_REVIEW/)
  generalMembers.add('example')
  await assert.rejects(service.reconcileGeneralMembership(input.operationId, actor, () => false), /REQUIRES_REVIEW/)
  await service.reconcileGeneralMembership(input.operationId, actor, () => true)
  assert.deepEqual(audit.slice(0, original.length), original)
  assert.equal(audit.length, original.length + 2)
  assert.equal(posts(), 1)
  assert.equal((await service.assessLegacyLeaseRecovery()).ambiguousOperationCount, 0)
})

test('a failed office registry leaves user identities readable without claiming they are unassigned', async () => {
  const { service } = fixture({ officeUnavailable: true })
  const result = await service.listUsers()
  assert.equal(result.users[0].id, 'institutional')
  assert.equal(result.users[0].organizationAvailable, false)
  assert.deepEqual(result.counts, { total: 1, assigned: null, unassigned: null })
  await assert.rejects(service.listUsers({ office: 'SIN_DEPENDENCIA' }), /RELATION_INVENTORY_REQUIRED/)
})
