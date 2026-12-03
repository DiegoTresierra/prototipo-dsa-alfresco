import test from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { acquirePilotLease, pilotAcknowledgements } from './dispatchPilot.js'
import { canWriteResponseProposals } from './proposalWritePolicy.js'
import { fixture } from './testFixtures/proposals.js'
import { setup } from './testFixtures/reviews.js'
import { installResponseProposalWrites } from './responseProposalRoutes.js'
import { createResponseProposalOperations } from './responseProposalOperations.js'
import { createResponseProposalReader } from './responseProposalReader.js'

const root = '/api/documents/response-proposals'
const next = (_request, _response, done) => done()

async function routes(t, f) {
  const app = express()
  app.use(express.json())
  const controls = { enabled: true, acl: true }
  installResponseProposalWrites(app, f.settings, {
    repository: { kind: 'alfresco' },
    operations: createResponseProposalOperations({ alfrescoAdapter: f.adapter(), decisionService: f.service?.() }),
    enabled: () => controls.enabled,
    requireSession: (request, response, done) => {
      request.session = (f.sessions || { author: f.session })[request.get('test-actor')]
      if (!request.session) return response.sendStatus(401)
      done()
    },
    requireCsrf: (request, response, done) => request.get('x-csrf-token') === 'fixture-csrf' ? done() : response.sendStatus(403),
    requireInstitutionalIdentity: next,
    institutionalWriteTurn: async () => () => {},
    authorizeDocument: () => controls.acl,
    async requestBody(request, max) {
      const buffers = []
      let size = 0
      for await (const part of request) {
        size += part.length
        if (size > max) throw Object.assign(new Error('BODY_TOO_LARGE'), { status: 413 })
        buffers.push(part)
      }
      return Buffer.concat(buffers)
    },
  })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const post = (body, suffix = '', actor = 'author', csrf = 'fixture-csrf') => {
    const json = !(body instanceof FormData)
    return fetch(`http://127.0.0.1:${server.address().port}${root}${suffix}`, {
      method: 'POST', headers: { 'test-actor': actor, 'x-csrf-token': csrf, ...(json ? { 'content-type': 'application/json' } : {}) },
      body: json ? JSON.stringify(body) : body,
    })
  }
  return { controls, post }
}

function form(input) {
  const body = new FormData()
  for (const [key, value] of Object.entries(input)) {
    if (key === 'file') body.set(key, new Blob([value], { type: 'application/pdf' }), 'fixture.pdf')
    else body.set(key, value)
  }
  return body
}

test('proposal REST journals one draft and reconciles a lost response without recreating it', async t => {
  const f = fixture()
  const { post } = await routes(t, f)
  const upload = form(f.input)
  f.state.failure = 'after-create'
  const ambiguous = await post(upload)
  assert.equal(ambiguous.status, 409)
  assert.equal((await ambiguous.json()).error, 'PROPOSAL_RECONCILIATION_REQUIRED')
  const recovered = await post(upload, '/reconcile')
  assert.equal(recovered.status, 200)
  const { process } = await recovered.json()
  assert.equal(process.state, 'BORRADOR')
  assert.equal(process.versionId, '1.0')
  assert.equal(f.state.postCount, 1)
  assert.equal((await post(form({ ...f.input, title: 'Otro título' }), '/reconcile')).status, 409)
})

test('proposal REST rejects wrong actor, CSRF, denied read, disabled profile and multipart duplicates', async t => {
  const f = fixture()
  const { post, controls } = await routes(t, f)
  assert.equal((await post(form(f.input), '', 'missing')).status, 401)
  assert.equal((await post(form(f.input), '', 'author', '')).status, 403)
  controls.acl = false
  assert.equal((await post(form(f.input))).status, 403)
  controls.acl = true
  controls.enabled = false
  assert.equal((await post(form(f.input))).status, 503)
  controls.enabled = true
  const duplicate = form(f.input)
  duplicate.append('requestKey', 'another-key')
  assert.equal((await post(duplicate)).status, 422)
  assert.equal(f.state.postCount, 0)
})

test('REST submits, observes, replaces the PDF, elevates and verifies the exact approved version', async t => {
  const f = await setup()
  f.settings.organizationalHierarchyProvider = f.provider
  const { post } = await routes(t, f)
  const reader = createResponseProposalReader(f.settings, f.fetchImpl)
  assert.deepEqual((await reader.list('original', f.sessions.direction, { writesEnabled: true })).proposals[0].actions, [])
  assert.deepEqual((await reader.list('original', f.sessions.author, { writesEnabled: true })).proposals[0].actions, ['REVISE', 'SUBMIT'])
  const decision = async (action, actor, expected) => {
    const r = await post(f.input(action), '/decisions', actor)
    const result = await r.json()
    assert.equal(r.status, 200, result.error)
    assert.equal(result.process.state, expected)
  }
  await decision('SUBMIT', 'author', 'EN_REVISION_JEFATURA')
  assert.equal(await reader.hasReviewAccess('original', f.sessions.head, { readableNode: f.state.original }), true)
  assert.equal(await reader.hasReviewAccess('original', f.sessions['wrong-head'], { readableNode: f.state.original }), false)
  assert.equal(await reader.hasReviewAccess('original', f.sessions.foreign, { readableNode: f.state.original }), false)
  assert.deepEqual((await reader.list('original', f.sessions.head, { writesEnabled: true })).proposals[0].actions, ['OBSERVE', 'ELEVATE'])
  assert.deepEqual((await reader.list('original', f.sessions['wrong-head'], { writesEnabled: true })).proposals[0].actions, [])
  assert.deepEqual((await reader.list('original', f.sessions.foreign, { writesEnabled: true })).proposals[0].actions, [])
  await decision('OBSERVE', 'head', 'OBSERVADA')
  const observed = (await reader.list('original', f.sessions.author, { writesEnabled: true })).proposals[0]
  assert.equal(observed.observation, 'Corregir la respuesta')
  assert.deepEqual(observed.actions, ['REVISE'])
  const version = await post(form({ action: 'REVISE', documentId: 'original', title: 'Respuesta', description: 'Propuesta', processId: f.proposal.id,
    expectedRevision: observed.revision, requestKey: 'second-version', file: Buffer.from('%PDF-1.7\nSegunda versión') }))
  const revised = await version.json()
  assert.equal(version.status, 200, revised.error)
  assert.equal(revised.process.versionId, '1.1')
  await decision('SUBMIT', 'author', 'EN_REVISION_JEFATURA')
  await decision('ELEVATE', 'head', 'EN_REVISION_DIRECCION')
  await decision('APPROVE', 'direction', 'APROBADA')
  const { proposals: [approved] } = await reader.list('original', f.sessions.direction)
  assert.equal(approved.approval.versionId, '1.1')
  assert.deepEqual(approved.versions, ['1.0', '1.1'])
  assert.ok((await reader.content('original', f.proposal.id, '1.1', f.sessions.direction)).includes(Buffer.from('Segunda versión')))
  assert.deepEqual(f.envelope().dispatches, f.dispatches)
  assert.deepEqual(f.envelope().history, f.history)
})

test('institutional proposal writes need their own switch, Alfresco reviewer provider and a held lease', t => {
  const f = fixture()
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'proposal-write-policy-'))
  const settings = { ...f.settings, dispatchPersistence: 'alfresco', organizationalHierarchyProvider: { resolveReviewers() {} },
    dispatchPilot: { writeProfile: 'institutional', externalWritersFenced: true, proposalWritesEnabled: true,
      leasePath: path.join(work, 'writer.lock'), environment: 'institutional',
      environments: { institutional: { enabled: true, acknowledgement: pilotAcknowledgements.institutional,
        expectedTarget: f.settings.alfrescoTarget } } } }
  let release
  t.after(() => { release?.(); fs.rmSync(work, { recursive: true, force: true }) })
  assert.equal(canWriteResponseProposals(settings, f.session), false)
  release = acquirePilotLease(settings)
  assert.equal(canWriteResponseProposals(settings, f.session), true)
  assert.equal(canWriteResponseProposals(settings, { ...f.session, dependency: 'DTI' }), false)
  assert.equal(canWriteResponseProposals({ ...settings, documentWriteTrial: {} }, f.session), false)
  assert.equal(canWriteResponseProposals({ ...settings, organizationalHierarchyProvider: null }, f.session), false)
  settings.dispatchPilot.proposalWritesEnabled = false
  assert.equal(canWriteResponseProposals(settings, f.session), false)
})
