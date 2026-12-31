import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import express from 'express'
import { once } from 'node:events'
import { attentionFixture, actor, originalId, responseId } from './testFixtures/attention.js'
import { identityResponse } from './testFixtures/institutionalIdentity.js'
import { projections } from './alfrescoDispatchRepository.js'
import { acquirePilotLease } from './dispatchPilot.js'
import { createClosureAuthority } from './closureAuthority.js'
import { createAlfrescoClosureStore } from './alfrescoClosureStore.js'
import { createAlfrescoOrdinaryClosureEngine } from './ordinaryClosureEngine.js'
import { assertInterventionMutable } from './closedInterventionPolicy.js'
import { installClosureRoutes } from './closureRoutes.js'
import { assessClosureRecovery } from './closureRecoveryAssessment.js'
import { closureOperationId, closureIntentHash, closureSourceHash } from './ordinaryClosureContract.js'
import { simulateClosureFolder } from './testFixtures/independentClosure.js'
import { createClosurePlacement } from './closurePlacement.js'

async function setup(t, dependency = 'DSA', { institutionalWriter = false } = {}) {
  const f = attentionFixture(), root = await f.seed()
  for (const a of root.recipients) await f.repository.attendAssignment({ documentId: originalId, assignmentId: a.id, requestKey: `attend-${a.id}`, responseDocumentId: null }, actor(a.userId, a.functionalRole))
  const e = f.envelope()
  for (const d of e.dispatches) { d.senderDependency = dependency.toLowerCase(); for (const a of d.recipients) { a.dependency = dependency.toLowerCase(); a.senderDependency = dependency.toLowerCase() } }
  const node = f.nodes.get(originalId)
  node.properties['gd:asignaciones'] = JSON.stringify(e); Object.assign(node.properties, projections(e))
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'closure-runtime-'))
  f.settings.dispatchPilot.leasePath = path.join(temporary, 'writer.lock')
  f.settings.documentClosure = { writesEnabled: true, environment: 'dev', expectedTarget: f.settings.alfrescoTarget, acknowledgement: 'owner-authorized-dev-scoped-document-closure' }
  if (institutionalWriter) {
    f.settings.officeInboxNodeIds.DSA.cerrados = 'dsa-closed'
    f.settings.officeInboxNodeIds.DSA.porConocimiento = 'dsa-knowledge'
    const folderIds = Object.values(f.settings.officeInboxNodeIds).flatMap(folders => Object.values(folders))
    f.settings.documentWriteAcceptance = {
      expiry: Date.now() + 60_000,
      folderIds: new Set(folderIds),
      readOnlyDocumentIds: new Set(),
    }
    Object.assign(f.settings.dispatchPilot, { writeProfile: 'dev-acceptance', externalWritersFenced: false })
  }
  const release = acquirePilotLease(f.settings)
  t.after(() => { release(); fs.rmSync(temporary, { recursive: true, force: true }) })
  const session = { ...actor('director', 'direccion'), dependency }
  const person = { id: 'director', functionalRole: 'direccion', dependency }
  const actors = new Map([[session.authorization, person]])
  const register = simulateClosureFolder()
  const technical = 'Basic ' + Buffer.from('fixture_distribution:test-only').toString('base64')
  const state = { puts: 0, timeout: null, actorDenied: false, update: true, admin: false, timeoutBefore: false,
    denyAfterCommit: false, failBeforeCommitted: false, targetHost: null }
  const fetchImpl = async (url, options) => {
    assert.ok(['alfresco.invalid', state.targetHost].includes(new URL(url).hostname), 'all Alfresco calls are intercepted by the fixture')
    const p = new URL(url).pathname
    const registerResponse = state.targetHost ? null : await register.fetch(url, options)
    if (registerResponse) return registerResponse
    if (state.filing) {
      const parsed = new URL(url)
      const parts = p.split('/')
      const id = parts.at(-1)
      if (p.endsWith('/parents')) {
        if (!options.headers.Authorization) return Response.json({}, { status: 401 })
        const entries = [...state.filing].map(folder => ({ entry: { id: folder, association: { isPrimary: node.parentId === folder, assocType: 'cm:contains' } } }))
        return Response.json({ list: { entries, pagination: { skipCount: 0, count: entries.length, totalItems: entries.length, hasMoreItems: false } } })
      }
      if (options.method === 'GET' && !p.endsWith('/children') && ['dsa-attention', 'dsa-closed'].includes(id)) {
        return Response.json({ entry: { id, isFolder: true, nodeType: 'cm:folder' } })
      }
      if (options.method === 'POST' || options.method === 'DELETE') {
        assert.equal(options.headers.Authorization, technical)
        state.associationCalls.push(options.method)
        if (state.associationFault === options.method) {
          state.associationFault = null
          throw new Error('simulated association timeout before mutation')
        }
        if (options.method === 'POST') {
          assert.ok(p.endsWith('/dsa-closed/secondary-children'))
          assert.deepEqual(JSON.parse(options.body), { childId: originalId, assocType: 'cm:contains' })
          state.filing.add('dsa-closed'); f.folders.get('dsa-closed').add(originalId)
        } else {
          assert.ok(p.endsWith('/dsa-attention/secondary-children/' + originalId))
          assert.equal(parsed.searchParams.get('assocType'), 'cm:contains')
          state.filing.delete('dsa-attention'); f.folders.get('dsa-attention').delete(originalId)
        }
        if (state.loseAssociationAck === options.method) throw new Error('simulated lost acknowledgement')
        return Response.json({}, { status: 200 })
      }
    }
    if (options.method === 'PUT') {
      assert.equal(options.headers.Authorization, technical)
      if (state.timeoutBefore) { state.timeoutBefore = false; throw new Error('simulated timeout before journal') }
      const body = JSON.parse(options.body)
      assert.deepEqual(Object.keys(body), ['properties'])
      const keys = Object.keys(body.properties)
      if (state.failBeforeCommitted && JSON.parse(body.properties['gd:asignaciones']).closureOperations.at(-1).phase === 'COMMITTED') {
        state.failBeforeCommitted = false
        return Response.json({}, { status: 502 })
      }
      if (keys.includes('gd:estado')) {
        assert.deepEqual(keys, ['gd:asignaciones', 'gd:estado'])
        assert.equal(body.properties['gd:estado'], 'ATENDIDO')
      } else assert.deepEqual(keys, ['gd:asignaciones'])
      Object.assign(node.properties, body.properties); state.puts++
      if (state.timeout === JSON.parse(body.properties['gd:asignaciones']).closureOperations.at(-1).phase) { state.timeout = null; throw new Error('simulated timeout') }
      if (state.denyAfterCommit && JSON.parse(body.properties['gd:asignaciones']).closureOperations.at(-1).phase === 'COMMITTED') state.actorDenied = true
      return Response.json({ entry: node })
    }
    assert.equal(options.method, 'GET')
    if (options.headers.Authorization === technical && p.endsWith('/people/-me-')) return Response.json({ entry: { id: 'fixture_distribution', enabled: true, capabilities: { isAdmin: state.admin } } })
    const identity = identityResponse(url, options, actors, f.settings.groupMappings)
    if (identity) return identity
    if (state.actorDenied && options.headers.Authorization === session.authorization) return Response.json({}, { status: 403 })
    if (p.endsWith(`/nodes/${originalId}`)) {
      if (options.headers.Authorization === technical && state.externalChangeBeforeWrite) {
        state.externalChangeBeforeWrite = false
        const external = JSON.parse(node.properties['gd:asignaciones'])
        external.revision++
        external.externalMarker = 'preserve this change'
        node.properties['gd:asignaciones'] = JSON.stringify(external)
      }
      const n = structuredClone(node)
      if (options.headers.Authorization === technical && !state.update) n.allowableOperations = []
      return Response.json({ entry: n })
    }
    if (state.targetHost) {
      const fixtureUrl = new URL(url)
      fixtureUrl.hostname = 'alfresco.invalid'
      return f.fetchImpl(fixtureUrl, options)
    }
    return f.fetchImpl(url, options)
  }
  const provider = createClosureAuthority(f.settings, fetchImpl)
  const store = () => createAlfrescoClosureStore(f.settings, { withDocument: f.repository.withDocument, fetchImpl })
  const engine = () => createAlfrescoOrdinaryClosureEngine(f.settings, { store: store(), fetchImpl, institutionalProvider: provider })
  const input = { documentId: originalId, scope: { type: 'dependency', dependency: dependency.toLowerCase() }, expectedEnvelopeRevision: e.revision, requestKey: 'closure-fixture', reason: 'Constancia sintética' }
  const configureFiling = (exclusive = false) => {
    f.settings.officeInboxNodeIds.DSA.cerrados = 'dsa-closed'
    f.folders.set('dsa-closed', new Set())
    f.settings.officeInboxNodeIds.DSA.porConocimiento = 'dsa-knowledge'
    f.folders.set('dsa-knowledge', new Set())
    if (exclusive) {
      node.parentId = 'dsa-emitted'
      node.properties['gd:dependenciaOrigen'] = 'DSA'
      node.properties['gd:estado'] = 'POR_ATENDER'
    }
    state.filing = new Set([node.parentId, 'dsa-attention'])
    state.associationCalls = []
  }
  const filingEngine = () => createAlfrescoOrdinaryClosureEngine(f.settings, { store: store(), fetchImpl,
    institutionalProvider: provider, placement: createClosurePlacement(f.settings, fetchImpl) })
  return { f, node, state, session, person, fetchImpl, provider, engine, input, release, register, configureFiling, filingEngine }
}
for (const dependency of ['DSA', 'DTI']) test(`Alfresco REST mocked ${dependency} writes and verifies a distinct V2 intervention`, async t => {
  const x = await setup(t, dependency), before = structuredClone(x.node)
  const r = await x.engine().decide(x.input, x.session)
  assert.equal(r.process.executionMode, 'ALFRESCO'); assert.equal(r.process.schemaVersion, 2)
  assert.equal(r.process.dependency, dependency.toLowerCase()); assert.equal(x.state.puts, 2)
  const { properties: afterProperties, ...afterNode } = x.node
  const { properties: beforeProperties, ...beforeNode } = before
  assert.deepEqual(afterNode, beforeNode)
  assert.deepEqual({ ...afterProperties, 'gd:asignaciones': beforeProperties['gd:asignaciones'] }, beforeProperties)
  assert.deepEqual(x.f.envelope().dispatches, JSON.parse(before.properties['gd:asignaciones']).dispatches)
  assert.equal((await x.engine().decide(x.input, x.session)).repeated, true); assert.equal(x.state.puts, 2)
})
test('revocation, wrong dependency, ACL, update denial and administrative technical identity reject', async t => {
  for (const kind of ['revoked', 'other', 'acl', 'update', 'admin']) {
    const x = await setup(t)
    if (kind === 'revoked') x.person.functionalRole = 'especialista'
    if (kind === 'other') x.input.scope.dependency = 'dti'
    if (kind === 'acl') x.state.actorDenied = true
    if (kind === 'update') x.state.update = false
    if (kind === 'admin') x.state.admin = true
    await assert.rejects(x.engine().decide(x.input, x.session)); assert.equal(x.state.puts, 0)
  }
})
test('independent closure gate and a held single-writer lease are mandatory', async t => {
  const x = await setup(t); x.f.settings.documentClosure.writesEnabled = false
  assert.throws(() => x.engine().decide(x.input, x.session), /CLOSURE_WRITES_DISABLED/)
  x.f.settings.documentClosure.writesEnabled = true; x.release()
  assert.throws(() => x.engine().decide(x.input, x.session), /CLOSURE_EXCLUSIVE_WRITER_NOT_CONFIRMED/)
  assert.equal(x.state.puts, 0)
})
for (const phase of ['PREPARED', 'COMMITTED']) test(`mocked REST timeout ${phase} restores from Alfresco properties after service restart`, async t => {
  const x = await setup(t); x.state.timeout = phase
  await assert.rejects(x.engine().decide(x.input, x.session), /CLOSURE_RESULT_UNCERTAIN/)
  if (phase === 'PREPARED') {
    await assert.rejects(x.engine().decide(x.input, x.session), /CLOSURE_RECONCILIATION_REQUIRED/)
    assert.throws(() => assertInterventionMutable(x.f.envelope(), 'dsa'), /DOCUMENT_INTERVENTION_CLOSURE_PENDING/)
    assert.doesNotThrow(() => assertInterventionMutable(x.f.envelope(), 'dti'))
  }
  assert.equal((await x.engine().reconcile(x.input, x.session)).process.state, 'CERRADA')
  assert.equal(x.f.envelope().closureProcesses.length, 1); assert.equal(x.state.puts, 2)
})
test('real closures block new dispatch, attention and response links only for their dependency', async t => {
  const x = await setup(t); await x.engine().decide(x.input, x.session)
  const e = x.f.envelope()
  assert.throws(() => assertInterventionMutable(e, 'dsa'), /DOCUMENT_INTERVENTION_CLOSED/)
  assert.doesNotThrow(() => assertInterventionMutable(e, 'dti'))
  await assert.rejects(x.f.repository.attendAssignment({ documentId: originalId, assignmentId: e.dispatches[0].recipients[1].id, requestKey: 'post-close', responseDocumentId: null }, actor('staff', 'especialista')), /DOCUMENT_INTERVENTION_CLOSED/)
  x.f.addResponse()
  await assert.rejects(x.f.repository.linkResponse({ documentId: originalId, assignmentId: null, responseDocumentId: responseId, requestKey: 'post-close-link' }, x.session), /DOCUMENT_INTERVENTION_CLOSED/)
  const d = e.dispatches[0]
  await assert.rejects(x.f.repository.withDocument(originalId, () => x.f.repository.createDispatch({ ...d, requestKey: 'post-close-dispatch', recipients: [{ id: 'other-head', dependency: 'dsa', functionalRole: 'jefe-unidad' }] }, x.session)), /DOCUMENT_INTERVENTION_CLOSED/)
})
test('SIMULATED records cannot be promoted by the REST store', async t => {
  const x = await setup(t); await x.engine().decide(x.input, x.session)
  const e = x.f.envelope()
  for (const p of [...e.closureProcesses, ...e.closureOperations]) { p.schemaVersion = 1; p.executionMode = 'SIMULATED' }
  x.node.properties['gd:asignaciones'] = JSON.stringify(e)
  await assert.rejects(x.engine().decide(x.input, x.session), /CLOSURE_SIMULATION_CANNOT_BE_PROMOTED/)
  assert.equal(x.state.puts, 2)
})
test('HTTP evaluation, explicit confirmation and reconciliation require session, CSRF and separate enablement', async t => {
  const x = await setup(t), app = express(); app.use(express.json())
  x.configureFiling()
  x.state.filing.add('dti-attention')
  x.f.folders.get('dti-attention').add(originalId)
  const original = x.f.envelope()
  const requireSession = (req, res, next) => { if (req.get('x-fixture-session') !== 'director') return res.sendStatus(401); req.session = x.session; next() }
  const requireCsrf = (req, res, next) => req.get('x-csrf-token') === 'test-only' ? next() : res.sendStatus(403)
  installClosureRoutes(app, x.f.settings, { repository: x.f.repository, requireSession, requireCsrf, fetchImpl: x.fetchImpl })
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) })
  const base = `http://127.0.0.1:${server.address().port}/api/documents/closure`
  const headers = { 'x-fixture-session': 'director', 'x-csrf-token': 'test-only', 'Content-Type': 'application/json' }
  assert.equal((await fetch(base + `?documentId=${originalId}`)).status, 401)
  const evaluation = await (await fetch(base + `?documentId=${originalId}`, { headers })).json()
  assert.equal(evaluation.evaluation.preliminaryCompliance, 'MET')
  assert.equal(evaluation.placementBlockReason, null)
  assert.equal(evaluation.canClose, true)
  assert.equal(evaluation.closureOperationState, 'NO_RECORD_OBSERVED')
  assert.equal(x.state.puts, 0)
  assert.deepEqual(x.state.associationCalls, [])
  const { scope, ...body } = x.input
  body.finalResponse = { message: 'Respuesta final', documentIds: [], messages: [] }
  assert.equal((await fetch(base, { method: 'POST', headers: { ...headers, 'x-csrf-token': 'bad' }, body: JSON.stringify(body) })).status, 403)
  x.f.settings.documentClosure.writesEnabled = false
  assert.equal((await fetch(base, { method: 'POST', headers, body: JSON.stringify(body) })).status, 503)
  const disabled = await (await fetch(base + `?documentId=${originalId}`, { headers })).json()
  assert.equal(disabled.canClose, false)
  assert.equal(disabled.writeBlockReason, 'CLOSURE_WRITES_DISABLED')
  x.f.settings.documentWriteTrial = {}
  assert.equal((await (await fetch(base + `?documentId=${originalId}`, { headers })).json()).writeBlockReason, 'CLOSURE_DOCUMENT_TRIAL_RESTRICTED')
  delete x.f.settings.documentWriteTrial
  x.f.settings.documentClosure.writesEnabled = true
  assert.equal((await fetch(base, { method: 'POST', headers, body: JSON.stringify({ ...body, scope: { type: 'dependency', dependency: 'dti' } }) })).status, 400)
  const { finalResponse, ...incomplete } = body
  assert.equal((await fetch(base, { method: 'POST', headers, body: JSON.stringify(incomplete) })).status, 422)
  assert.equal(x.state.puts, 0)
  x.state.associationFault = 'DELETE'
  assert.equal((await fetch(base, { method: 'POST', headers, body: JSON.stringify(body) })).status, 502)
  const prepared = await (await fetch(base + `?documentId=${originalId}`, { headers })).json()
  assert.equal(prepared.closureOperationState, 'PREPARED')
  assert.equal(prepared.canClose, false)
  assert.equal(prepared.pendingOperation.requestKey, body.requestKey)
  assert.equal((await fetch(base + '/reconcile', { method: 'POST', headers, body: JSON.stringify(body) })).status, 200)
  const closed = await (await fetch(base + `?documentId=${originalId}`, { headers })).json()
  assert.equal(closed.closed, true)
  assert.equal(closed.closureOperationState, 'COMMITTED')
  assert.deepEqual(closed.trackingScope, { dependencies: ['dsa'], activeDependencies: [] })
  const closingEvents = closed.documentTimeline.filter(event => event.action === 'CLOSE_INTERVENTION')
  assert.equal(closingEvents.length, 1)
  assert.equal(closingEvents[0].at, closed.closedAt)
  assert.equal(closingEvents[0].actorUserId, closed.closedBy)
  assert.equal(closingEvents[0].dependency, 'dsa')
  const inbox = await (await fetch(base, { headers })).json()
  assert.equal(inbox.documents.find(row => row.id === originalId).closure.category, 'CERRADAS')
  assert.equal(x.state.puts, 2)
  assert.deepEqual(x.state.associationCalls, ['POST', 'DELETE', 'DELETE'])
  assert.deepEqual(x.state.filing, new Set(['dti-emitted', 'dti-attention', 'dsa-closed']))
  assert.deepEqual(x.f.envelope().dispatches, original.dispatches)
  assert.deepEqual(x.f.envelope().history, original.history)
  assert.equal(x.node.properties['gd:estado'], 'unchanged')
  // The direct fixture repository shares the document but serving the write still requires source membership.
  x.f.folders.get('dsa-attention').add(originalId)
  const dispatch = x.f.envelope().dispatches[0]
  await assert.rejects(x.f.repository.attendAssignment({ documentId: originalId, assignmentId: dispatch.recipients[1].id,
    requestKey: 'late-attention', responseDocumentId: null }, actor('staff', 'especialista')), /DOCUMENT_INTERVENTION_CLOSED/)
  await assert.rejects(x.f.repository.withDocument(originalId, () => x.f.repository.createDispatch({ ...dispatch,
    requestKey: 'late-dispatch' }, x.session)), /DOCUMENT_INTERVENTION_CLOSED/)
  assert.deepEqual(x.f.envelope().history, original.history)
})

test('same backend queue serializes concurrent REST decisions and preserves opaque extensions', async t => {
  const x = await setup(t), e = x.f.envelope()
  e.futureExtension = { schemaVersion: 99, opaque: ['preserve'] }; x.node.properties['gd:asignaciones'] = JSON.stringify(e)
  const engine = x.engine()
  const result = await Promise.all([engine.decide(x.input, x.session), engine.decide(x.input, x.session)])
  assert.equal(result[0].process.id, result[1].process.id); assert.equal(result[1].repeated, true)
  assert.equal(x.state.puts, 2); assert.deepEqual(x.f.envelope().futureExtension, e.futureExtension)
})
test('unknown result without a confirmed journal blocks blind retry in the active backend', async t => {
  const x = await setup(t), engine = x.engine(); x.state.timeoutBefore = true
  await assert.rejects(engine.decide(x.input, x.session), /CLOSURE_RESULT_UNCERTAIN/)
  await assert.rejects(engine.decide(x.input, x.session), /CLOSURE_RECONCILIATION_REQUIRED/)
  await assert.rejects(engine.reconcile(x.input, x.session), /CLOSURE_OPERATION_NOT_FOUND/)
  assert.equal(x.state.puts, 0)
})
test('a new runtime cannot reconcile an absent first journal using either the original or another key', async t => {
  const x = await setup(t)
  x.state.timeoutBefore = true
  await assert.rejects(x.engine().decide(x.input, x.session), /CLOSURE_RESULT_UNCERTAIN/)
  const restarted = x.engine()
  await assert.rejects(restarted.reconcile(x.input, x.session), /CLOSURE_OPERATION_NOT_FOUND/)
  await assert.rejects(restarted.reconcile({ ...x.input, requestKey: 'another-key' }, x.session), /CLOSURE_OPERATION_NOT_FOUND/)
  assert.equal(x.state.puts, 0)
})

test('a persisted PREPARED journal rejects another decision key after restart', async t => {
  const x = await setup(t)
  x.state.timeout = 'PREPARED'
  await assert.rejects(x.engine().decide(x.input, x.session), /CLOSURE_RESULT_UNCERTAIN/)
  const restarted = x.engine()
  const other = { ...x.input, requestKey: 'another-key' }
  await assert.rejects(restarted.decide(other, x.session), /CLOSURE_RECONCILIATION_REQUIRED/)
  await assert.rejects(restarted.reconcile(other, x.session), /CLOSURE_OPERATION_NOT_FOUND/)
  assert.equal(x.state.puts, 1)
  const result = await restarted.reconcile(x.input, x.session)
  assert.equal(result.process.state, 'CERRADA')
  assert.equal(x.state.puts, 2)
})

test('external envelope change visible at the writer read rejects before issuing a PUT', async t => {
  const x = await setup(t)
  x.state.externalChangeBeforeWrite = true
  await assert.rejects(x.engine().decide(x.input, x.session), /CLOSURE_EXTERNAL_MODIFICATION/)
  assert.equal(x.f.envelope().externalMarker, 'preserve this change')
  assert.equal(x.state.puts, 0)
})

test('lost verification after committed PUT is uncertain; restored ACL recovers the same decision', async t => {
  const x = await setup(t), engine = x.engine(); x.state.denyAfterCommit = true
  await assert.rejects(engine.decide(x.input, x.session), /CLOSURE_RESULT_UNCERTAIN/)
  x.state.actorDenied = false
  assert.equal((await engine.reconcile(x.input, x.session)).repeated, true)
  assert.equal(x.state.puts, 2)
})
test('technical identity cannot impersonate actor; cancellation state alone is insufficient', async t => {
  const x = await setup(t); x.person.id = 'fixture_distribution'
  await assert.rejects(x.engine().decide(x.input, x.session), /INSTITUTIONAL_IDENTITY_REJECTED/)
  assert.equal(x.state.puts, 0)
  const y = await setup(t), e = y.f.envelope()
  e.history = e.history.filter(h => h.action !== 'ASSIGNMENT_ATTENDED')
  for (const a of e.dispatches[0].recipients) { a.status = 'ANULADO'; delete a.attendedAt; delete a.attendedByUserId }
  y.node.properties['gd:asignaciones'] = JSON.stringify(e); Object.assign(y.node.properties, projections(e))
  await assert.rejects(y.engine().decide(y.input, y.session), /CLOSURE_REQUIREMENTS_NOT_MET/)
  assert.equal(y.state.puts, 0)
})

test('membership in several dependencies is ambiguous, never global closure authority', async t => {
  const x = await setup(t)
  x.person.groups = ['GROUP_DSA', 'GROUP_DTI', 'GROUP_DIRECTORS']
  await assert.rejects(x.engine().decide(x.input, x.session), /INSTITUTIONAL_IDENTITY_REJECTED/)
  assert.equal(x.state.puts, 0)
})
test('scoped DEV acceptance permits real-host closure only through the injected REST transport', async t => {
  const x = await setup(t, 'DSA', { institutionalWriter: true })
  x.state.targetHost = 'repository.example.org'
  x.f.settings.alfrescoTarget = 'https://repository.example.org'
  x.f.settings.documentClosure.expectedTarget = x.f.settings.alfrescoTarget
  x.f.settings.dispatchPilot.environments.dev.expectedTarget = x.f.settings.alfrescoTarget
  assert.equal((await x.engine().decide(x.input, x.session)).process.executionMode, 'ALFRESCO')
  assert.equal(x.state.puts, 2)
})
test('recovery assessment distinguishes absence, positive unsent proof, preparation, conflict and applied receipt', async t => {
  const x = await setup(t), before = x.f.envelope()
  const intent = { documentId: originalId, dependency: 'dsa', operationId: closureOperationId(originalId, 'director', x.input.requestKey),
    payloadHash: closureIntentHash({ ...x.input, dependency: 'dsa', actorUserId: 'director' }), sourceHash: closureSourceHash(before), expectedEnvelopeRevision: before.revision }
  const assess = (envelope, dispatchProof) => assessClosureRecovery({ envelope, intent, dispatchProof })
  assert.equal(assess(before).state, 'UNCERTAIN')
  const proof = { schemaVersion: 1, source: 'durable-dispatch-journal', verified: true, state: 'NEVER_DISPATCHED', allPriorWritersStopped: true,
    documentId: originalId, operationId: intent.operationId, payloadHash: intent.payloadHash, reference: 'synthetic-transport-proof' }
  assert.equal(assess(before, proof).state, 'NOT_EXECUTED')
  assert.equal(assess(before, { ...proof, allPriorWritersStopped: false }).state, 'UNCERTAIN')
  assert.equal(assess(before, { ...proof, payloadHash: '0'.repeat(64) }).state, 'UNCERTAIN')
  const engine = x.engine(); x.state.timeout = 'PREPARED'
  await assert.rejects(engine.decide(x.input, x.session), /CLOSURE_RESULT_UNCERTAIN/)
  const prepared = x.f.envelope()
  assert.equal(assess(prepared).state, 'PENDING')
  const external = structuredClone(prepared); external.revision++
  assert.equal(assess(external).state, 'CONFLICT')
  await engine.reconcile(x.input, x.session)
  const applied = assess(x.f.envelope())
  assert.equal(applied.state, 'APPLIED'); assert.equal(applied.mayAutomaticallyWrite, false)
})

test('secondary filing closes exclusive documents with ATENDIDO and keeps the original data', async t => {
  const x = await setup(t)
  x.configureFiling(true)
  const before = structuredClone(x.node), original = x.f.envelope()
  const result = await x.filingEngine().decide(x.input, x.session)
  assert.equal(result.process.state, 'CERRADA')
  assert.equal(x.node.properties['gd:estado'], 'ATENDIDO')
  assert.deepEqual(x.state.filing, new Set(['dsa-emitted', 'dsa-closed']))
  assert.deepEqual(x.state.associationCalls, ['POST', 'DELETE'])
  assert.deepEqual(x.f.envelope().dispatches, original.dispatches)
  assert.deepEqual(x.f.envelope().history, original.history)
  const { properties: actual, ...node } = x.node
  const { properties: expected, ...baseline } = before
  assert.deepEqual(node, baseline)
  assert.deepEqual({ ...actual, 'gd:estado': expected['gd:estado'], 'gd:asignaciones': expected['gd:asignaciones'] }, expected)
})

test('closure never unlinks a primary reception or writes for a pending obligation', async t => {
  const primary = await setup(t)
  primary.configureFiling()
  primary.node.parentId = 'dsa-attention'
  await assert.rejects(primary.filingEngine().decide(primary.input, primary.session), /CLOSURE_SECONDARY_RECEIPT_REQUIRED/)
  assert.equal(primary.state.puts, 0)
  assert.deepEqual(primary.state.associationCalls, [])
  const pending = await setup(t)
  pending.configureFiling()
  const envelope = pending.f.envelope()
  const assignment = envelope.dispatches[0].recipients[0]
  assignment.status = 'ASIGNADO'
  delete assignment.attendedAt
  delete assignment.attendedByUserId
  envelope.history = envelope.history.filter(event => event.action !== 'ASSIGNMENT_ATTENDED' || !event.assignmentIds.includes(assignment.id))
  Object.assign(pending.node.properties, projections(envelope), { 'gd:asignaciones': JSON.stringify(envelope) })
  await assert.rejects(pending.filingEngine().decide(pending.input, pending.session), /CLOSURE_REQUIREMENTS_NOT_MET/)
  assert.deepEqual(pending.state.associationCalls, [])
  assert.equal(pending.state.puts, 0)
})

test('lost association acknowledgement is verified by GET without repeating the step', async t => {
  const x = await setup(t)
  x.configureFiling()
  x.state.loseAssociationAck = 'POST'
  const result = await x.filingEngine().decide(x.input, x.session)
  assert.equal(result.process.state, 'CERRADA')
  assert.deepEqual(x.state.associationCalls, ['POST', 'DELETE'])
  assert.equal((await x.filingEngine().reconcile(x.input, x.session)).repeated, true)
  assert.deepEqual(x.state.associationCalls, ['POST', 'DELETE'])
})

test('final closure PUT not persisted reconciles the same operation and does not repeat filing mutations', async t => {
  const x = await setup(t)
  x.configureFiling(true)
  x.state.failBeforeCommitted = true
  await assert.rejects(x.filingEngine().decide(x.input, x.session), /CLOSURE_RESULT_UNCERTAIN/)
  assert.equal(x.f.envelope().closureOperations[0].phase, 'PREPARED')
  assert.deepEqual(x.state.associationCalls, ['POST', 'DELETE'])

  const result = await x.filingEngine().reconcile(x.input, x.session)
  assert.equal(result.process.state, 'CERRADA')
  assert.equal(x.state.puts, 2)
  assert.deepEqual(x.state.associationCalls, ['POST', 'DELETE'])
  assert.equal(x.f.envelope().closureOperations[0].phase, 'COMMITTED')
  assert.equal(x.f.envelope().closureProcesses.length, 1)
  assert.equal(x.node.properties['gd:estado'], 'ATENDIDO')
  assert.equal(x.state.filing.has('dsa-closed'), true)
  assert.equal(x.state.filing.has('dsa-attention'), false)
})

test('institutional preparation timeout survives a store restart and fences a different key', async t => {
  const x = await setup(t, 'DSA', { institutionalWriter: true })
  x.state.timeoutBefore = true
  await assert.rejects(x.engine().decide(x.input, x.session), /CLOSURE_RESULT_UNCERTAIN/)
  await assert.rejects(x.engine().reconcile(x.input, x.session), /DOCUMENT_WRITE_RECONCILIATION_REQUIRED/)
  await assert.rejects(x.engine().decide({ ...x.input, requestKey: 'another-closure' }, x.session), /DOCUMENT_WRITE_RECONCILIATION_REQUIRED/)
  assert.equal(x.state.puts, 0)
})

test('institutional final PUT is only acknowledged after both closure and documentary state are read back', async t => {
  const x = await setup(t, 'DSA', { institutionalWriter: true })
  x.configureFiling(true)
  x.state.timeout = 'COMMITTED'
  await assert.rejects(x.filingEngine().decide(x.input, x.session), /CLOSURE_RESULT_UNCERTAIN/)
  const resultingState = x.node.properties['gd:estado']
  assert.equal(resultingState, 'ATENDIDO')
  x.node.properties['gd:estado'] = 'PENDIENTE'
  await assert.rejects(x.filingEngine().reconcile(x.input, x.session), /DOCUMENT_WRITE_RECONCILIATION_REQUIRED/)
  x.node.properties['gd:estado'] = resultingState
  const result = await x.filingEngine().reconcile(x.input, x.session)
  assert.equal(result.process.state, 'CERRADA')
  assert.equal(result.repeated, true)
  assert.equal(x.state.puts, 2)
})

test('closure replay cannot certify a changed ACL at the revision of the filing decision', async t => {
  const x = await setup(t)
  x.configureFiling(true)
  await x.filingEngine().decide(x.input, x.session)
  const before = structuredClone(x.node.permissions)
  x.node.permissions.isInheritanceEnabled = !before.isInheritanceEnabled
  await assert.rejects(x.filingEngine().reconcile(x.input, x.session), /CLOSURE_RESULT_UNCERTAIN/)
  assert.deepEqual(x.state.associationCalls, ['POST', 'DELETE'])
  x.node.permissions = before
  assert.equal((await x.filingEngine().reconcile(x.input, x.session)).repeated, true)
})

test('closure uses a separately enabled operation under the same document writer lease', async t => {
  const x = await setup(t)
  x.configureFiling(true)
  x.f.settings.dispatchPilot.writesEnabled = false
  assert.equal((await x.filingEngine().decide(x.input, x.session)).process.state, 'CERRADA')
})
