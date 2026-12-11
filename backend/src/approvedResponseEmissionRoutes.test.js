import test from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import { once } from 'node:events'
import { installApprovedResponseEmissionRoutes } from './approvedResponseEmissionRoutes.js'

const next = (_request, _response, done) => done()
const input = {
  documentId: 'original', processId: 'process-1', requestKey: 'emit-1', expectedRevision: 4, expectedVersionId: '1.2',
  documentPeriod: '2026 - II', priority: 'Normal', recipientDependency: 'DTI', receiptCategory: 'por-atender',
}

async function setup(t, overrides = {}) {
  const app = express()
  app.use(express.json())
  const state = { enabled: true, authorized: true, calls: [] }
  installApprovedResponseEmissionRoutes(app, {
    repository: { kind: 'alfresco' },
    requireSession: (request, response, done) => {
      request.session = { authorizationStatus: 'active', functionalRole: 'direccion', capabilities: ['documents:write'] }
      done()
    },
    requireCsrf: (request, response, done) => request.get('x-csrf-token') === 'csrf' ? done() : response.sendStatus(403),
    requireInstitutionalIdentity: next,
    institutionalWriteTurn: async () => () => {},
    authorizeDocument: async () => state.authorized,
    enabled: async () => state.enabled,
    createOperations: emissionOptions => ({
      async emit(...args) { state.calls.push({ action: 'emit', args, emissionOptions }); return result },
      async reconcile(...args) { state.calls.push({ action: 'reconcile', args, emissionOptions }); return result },
    }),
    ...overrides,
  })
  const result = { process: { id: 'process-1', state: 'EMITIDA', revision: 5, snapshot: { versionId: '1.2' } },
    emission: { record: { documentId: 'proposal-1', number: 7 } }, repeated: false }
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const post = (body = input, suffix = '', csrf = 'csrf') => fetch(
    `http://127.0.0.1:${server.address().port}/api/documents/response-proposals/emission${suffix}`,
    { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': csrf }, body: JSON.stringify(body) })
  return { state, post }
}

test('approved response emission route validates, serializes and returns the verified Alfresco result', async t => {
  const { state, post } = await setup(t)
  const response = await post()
  const body = await response.json()
  assert.equal(response.status, 200)
  assert.equal(body.process.processId, 'process-1')
  assert.equal(body.emission.record.documentId, 'proposal-1')
  assert.equal(body.persistence, 'alfresco')
  assert.deepEqual(state.calls[0].args[0], {
    documentId: 'original', processId: 'process-1', requestKey: 'emit-1', expectedRevision: 4, expectedVersionId: '1.2',
  })
  assert.deepEqual(state.calls[0].emissionOptions, {
    documentPeriod: '2026 - II', priority: 'Normal', recipientDependency: 'DTI', receiptCategory: 'por-atender',
  })
  assert.equal((await post(input, '/reconcile')).status, 200)
  assert.equal(state.calls[1].action, 'reconcile')
})

test('approved response emission route fails closed for disabled writes, CSRF, ACL and malformed input', async t => {
  const { state, post } = await setup(t)
  state.enabled = false
  assert.equal((await post()).status, 503)
  state.enabled = true
  assert.equal((await post(input, '', '')).status, 403)
  state.authorized = false
  assert.equal((await post()).status, 403)
  state.authorized = true
  assert.equal((await post({ ...input, expectedVersionId: 'latest' })).status, 422)
  assert.equal(state.calls.length, 0)
})
