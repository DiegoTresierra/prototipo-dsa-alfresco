import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { once } from 'node:events'
import { identityResponse } from './testFixtures/institutionalIdentity.js'

test('catalog reads only Alfresco values and filters RESOLUCION using the verified role', async (t) => {
  const target = 'https://catalog.invalid'
  const mappings = { dependencies: { DSA: 'GROUP_DSA' }, functions: {
    direccion: 'GROUP_DIRECTORS', 'jefe-unidad': 'GROUP_HEADS', especialista: 'GROUP_SPECIALISTS',
  } }
  Object.assign(process.env, {
    ISOLATED_BACKEND_RUNTIME: 'fixture', SESSION_SECRET: 'catalog-fixture', ALFRESCO_TARGET: target, PORT: '0', BIND_ADDRESS: '127.0.0.1',
    KEYCLOAK_ISSUER: 'https://keycloak.invalid', KEYCLOAK_CLIENT_ID: 'test', KEYCLOAK_REDIRECT_URI: 'http://localhost/callback',
    DISPATCH_PERSISTENCE: 'alfresco', DISPATCH_ALFRESCO_WRITES_ENABLED: 'false', OFFICIAL_EMISSION_WRITES_ENABLED: 'false',
    ALFRESCO_GROUP_MAPPINGS_JSON: JSON.stringify(mappings),
    ALFRESCO_DISTRIBUTION_SERVICE_USERNAME: 'catalog-reader', ALFRESCO_DISTRIBUTION_SERVICE_PASSWORD: 'fixture',
  })
  const { config } = await import('./config.js')
  const { createSession } = await import('./sessionStore.js')
  const actors = new Map()
  function login(role) {
    const id = 'fixture-' + role
    const authorization = 'Basic ' + id
    actors.set(authorization, { id, dependency: 'DSA', functionalRole: role })
    const session = createSession({ alfresco: { id }, authorization, dependency: 'DSA', functionalRole: role, authorizationStatus: 'active' })
    const signature = crypto.createHmac('sha256', config.sessionSecret).update(session.id).digest('base64url')
    return { Cookie: `gd_session=${session.id}.${signature}` }
  }
  const realFetch = globalThis.fetch
  let values = [{ value: 'TIPO_DE_PRUEBA', label: 'Etiqueta de Alfresco' }, 'RESOLUCION']
  let upstreamStatus = 200
  globalThis.fetch = async (url, options) => {
    assert.equal(options.method || 'GET', 'GET')
    assert.equal(new URL(url).origin, target)
    const identity = identityResponse(url, options, actors, mappings)
    if (identity) return identity
    assert.equal(String(url), target + '/alfresco/api/-default-/private/alfresco/versions/1/cmm/gd_uac/aspects/clasificacion')
    assert.equal(options.headers.Authorization, 'Basic ' + Buffer.from('catalog-reader:fixture').toString('base64'))
    return Response.json({ entry: { properties: [{ name: 'tipoDocumental', dataType: 'd:text', multiValued: false,
      constraints: [{ type: 'LIST', parameters: [{ name: 'allowedValues', listValue: values }] }] }] } }, { status: upstreamStatus })
  }
  const { server } = await import('./index.js')
  if (!server.listening) await once(server, 'listening')
  t.after(async () => { globalThis.fetch = realFetch; server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) })
  const url = 'http://127.0.0.1:' + server.address().port + '/api/document-types'
  assert.equal((await realFetch(url)).status, 401)
  const expected = [values[0], { value: 'RESOLUCION', label: 'Resolución' }]
  const director = login('direccion')
  const result = await realFetch(url, { headers: director })
  assert.equal(result.status, 200)
  assert.deepEqual((await result.json()).documentTypes, expected)
  for (const role of ['jefe-unidad', 'especialista']) {
    const response = await realFetch(url, { headers: login(role) })
    assert.equal(response.status, 200)
    assert.deepEqual((await response.json()).documentTypes, expected.slice(0, 1))
  }
  values = ['OFICIO', 'OFICIO']
  const invalid = await realFetch(url, { headers: director })
  assert.equal(invalid.status, 503)
  assert.deepEqual(await invalid.json(), { error: 'DOCUMENT_TYPE_CATALOG_INVALID' })
  upstreamStatus = 503
  const unavailable = await realFetch(url, { headers: director })
  assert.equal(unavailable.status, 503)
  assert.deepEqual(await unavailable.json(), { error: 'DOCUMENT_TYPE_MODEL_REQUIRED' })
})
