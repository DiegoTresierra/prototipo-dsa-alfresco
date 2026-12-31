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
  const status = (query = { documentId: 'original', assignmentId: 'author-assignment' }, actor = 'author') =>
    fetch(`http://127.0.0.1:${server.address().port}${root}/submission-status?${new URLSearchParams(query)}`, { headers: { 'test-actor': actor } })
  return { controls, post, status }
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
  assert.deepEqual((await reader.list('original', f.sessions.foreign, { writesEnabled: true })).proposals, [])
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
  assert.equal(f.envelope().dispatches[0].recipients[0].status, 'ATENDIDO')
  assert.deepEqual(f.envelope().history.slice(0, -1), f.history)
  assert.equal(f.envelope().history.at(-1).approvedByUserId, 'direction')
})

for (const [role, recipient, state, attachment] of [
  ['jefe-unidad', 'direction', 'EN_REVISION_DIRECCION', false],
  ['especialista', 'head', 'EN_REVISION_JEFATURA', true],
]) {
  test(`guided response with ${attachment ? 'PDF' : 'text only'} persists and routes ${role} without attending the assignment`, async t => {
    const f = await setup(role, { seedProposal: false })
    f.settings.officeInboxNodeIds.DSA.borradores = 'drafts'
    if (attachment) delete f.settings.proposalFolderNodeIds.DSA
    f.settings.organizationalHierarchyProvider = f.provider
    const { post, controls } = await routes(t, f)
    const pdf = Buffer.from('%PDF-1.7\nFixture content')
    const input = { documentId: 'original', assignmentId: 'author-assignment', description: 'Atención registrada: análisis y revisión.',
      ...(attachment ? { file: pdf } : {}) }
    const baseline = f.state.postCount
    assert.equal((await post(form({ documentId: input.documentId, assignmentId: input.assignmentId, description: '   ' }), '/submit')).status, 422)
    assert.equal((await post(form(input), '/submit', 'foreign')).status, 403)
    assert.equal((await post(form(input), '/submit', 'author', '')).status, 403)
    assert.equal(f.state.postCount, baseline)
    if (attachment) {
      f.state.failure = 'after-create'
      assert.equal((await post(form(input), '/submit')).status, 409)
    }
    f.state.denyOtherGroupReads = true
    const unverifiable = await post(form(input), '/submit')
    assert.equal(unverifiable.status, 403)
    const error = await unverifiable.json()
    assert.equal(error.error, 'REVIEW_REVIEWER_NOT_VERIFIED')
    assert.equal(error.phase, 'review')
    const draft = f.envelope().reviewProcesses[0]
    assert.equal(draft.state, 'BORRADOR')
    assert.deepEqual(f.envelope().reviewOperations.map(op => [op.action, op.phase]), [['CREATE', 'COMMITTED']])
    assert.equal(f.state.postCount, baseline + 1)

    // The directory can verify other users even when the author's REST session cannot.
    f.state.denyOtherPersonReads = true
    f.settings.institutionalPersonReader = async id => {
      assert.equal(id, recipient)
      return { id, enabled: true }
    }
    f.settings.institutionalGroupReader = async () => ['GROUP_DTI', attachment ? 'GROUP_HEAD' : 'GROUP_DIRECTION']
    const wrongOffice = await post(form(input), '/submit')
    assert.equal(wrongOffice.status, 403)
    assert.equal((await wrongOffice.json()).error, 'REVIEW_REVIEWER_NOT_VERIFIED')
    assert.equal(f.state.postCount, baseline + 1)

    f.settings.institutionalGroupReader = async id => {
      assert.equal(id, recipient)
      return attachment ? ['GROUP_DSA'] : ['GROUP_DSA', 'GROUP_DIRECTION']
    }
    if (attachment) {
      // A dynamically assigned head can have a verified unit without a legacy function group.
      f.provider.resolveReviewers = async () => ({ verified: true, reviewers: [{ userId: recipient, groupIds: ['GROUP_DSA'] }] })
      f.settings.resolveManagedPersonnel = async (person, groups, mapped) => person.id === recipient && mapped.dependency === 'DSA'
        ? { ...mapped, groups, functionalRole: 'jefe-unidad', authorizationStatus: 'active', unit: { id: 'active-unit' } }
        : null
    }
    const response = await post(form(input), '/submit')
    const result = await response.json()
    assert.equal(response.status, 200, result.error)
    assert.equal(result.recipient.userId, recipient)
    assert.equal(result.process.state, state)
    assert.equal(result.process.processId, draft.id)
    assert.equal(f.envelope().reviewProcesses[0].proposalDocumentId, draft.proposalDocumentId)
    const duplicate = await post(form(input), '/submit')
    assert.deepEqual(await duplicate.json(), result)
    assert.equal((await post(form({ ...input, description: 'Distinto' }), '/submit')).status, 409)
    assert.equal(f.state.postCount, baseline + 1)
    const reader = createResponseProposalReader(f.settings, f.fetchImpl)
    const authorRows = await reader.list('original', f.sessions.author)
    const saved = authorRows.proposals.find(proposal => proposal.processId === result.process.processId)
    assert.equal(saved.description, input.description)
    const persistedPdf = await reader.content('original', saved.processId, result.process.versionId, f.sessions.author)
    if (attachment) assert.deepEqual(persistedPdf, pdf)
    else {
      const generated = persistedPdf.toString()
      assert.match(generated, /^%PDF-1\.4/)
      assert.match(generated, /\/ActualText <FEFF/)
      const start = Number(/startxref\n(\d+)/.exec(generated)[1])
      assert.equal(generated.slice(start, start + 4), 'xref')
    }
    assert.deepEqual(f.envelope().dispatches, f.dispatches)
    assert.deepEqual(f.envelope().history, f.history)
    const persisted = f.envelope().reviewProcesses.find(p => p.id === saved.processId)
    assert.equal(persisted.assignmentId, input.assignmentId)
    const submitted = persisted.events.filter(event => event.action === 'SUBMIT')
    assert.equal(submitted.length, 1)
    assert.equal(submitted[0].review.recipient.userId, recipient)
    controls.enabled = false
    assert.equal((await post(form(input), '/submit')).status, 503)
  })
}

test('a missing institutional reviewer preserves a single draft and does not complete attention', async t => {
  const f = await setup('jefe-unidad', { seedProposal: false })
  f.settings.organizationalHierarchyProvider = f.provider
  const resolve = f.provider.resolveReviewers
  f.provider.resolveReviewers = async () => ({ verified: false, reviewers: [] })
  const { post } = await routes(t, f)
  const input = { documentId: 'original', assignmentId: 'author-assignment', description: 'Respuesta para verificar el revisor.' }
  const unavailable = await post(form(input), '/submit')
  assert.equal((await unavailable.json()).error, 'REVIEW_REVIEWER_NOT_VERIFIED')
  assert.equal(f.envelope().reviewProcesses[0].state, 'BORRADOR')
  assert.deepEqual(f.envelope().dispatches, f.dispatches)
  f.provider.resolveReviewers = resolve
  assert.equal((await post(form(input), '/submit')).status, 200)
  assert.equal(f.state.postCount, 1)
  assert.equal(f.envelope().reviewProcesses[0].state, 'EN_REVISION_DIRECCION')
})

test('status confirms no response after a failed preflight and allows submitting edited text', async t => {
  const f = await setup('jefe-unidad', { seedProposal: false })
  const { post, status, controls } = await routes(t, f)
  const input = { documentId: 'original', assignmentId: 'author-assignment' }
  assert.equal((await status(input, 'foreign')).status, 403)
  assert.equal((await status(input, 'anonymous')).status, 401)
  assert.equal((await status({ ...input, assignmentId: 'other-assignment' })).status, 403)
  assert.equal((await status({ ...input, requestKey: 'custom' })).status, 422)
  f.state.folderCreate = false
  assert.equal((await post(form({ ...input, description: 'Primera versión.' }), '/submit')).status, 403)
  assert.deepEqual(await (await status()).json(), { persistence: 'alfresco', outcome: 'AVAILABLE', writesEnabled: true })
  assert.equal(f.envelope().reviewOperations?.length ?? 0, 0)
  assert.equal(f.state.postCount, 0)
  controls.enabled = false
  assert.equal((await (await status()).json()).writesEnabled, false)
  controls.enabled = true
  f.state.folderCreate = true
  assert.equal((await post(form({ ...input, description: 'Texto corregido.' }), '/submit')).status, 200)
  assert.equal(f.state.versionMap.get('1.0').node.properties['cm:description'], 'Texto corregido.')
  assert.equal(f.state.postCount, 1)
})

test('the exact persisted PDF can be recovered without browser storage and without uploading another file', async t => {
  const f = await setup('jefe-unidad', { seedProposal: false })
  const { post, status } = await routes(t, f)
  const input = { documentId: 'original', assignmentId: 'author-assignment' }
  const pdf = Buffer.from('%PDF-1.7\nFixture recovery')
  f.state.failure = 'after-create'
  assert.equal((await post(form({ ...input, description: 'Prueba de recuperación.', file: pdf }), '/submit')).status, 409)
  const savedPdf = [...f.state.nodes.keys()][0]
  const envelope = f.envelope()
  assert.deepEqual(await (await status()).json(), { persistence: 'alfresco', outcome: 'RECOVERABLE', writesEnabled: true })
  assert.deepEqual(f.envelope(), envelope, 'the status check must not write')
  assert.equal((await post(input, '/resume-submission', 'author', '')).status, 403)
  assert.equal((await post({ ...input, description: 'reemplazo' }, '/resume-submission')).status, 422)
  // The draft already exists. Remitting that PDF requires access to it and
  // authorization over the assignment, without creating another PDF.
  f.state.folderCreate = false
  const result = await post(input, '/resume-submission')
  const receipt = await result.json()
  assert.equal(result.status, 200, receipt.error)
  assert.equal(receipt.recipient.userId, 'direction')
  assert.equal(f.envelope().reviewProcesses[0].proposalDocumentId, savedPdf)
  assert.deepEqual(await (await status()).json(), { ...receipt, outcome: 'SUBMITTED', writesEnabled: true })
  assert.deepEqual(await (await post(input, '/resume-submission')).json(), receipt)
  assert.equal(f.envelope().reviewProcesses[0].events.filter(event => event.action === 'SUBMIT').length, 1)
  assert.equal(f.state.postCount, 1)
  assert.deepEqual(f.state.versionMap.get('1.0').bytes, pdf)
})

test('guided submission resumes the same uncertain draft after a rejected upload without producing duplicates', async t => {
  const f = await setup('jefe-unidad', { seedProposal: false })
  f.settings.organizationalHierarchyProvider = f.provider
  const { post, status } = await routes(t, f)
  const input = { documentId: 'original', assignmentId: 'author-assignment', description: 'Respuesta con carga rechazada.' }
  f.state.failure = 'upload-rejected'
  const first = await post(form(input), '/submit')
  assert.equal(first.status, 409)
  assert.equal((await first.json()).error, 'PROPOSAL_RECONCILIATION_REQUIRED')
  const prepared = f.envelope().reviewOperations[0]
  assert.equal(prepared.phase, 'UNCERTAIN')
  assert.equal(prepared.proposalDocumentId, null)
  assert.equal(f.state.nodes.size, 0)
  assert.equal((await (await status()).json()).outcome, 'PENDING')
  assert.equal((await post(form({ ...input, description: 'Texto distinto.' }), '/submit')).status, 409)
  assert.equal(f.state.postCount, 1)
  const retry = await post(form(input), '/submit')
  const receipt = await retry.json()
  assert.equal(retry.status, 200, receipt.error)
  assert.equal(receipt.process.state, 'EN_REVISION_DIRECCION')
  assert.equal(f.envelope().reviewOperations[0].id, prepared.id)
  assert.equal(f.state.nodes.size, 1)
  assert.equal(f.state.postCount, 2)
  assert.equal((await post(form(input), '/submit')).status, 200)
  assert.equal(f.state.postCount, 2)
  assert.equal(f.envelope().reviewProcesses[0].events.filter(event => event.action === 'SUBMIT').length, 1)
  assert.deepEqual(f.envelope().dispatches, f.dispatches)
})

test('guided submission recovers a prepared review after a lost response without recreating its committed draft', async t => {
  const f = await setup('jefe-unidad', { seedProposal: false })
  f.settings.organizationalHierarchyProvider = f.provider
  const { post } = await routes(t, f)
  const input = { documentId: 'original', assignmentId: 'author-assignment', description: 'Respuesta con confirmación interrumpida.' }
  f.state.onOriginalPut = envelope => {
    if (envelope.reviewOperations?.some(op => op.action === 'SUBMIT' && op.phase === 'PREPARED')) {
      f.state.onOriginalPut = null
      throw new Error('lost response after SUBMIT journal write')
    }
  }
  const first = await post(form(input), '/submit')
  assert.equal(first.status, 502)
  assert.equal((await first.json()).error, 'REVIEW_RESULT_UNCERTAIN')
  assert.equal(f.envelope().reviewProcesses[0].state, 'BORRADOR')
  assert.equal(f.state.postCount, 1)
  const retry = await post(form(input), '/submit')
  const receipt = await retry.json()
  assert.equal(retry.status, 200, receipt.error)
  assert.equal(receipt.recipient.userId, 'direction')
  assert.equal(receipt.process.state, 'EN_REVISION_DIRECCION')
  assert.equal(f.envelope().reviewProcesses[0].events.filter(event => event.action === 'SUBMIT').length, 1)
  assert.equal(f.state.postCount, 1)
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
