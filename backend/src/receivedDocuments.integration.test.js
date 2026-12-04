import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { once } from 'node:events'
import { identityResponse } from './testFixtures/institutionalIdentity.js'

test('Direction lists and opens only its institutional receipt PDFs, using the original UUID and GET only', async (t) => {
  Object.assign(process.env, {
    ISOLATED_BACKEND_RUNTIME: 'fixture', PORT: '0', BIND_ADDRESS: '127.0.0.1',
    SESSION_SECRET: 'received-fixture', ALFRESCO_TARGET: 'https://received.invalid',
    KEYCLOAK_ISSUER: 'https://keycloak.invalid', KEYCLOAK_CLIENT_ID: 'test', KEYCLOAK_REDIRECT_URI: 'http://localhost/callback',
    DISPATCH_PERSISTENCE: 'alfresco', DISPATCH_ALFRESCO_WRITES_ENABLED: 'false', OFFICIAL_EMISSION_WRITES_ENABLED: 'false',
    ALFRESCO_GROUP_MAPPINGS_JSON: JSON.stringify({ dependencies: { DTI: 'GROUP_DTI', DSA: 'GROUP_DSA' }, functions: { direccion: 'GROUP_DIRECTORS' } }),
    ALFRESCO_OFFICE_INBOX_NODE_IDS_JSON: JSON.stringify({
      DSA: { porAtender: 'dsa-attention', porConocimiento: 'dsa-knowledge', emitidos: 'dsa-emitted' },
      DTI: { porAtender: 'dti-attention', porConocimiento: 'dti-knowledge', emitidos: 'dti-emitted' },
    }),
    ALFRESCO_DISTRIBUTION_SERVICE_USERNAME: 'distribution', ALFRESCO_DISTRIBUTION_SERVICE_PASSWORD: 'fixture-password',
  })
  const { config } = await import('./config.js')
  const { createSession } = await import('./sessionStore.js')
  const realFetch = globalThis.fetch
  const actors = new Map()
  function login(dependency) {
    const id = 'director-' + dependency
    const authorization = 'Basic actor-' + dependency
    actors.set(authorization, { id, dependency, functionalRole: 'direccion' })
    const session = createSession({ alfresco: { id }, dependency, authorization, functionalRole: 'direccion',
      authorizationStatus: 'active', capabilities: ['documents:read'] })
    const signature = crypto.createHmac('sha256', config.sessionSecret).update(session.id).digest('base64url')
    return { Cookie: `gd_session=${session.id}.${signature}` }
  }
  const dsa = login('DSA'), dti = login('DTI')
  const serviceAuth = 'Basic ' + Buffer.from('distribution:fixture-password').toString('base64')
  const id = '7013fde2-d28d-4ebb-93fd-e2d28d0ebb1c'
  const pdf = '%PDF-1.7 fixture'
  const entry = (id, assocType = 'cm:contains') => ({ id, name: id + '.pdf', isFile: true, parentId: 'dti-emitted',
    content: { mimeType: 'application/pdf' }, properties: { 'cm:title': id }, association: { assocType, isPrimary: true } })
  const calls = []
  let associated = true
  globalThis.fetch = async (url, options = {}) => {
    const parsed = new URL(url)
    assert.equal(parsed.hostname, 'received.invalid')
    const method = options.method || 'GET'
    const auth = options.headers?.Authorization
    const tail = parsed.pathname.split('/nodes/')[1]
    calls.push({ method, auth, tail })
    assert.equal(method, 'GET')
    const actorIdentity = identityResponse(url, options, actors, config.groupMappings)
    if (actorIdentity) return actorIdentity
    if (auth === serviceAuth && parsed.pathname.endsWith('/people/-me-')) {
      return Response.json({ entry: { id: 'distribution', enabled: true, capabilities: { isAdmin: false } } })
    }
    if (tail?.endsWith('/children')) {
      const service = auth === serviceAuth
      const skip = Number(parsed.searchParams.get('skipCount'))
      const pages = tail !== 'dsa-attention/children' ? [[]] : service
        ? [[entry('invalid-association', 'cm:references')], associated ? [entry(id)] : []]
        : [[entry('previous-receipt')]]
      return Response.json({ list: { entries: pages[skip].map(entry => ({ entry })), pagination: { hasMoreItems: skip < pages.length - 1 } } })
    }
    if (tail?.endsWith('/content')) {
      if (auth === 'Basic actor-DSA' && tail === 'previous-receipt/content' || auth === serviceAuth && tail === id + '/content') {
        return new Response(pdf, { headers: { 'Content-Type': 'application/pdf' } })
      }
      return Response.json({}, { status: 403 })
    }
    throw new Error('Unexpected upstream operation ' + parsed.pathname)
  }
  const { server } = await import('./index.js')
  if (!server.listening) await once(server, 'listening')
  t.after(async () => { globalThis.fetch = realFetch; server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) })
  const base = 'http://127.0.0.1:' + server.address().port
  const list = (headers, folder = 'dsa-attention') => realFetch(base + '/api/documents/received/' + folder, { headers })
  const content = (headers, nodeId) => realFetch(base + '/api/alfresco/api/-default-/public/alfresco/versions/1/nodes/' + nodeId + '/content?attachment=false', { headers })
  const serviceContentReads = () => calls.filter(call => call.auth === serviceAuth && call.tail?.endsWith('/content'))

  assert.equal((await list({})).status, 401)
  assert.equal((await list(dti)).status, 403)
  assert.equal((await list(dsa, 'dsa-emitted')).status, 403)
  assert.equal(calls.some(call => call.auth === serviceAuth), false)
  const response = await list(dsa)
  assert.equal(response.status, 200)
  const { documents } = await response.json()
  assert.deepEqual(documents.map(node => node.id), ['previous-receipt', id])
  assert.equal(documents[1].properties['cm:title'], id)
  const visible = await content(dsa, id)
  assert.equal(visible.status, 200)
  assert.equal(visible.headers.get('content-type'), 'application/pdf')
  assert.equal(await visible.text(), pdf)
  assert.deepEqual(serviceContentReads().map(call => call.tail), [id + '/content'])
  assert.equal(await (await content(dsa, 'previous-receipt')).text(), pdf)
  assert.equal((await content(dti, id)).status, 403)
  assert.equal((await content(dsa, 'invalid-association')).status, 403)
  assert.equal((await content(dsa, 'unassociated')).status, 403)
  associated = false
  assert.equal((await content(dsa, id)).status, 403)
  assert.equal(serviceContentReads().length, 1)
  assert.ok(calls.every(call => call.method === 'GET'))
})
