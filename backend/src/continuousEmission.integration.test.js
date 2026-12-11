import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { startInstitutionalBackend } from '../scripts/start-institutional.mjs'
import { identityResponse } from './testFixtures/institutionalIdentity.js'
import { RESPONSE_TIMES_PILOT_ACKNOWLEDGEMENT } from './responseTimesPilot.js'

test('continuous backend combines authorized emission, dispatch, attention and closure while keeping directory reads independent', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'continuous-emission-'))
  const target = 'https://continuous-dev.invalid'
  const emitidos = '00000000-0000-4000-8000-000000000001'
  const receipt = '00000000-0000-4000-8000-000000000002'
  const dsaReceipt = '00000000-0000-4000-8000-000000000003'
  const documentId = '00000000-0000-4000-8000-000000000007'
  const timingsContainer = '00000000-0000-4000-8000-000000000008'
  const secret = 'continuous-fixture-secret'
  const mappings = { dependencies: { DTI: 'GROUP_DTI', DSA: 'GROUP_DSA' }, functions: {
    direccion: 'GROUP_DIRECTORS', 'jefe-unidad': 'GROUP_HEADS', especialista: 'GROUP_SPECIALISTS',
  } }
  const members = { DTI: ['head', 'specialist'], DSA: [], DIRECTORS: [], HEADS: ['head'], SPECIALISTS: ['specialist'] }
  const actors = new Map()
  const technical = 'Basic ' + Buffer.from('fixture-service:fixture').toString('base64')
  const received = { id: documentId, parentId: 'DSA-emitted', nodeType: 'cm:content', isFile: true,
    content: { mimeType: 'application/pdf' }, aspectNames: [], allowableOperations: ['update'], properties: {} }
  let dispatchWrites = 0
  let associationType = 'cm:contains'
  let timingReadAvailable = true
  let timingWrites = 0
  const responseTimes = new Map()
  const timingTicket = 'Basic ' + Buffer.from('fixture-timings-ticket').toString('base64')
  const nativeFetch = globalThis.fetch
  globalThis.fetch = async (url, options) => {
    assert.equal(new URL(url).origin, target)
    const response = identityResponse(url, options, actors, mappings)
    if (response) return response
    const pathname = new URL(url).pathname
    const authorization = options?.headers?.Authorization
    const writer = authorization === technical
    const method = options?.method || 'GET'
    if (pathname.endsWith('/authentication/versions/1/tickets') && method === 'POST') {
      assert.equal(JSON.parse(options.body).userId, 'fixture-timings')
      return Response.json({ entry: { id: 'fixture-timings-ticket' } }, { status: 201 })
    }
    if (authorization === timingTicket) {
      if (pathname.endsWith('/people/-me-')) return Response.json({ entry: { id: 'fixture-timings', enabled: true, capabilities: { isAdmin: false } } })
      if (pathname.endsWith('/classes/gdc_tiemposRespuesta')) return Response.json({ properties: Object.fromEntries([
        'codigoDependencia', 'normalValor', 'normalUnidad', 'altaValor', 'altaUnidad', 'urgenteValor', 'urgenteUnidad',
        'revisionConfiguracion', 'idOperacion', 'modificadoPor', 'fechaModificacion',
      ].map(name => ['gdc:' + name, {}])) })
      if (pathname.endsWith('/nodes/' + timingsContainer)) return Response.json({ entry: {
        id: timingsContainer, name: 'GD_CONFIGURACION_TIEMPOS_RESPUESTA', isFolder: true, allowableOperations: ['create'],
      } })
      if (pathname.endsWith('/nodes/' + timingsContainer + '/children')) {
        if (method === 'GET') return timingReadAvailable ? Response.json({ list: {
          entries: [...responseTimes.values()].map(entry => ({ entry })), pagination: { hasMoreItems: false },
        } }) : Response.json({}, { status: 503 })
        assert.equal(method, 'POST')
        const body = JSON.parse(options.body)
        assert.equal(body.nodeType, 'gdc:tiemposRespuesta')
        const entry = { ...body, id: body.name, parentId: timingsContainer, allowableOperations: ['update'] }
        assert.equal(responseTimes.has(entry.id), false)
        responseTimes.set(entry.id, entry)
        timingWrites++
        return Response.json({ entry }, { status: 201 })
      }
      const stored = responseTimes.get(pathname.split('/').at(-1))
      if (stored) return Response.json({ entry: stored })
    }
    if (pathname.endsWith('/nodes/unfiled-document')) return Response.json({}, { status: 404 })
    if (pathname.endsWith('/nodes/' + documentId)) {
      if (!writer) return Response.json({}, { status: 403 })
      if (method === 'PUT') {
        const body = JSON.parse(options.body)
        Object.assign(received.properties, body.properties)
        received.aspectNames = body.aspectNames || received.aspectNames
        dispatchWrites++
      } else assert.equal(method, 'GET')
      return Response.json({ entry: received })
    }
    assert.equal(method, 'GET')
    if (pathname.endsWith('/nodes/' + documentId + '/content')) {
      return writer ? new Response('%PDF-1.7\nfixture', { headers: { 'Content-Type': 'application/pdf' } }) : Response.json({}, { status: 403 })
    }
    if (pathname.endsWith('/nodes/' + receipt + '/children') || pathname.endsWith('/nodes/' + dsaReceipt + '/children')) {
      const entries = writer && pathname.endsWith('/nodes/' + receipt + '/children')
        ? [{ entry: { ...received, association: { assocType: associationType, isPrimary: true } } }] : []
      return Response.json({ list: { entries, pagination: { hasMoreItems: false } } })
    }
    if (pathname.endsWith('/classes/gd_tramite')) return Response.json({ properties: {
      'gd:asignaciones': { dataType: 'd:text', multiValued: false, indexed: false },
      'gd:responsablesActuales': { dataType: 'd:text', multiValued: true },
      'gd:dependenciasResponsablesActuales': { dataType: 'd:text', multiValued: true },
    } })
    if (pathname.endsWith('/people/-me-')) {
      return Response.json({ entry: { id: 'fixture-service', enabled: true, capabilities: { isAdmin: false } } })
    }
    const group = pathname.match(/\/service\/api\/groups\/([^/]+)\/children$/)
    if (group) {
      const data = members[group[1]].map(shortName => ({ shortName, authorityType: 'USER' }))
      return Response.json({ data, paging: { skipCount: 0, totalItems: data.length } })
    }
    const person = pathname.match(/\/people\/(head|specialist)$/)
    if (person) return Response.json({ entry: { id: person[1], enabled: true } })
    assert.fail('Unexpected upstream GET: ' + pathname)
  }
  let server
  t.after(async () => {
    globalThis.fetch = nativeFetch
    if (server?.listening) {
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
    }
    fs.rmSync(directory, { recursive: true, force: true })
  })
  ;({ server } = await startInstitutionalBackend({ port: 0, bindAddress: '127.0.0.1', privateEnvironment: {
    DOCUMENT_WRITE_PROFILE: 'continuous-emission', DOCUMENT_WRITE_TRIAL_SCOPE_JSON: '', DOCUMENT_EXTERNAL_WRITERS_FENCED: 'false',
    DOCUMENT_DEV_ACCEPTANCE_SCOPE_JSON: '{ "expiresAt": "2000-01-01T00:00:00.000Z" }',
    ALFRESCO_TARGET: target, DISPATCH_PILOT_ALFRESCO_TARGET: target, DISPATCH_PILOT_ENVIRONMENT: 'dev', DISPATCH_PERSISTENCE: 'alfresco',
    DISPATCH_PILOT_LEASE_PATH: path.join(directory, 'dispatch.lock'), OFFICIAL_EMISSION_LEASE_PATH: path.join(directory, 'dispatch.lock'),
    OFFICIAL_EMISSION_WRITES_ENABLED: 'true', OFFICIAL_DIRECT_EMISSION_WRITES_ENABLED: 'true',
    DISPATCH_ALFRESCO_WRITES_ENABLED: 'true', ATTENTION_ALFRESCO_WRITES_ENABLED: 'true',
    DOCUMENT_RESPONSE_LINK_WRITES_ENABLED: 'true', DOCUMENT_PROPOSAL_WRITES_ENABLED: 'false',
    OFFICIAL_DRAFT_WRITES_ENABLED: 'false', DIRECTOR_DELIVERY_RETRY_WRITES_ENABLED: 'false',
    DOCUMENT_CLOSURE_WRITES_ENABLED: 'true', DOCUMENT_CLOSURE_ENVIRONMENT: 'dev',
    DOCUMENT_CLOSURE_EXPECTED_TARGET: target, DOCUMENT_CLOSURE_ACKNOWLEDGEMENT: 'owner-authorized-dev-scoped-document-closure',
    OFFICIAL_EMISSION_EXPECTED_TARGET: target, OFFICIAL_EMISSION_ACK: '', OFFICIAL_EMISSION_LEGACY_HOLDS_JSON: '[]',
    OFFICIAL_EMISSION_RECONCILIATION_FILE: '', OFFICIAL_EMISSION_RECONCILIATION_SHA256: '',
    OFFICIAL_EMISSION_CONTINUOUS_SCOPE_JSON: JSON.stringify({ version: 1, folderIds: [emitidos, receipt, dsaReceipt],
      allowedEmissionCodes: ['DTI'], readOnlyDocumentIds: [] }),
    ALFRESCO_OFFICE_INBOX_NODE_IDS_JSON: JSON.stringify({ DTI: { emitidos, porAtender: receipt }, DSA: { porAtender: dsaReceipt } }),
    ALFRESCO_USER_INBOX_NODE_IDS_JSON: JSON.stringify({ specialist: receipt }),
    ALFRESCO_OFFICIAL_DRAFT_FOLDERS_JSON: '{}', ALFRESCO_PROPOSAL_FOLDER_NODE_IDS_JSON: '{}', DOCUMENT_CLOSURE_INDEPENDENT_FOLDER_ID: '',
    ALFRESCO_DISTRIBUTION_SERVICE_USERNAME: 'fixture-service', ALFRESCO_DISTRIBUTION_SERVICE_PASSWORD: 'fixture',
    ALFRESCO_HIERARCHY_STORAGE: 'alfresco', ALFRESCO_HIERARCHY_DSA_PILOT_ENABLED: 'false',
    ALFRESCO_HIERARCHY_SERVICE_USERNAME: 'fixture-hierarchy', ALFRESCO_HIERARCHY_SERVICE_PASSWORD: 'fixture',
    ALFRESCO_HIERARCHY_CONTAINER_NODE_ID: '00000000-0000-4000-8000-000000000004',
    ALFRESCO_HIERARCHY_AUDIT_CONTAINER_NODE_ID: '00000000-0000-4000-8000-000000000005',
    ALFRESCO_RESPONSE_TIMES_STORAGE: 'alfresco', ALFRESCO_RESPONSE_TIMES_CONTAINER_NODE_ID: timingsContainer,
    ALFRESCO_RESPONSE_TIMES_SERVICE_USERNAME: 'fixture-timings', ALFRESCO_RESPONSE_TIMES_SERVICE_PASSWORD: 'fixture',
    ALFRESCO_RESPONSE_TIMES_SINGLE_INSTANCE_PILOT_ENABLED: 'true', ALFRESCO_RESPONSE_TIMES_WRITES_ENABLED: 'true',
    ALFRESCO_RESPONSE_TIMES_PILOT_EXPECTED_TARGET: target, ALFRESCO_RESPONSE_TIMES_PILOT_ACKNOWLEDGEMENT: RESPONSE_TIMES_PILOT_ACKNOWLEDGEMENT,
    ALFRESCO_RESPONSE_TIMES_PILOT_NO_EXTERNAL_WRITERS_CONFIRMED: 'true', ALFRESCO_RESPONSE_TIMES_PILOT_LEASE_PATH: path.join(directory, 'timings.lock'),
    ALFRESCO_GROUP_MAPPINGS_JSON: JSON.stringify(mappings),
    KEYCLOAK_ISSUER: 'https://keycloak.invalid', KEYCLOAK_CLIENT_ID: 'fixture', KEYCLOAK_REDIRECT_URI: 'http://localhost/callback',
    SESSION_SECRET: secret,
  } }))
  if (!server.listening) await once(server, 'listening')
  const { createSession } = await import('./sessionStore.js')
  const { config } = await import('./config.js')
  const { assertClosureWritesEnabled } = await import('./alfrescoClosureStore.js')
  const unit = { id: '00000000-0000-4000-8000-000000000006', name: 'Unidad', code: 'UNIT', dependency: 'dsa',
    status: 'ACTIVA', head: null, specialists: [] }
  config.organizationalHierarchyProvider = {
    listDispatchUnits: async () => ({ verified: true, source: 'alfresco', units: [unit], revision: 'a'.repeat(64) }),
    resolveSpecialists: async () => ({ verified: true, members: [{ userId: 'specialist', groupIds: ['GROUP_SPECIALISTS'] }] }),
  }
  const base = 'http://127.0.0.1:' + server.address().port
  function login(dependency, functionalRole = 'direccion', write = true) {
    const id = [dependency, functionalRole, write].join('-')
    const authorization = 'Basic fixture-' + id
    actors.set(authorization, { id, dependency, functionalRole })
    const session = createSession({ alfresco: { id }, authorization, dependency, functionalRole,
      authorizationStatus: 'active', capabilities: write ? ['documents:read', 'documents:write'] : ['documents:read'] })
    const signature = crypto.createHmac('sha256', secret).update(session.id).digest('base64url')
    return { Cookie: `gd_session=${session.id}.${signature}`, 'X-CSRF-Token': session.csrfToken }
  }
  async function capabilities(headers) {
    const response = await nativeFetch(base + '/api/auth/me', { headers })
    assert.equal(response.status, 200)
    return response.json()
  }
  const directorHeaders = login('DTI')
  const director = await capabilities(directorHeaders)
  assert.equal(director.officialWritesEnabled, true)
  assert.equal(director.dispatchWritesEnabled, true)
  assert.equal(director.genericCreationAvailable, true)
  assert.equal((await capabilities(login('DTI', 'jefe-unidad'))).dispatchWritesEnabled, true)
  const specialistHeaders = login('DTI', 'especialista')
  const specialist = await capabilities(specialistHeaders)
  assert.equal(specialist.dispatchWritesEnabled, false)
  assert.equal(specialist.canAttendAssignments, true)
  const dsaDirectorHeaders = login('DSA')
  assert.equal((await capabilities(dsaDirectorHeaders)).officialWritesEnabled, false)
  assert.doesNotThrow(() => assertClosureWritesEnabled(config))
  assert.equal((await nativeFetch(base + '/api/documents/closure', { method: 'POST', headers: specialistHeaders })).status, 403)
  assert.equal((await nativeFetch(base + '/api/directory/dispatch-recipients', { headers: specialistHeaders })).status, 403)
  const inbox = await nativeFetch(base + '/api/documents/received/' + receipt, { headers: directorHeaders })
  assert.deepEqual((await inbox.json()).documents.map(document => document.id), [documentId])
  const contentPath = base + '/api/alfresco/api/-default-/public/alfresco/versions/1/nodes/' + documentId + '/content'
  assert.equal((await nativeFetch(contentPath, { headers: directorHeaders })).status, 200)
  assert.equal((await nativeFetch(contentPath, { headers: specialistHeaders })).status, 403)
  const timingsUrl = base + '/api/settings/response-times'
  const readTimings = async headers => (await nativeFetch(timingsUrl, { headers })).json()
  const values = [{ priority: 'NORMAL', unit: 'DIAS', value: 5 }, { priority: 'ALTA', unit: 'HORAS', value: 36 }, { priority: 'URGENTE', unit: 'DIAS', value: 1 }]
  const updateTimings = (headers, body) => nativeFetch(timingsUrl, { method: 'PUT',
    headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  assert.deepEqual((await readTimings(directorHeaders)).values.map(entry => entry.value), [5, 3, 1])
  assert.equal((await readTimings(dsaDirectorHeaders)).capabilities.edit, true)
  const change = { operationId: 'set-times-fixture', values }
  assert.equal((await updateTimings(specialistHeaders, change)).status, 403)
  for (const [office, headers] of [['DTI', directorHeaders], ['DSA', dsaDirectorHeaders]]) {
    const response = await updateTimings(headers, change)
    const saved = await response.json()
    assert.equal(response.status, 200, JSON.stringify(saved))
    assert.equal(saved.status, 'COMPLETED')
    assert.equal((await updateTimings(headers, change).then(res => res.json())).reused, true)
    assert.equal(responseTimes.get('GDC_TIEMPOS_' + office).properties['gdc:codigoDependencia'], office)
  }
  assert.equal(timingWrites, 2)
  const payload = { documentId, recipientUserIds: ['head'], instruction: 'Atender', priority: 'Alta', requestKey: 'dispatch-receipt' }
  const send = body => nativeFetch(base + '/api/documents/dispatch', { method: 'POST',
    headers: { ...directorHeaders, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  assert.equal((await send({ ...payload, documentId: 'unfiled-document' })).status, 403)
  associationType = 'cm:references'
  const rejected = await send(payload)
  assert.equal(rejected.status, 403)
  assert.equal((await rejected.json()).error, 'DISPATCH_DOCUMENT_NOT_ALLOWED')
  assert.equal(dispatchWrites, 0)
  associationType = 'cm:contains'
  timingReadAvailable = false
  const beforePut = await send(payload)
  assert.equal(beforePut.status, 503)
  assert.deepEqual(await beforePut.json(), { error: 'RESPONSE_TIMES_READ_UNAVAILABLE', outcome: 'REJECTED_BEFORE_WRITE', requestKey: payload.requestKey })
  assert.equal(dispatchWrites, 0)
  timingReadAvailable = true
  const sent = await send(payload)
  const result = await sent.json()
  assert.equal(sent.status, 201, JSON.stringify(result))
  assert.equal(result.dispatch.documentId, documentId)
  const snapshot = result.dispatch.recipients[0].deadlineSnapshot
  assert.equal(snapshot.configSource, 'ALFRESCO')
  assert.equal(snapshot.configRevision, (await readTimings(directorHeaders)).revision)
  assert.equal(Date.parse(snapshot.dueAt) - Date.parse(snapshot.startedAt), 36 * 3600000)
  assert.equal((await send(payload)).status, 200)
  const reconciled = await nativeFetch(base + '/api/documents/dispatches?' + new URLSearchParams({ documentId, requestKey: payload.requestKey }),
    { headers: directorHeaders })
  assert.equal((await reconciled.json()).outcome, 'CONFIRMED')
  assert.equal(dispatchWrites, 1)
  config.dispatchPilot.proposalWritesEnabled = true
  config.proposalFolderNodeIds.DTI = 'fixture-proposals'
  config.organizationalHierarchyProvider.resolveReviewers = async () => ({ verified: true, reviewers: [] })
  const formalization = await nativeFetch(base + '/api/documents/response-proposals/emission', { method: 'POST',
    headers: { ...directorHeaders, 'Content-Type': 'application/json' }, body: '{}' })
  assert.equal(formalization.status, 422, 'issuer resolution reaches form validation when formalization is enabled')
  config.dispatchPilot.writesEnabled = false
  const readOnly = login('DSA', 'direccion', false)
  assert.equal((await capabilities(readOnly)).dispatchWritesEnabled, false)
  const dsa = await nativeFetch(base + '/api/directory/dispatch-recipients', { headers: readOnly })
  assert.equal(dsa.status, 200)
  assert.deepEqual((await dsa.json()).units, [unit])
  const head = await nativeFetch(base + '/api/directory/dispatch-recipients', { headers: login('DTI', 'jefe-unidad', false) })
  assert.equal(head.status, 200)
  assert.deepEqual((await head.json()).recipients.map(recipient => recipient.id), ['specialist'])
  assert.equal(fs.existsSync(path.join(directory, 'official.lock')), false)
  assert.equal(fs.existsSync(path.join(directory, 'dispatch.lock')), true)
})
