import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { acquirePilotLease } from './dispatchPilot.js'
import { createDocumentQueue } from './documentQueue.js'
import { independentClosureRepository } from './independentClosureRepository.js'
import { createIndependentClosureEngine } from './independentClosureEngine.js'
import { assertObligationWriteAllowed } from './closedInterventionPolicy.js'
import { annotateWorkloadClosures } from './directorWorkload.js'
import { simulateClosureFolder, registerFolder } from './testFixtures/independentClosure.js'

const documentId = 'fixture-original'
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'closure-records-'))
  const alfrescoTarget = 'https://closure-records.invalid'
  const settings = { alfrescoTarget, dispatchPersistence: 'alfresco',
    documentClosure: { independentFolderId: registerFolder, writesEnabled: true, environment: 'dev', expectedTarget: alfrescoTarget,
      acknowledgement: 'owner-authorized-dev-scoped-document-closure' },
    officeInboxNodeIds: { DSA: { porAtender: 'fixture-received' } },
    dispatchPilot: { writesEnabled: true, environment: 'dev', leasePath: path.join(root, 'writer.lock'),
      environments: { dev: { enabled: true, expectedTarget: alfrescoTarget, acknowledgement: 'single-instance-exclusive-writer-dev-institutional-documents' } } },
    distributionService: { username: 'closure-service-fixture', password: 'fixture' },
  }
  const release = acquirePilotLease(settings)
  t.after(() => { release(); fs.rmSync(root, { recursive: true, force: true }) })
  const register = simulateClosureFolder()
  const fetchImpl = async (url, options) => {
    if (new URL(url).pathname.endsWith('/people/-me-')) return Response.json({
      entry: { id: settings.distributionService.username, enabled: true, capabilities: { isAdmin: false } },
    })
    const result = await register.fetch(url, options)
    assert.ok(result, 'no request may update the original')
    return result
  }
  const envelope = { documentId, revision: 7, dispatches: [], history: [] }
  const state = { met: true, authorized: true }
  const snapshot = () => ({ envelope: structuredClone(envelope), raw: JSON.stringify(envelope) })
  const provider = { async authorizeOrdinaryClosure(input) {
    if (!state.authorized) throw Object.assign(new Error('CLOSURE_AUTHORITY_NOT_VERIFIED'), { status: 403 })
    return { ...input, verified: true, source: 'alfresco' }
  } }
  const preflight = async () => ({ envelopeRevision: envelope.revision, preliminaryCompliance: state.met ? 'MET' : 'BLOCKED',
    blockingReasons: state.met ? [] : ['OBLIGATIONS_PENDING'], knowledgeSummary: { exclusivelyKnowledge: false } })
  const runtime = (config = settings) => {
    const records = independentClosureRepository(config, fetchImpl)
    const withDocument = createDocumentQueue()
    const store = { forSession: () => ({ withDocument, read: snapshot }) }
    return { records, withDocument, engine: createIndependentClosureEngine(config, { records, store, preflight, provider }), config }
  }
  const session = dependency => ({ authorization: 'fixture-actor', functionalRole: 'direccion', authorizationStatus: 'active',
    dependency: dependency.toUpperCase(), capabilities: ['documents:read'], alfresco: { id: 'director-' + dependency } })
  const input = (requestKey = 'operation-key', dependency = 'dsa') => ({ documentId, expectedEnvelopeRevision: 7,
    requestKey, reason: 'Evidencia verificada', scope: { type: 'dependency', dependency } })
  return { register, envelope, state, runtime, settings, session, input, fetchImpl, restart: () => runtime({ ...settings }),
    posts: () => register.methods.filter(method => method === 'POST').length }
}

test('serializes simultaneous closure, matches idempotent payloads and isolates two dependencies', async t => {
  const f = fixture(t), { engine } = f.runtime(), before = JSON.stringify(f.envelope)
  const first = f.input()
  const results = await Promise.allSettled([
    engine.decide(first, f.session('dsa')), engine.decide(f.input('other-key'), f.session('dsa')),
    engine.decide(f.input('dti-key', 'dti'), f.session('dti')),
  ])
  assert.equal(results[0].value.process.state, 'CERRADA')
  assert.match(results[1].reason.message, /IDEMPOTENCY_CONFLICT/)
  assert.equal(results[2].value.process.dependency, 'dti')
  assert.equal((await engine.reconcile(first, f.session('dsa'))).repeated, true)
  await assert.rejects(engine.reconcile({ ...first, reason: 'changed' }, f.session('dsa')), /IDEMPOTENCY_CONFLICT/)
  assert.equal(f.register.nodes.size, 4)
  assert.deepEqual(await f.restart().records.listStates([documentId, 'fixture-other'], 'dsa'),
    new Map([[documentId, 'COMMITTED'], ['fixture-other', 'NO_RECORD_OBSERVED']]))
  assert.equal(f.posts(), 4)
  assert.equal(JSON.stringify(f.envelope), before)
})
test('two independent clients creating the same name observe only one prepared winner', async t => {
  const f = fixture(t)
  const first = f.runtime(), second = f.restart()
  let arrive
  const barrier = new Promise(resolve => { arrive = resolve })
  let finishFirst
  const wait = new Promise(resolve => { finishFirst = resolve })
  f.register.state.nextCreate = async apply => { arrive(); await wait; return apply() }
  const delayed = first.engine.decide(f.input(), f.session('dsa'))
  await barrier
  const winner = await second.engine.decide(f.input('other-key'), f.session('dsa'))
  assert.equal(winner.process.state, 'CERRADA')
  finishFirst()
  await assert.rejects(delayed, /IDEMPOTENCY_CONFLICT/)
  assert.equal(f.register.nodes.size, 2)
  assert.equal(f.posts(), 3)
})
test('timeout before PREPARED never treats a missing receipt as permission to reconcile after restart', async t => {
  const f = fixture(t), first = f.runtime()
  let late
  f.register.state.nextCreate = apply => { late = apply; throw new Error('timeout before response') }
  await assert.rejects(first.engine.decide(f.input(), f.session('dsa')), /RESULT_UNCERTAIN/)
  await assert.rejects(first.engine.decide(f.input('new-key'), f.session('dsa')), /RESULT_UNCERTAIN/)
  const restarted = f.restart()
  await assert.rejects(restarted.engine.reconcile(f.input(), f.session('dsa')), /RESULT_UNCERTAIN/)
  assert.equal(f.posts(), 1)
  late()
  assert.equal((await restarted.records.read(documentId, 'dsa')).state, 'PREPARED')
  await assert.rejects(restarted.engine.decide(f.input('new-key'), f.session('dsa')), /IDEMPOTENCY_CONFLICT/)
  assert.equal((await restarted.engine.reconcile(f.input(), f.session('dsa'))).process.state, 'CERRADA')
})
test('timeout after PREPARED survives a restart and changed obligations produce an immutable ABORTED outcome', async t => {
  const f = fixture(t), first = f.runtime()
  f.register.state.nextCreate = apply => { apply(); throw new Error('ack lost') }
  await assert.rejects(first.engine.decide(f.input(), f.session('dsa')), /RESULT_UNCERTAIN/)
  const restarted = f.restart()
  const barrier = () => assertObligationWriteAllowed(restarted.config, documentId, f.envelope, 'dti', f.fetchImpl)
  await assert.rejects(barrier(), /CLOSURE_PENDING/)
  f.envelope.revision++
  f.state.met = false
  const decision = await restarted.engine.reconcile(f.input(), f.session('dsa'))
  assert.equal(decision.aborted, true)
  assert.equal((await restarted.records.read(documentId, 'dsa')).state, 'ABORTED')
  await assert.doesNotReject(barrier())
  await assert.rejects(restarted.engine.decide(f.input('another-key'), f.session('dsa')), /IDEMPOTENCY_CONFLICT/)
  assert.equal(f.posts(), 2)
})
test('timeout after COMMITTED recovers one receipt and detects modified or missing preparation', async t => {
  const f = fixture(t), first = f.runtime()
  f.register.state.nextCreate = apply => {
    f.register.state.nextCreate = commit => { commit(); throw new Error('commit ack lost') }
    return apply()
  }
  assert.equal((await first.engine.decide(f.input(), f.session('dsa'))).process.state, 'CERRADA')
  const restarted = f.restart()
  assert.equal((await restarted.engine.reconcile(f.input(), f.session('dsa'))).repeated, true)
  const barrier = dependency => assertObligationWriteAllowed(restarted.config, documentId, f.envelope, dependency, f.fetchImpl)
  await assert.rejects(barrier('dsa'), /INTERVENTION_CLOSED/)
  await assert.doesNotReject(barrier('dti'))
  const prepared = [...f.register.nodes.values()].find(node => node.name.endsWith('-prepared.json'))
  const originalContent = prepared.content
  prepared.content = JSON.stringify({ ...JSON.parse(originalContent), reason: 'tampered' })
  await assert.rejects(barrier('dsa'), /REGISTER_INVALID/)
  prepared.content = originalContent
  f.register.nodes.delete(prepared.name)
  await assert.rejects(barrier('dsa'), /REGISTER_INVALID/)
  assert.ok(f.register.methods.every(method => ['GET', 'POST'].includes(method)))
})
test('unverified registry, missing authority and pending obligations fail before a protected write', async t => {
  const f = fixture(t), { engine } = f.runtime()
  f.state.authorized = false
  await assert.rejects(engine.decide(f.input(), f.session('dsa')), /AUTHORITY_NOT_VERIFIED/)
  f.state.authorized = true
  f.state.met = false
  await assert.rejects(engine.decide(f.input(), f.session('dsa')), /REQUIREMENTS_NOT_MET/)
  f.register.state.denyRead = true
  await assert.rejects(assertObligationWriteAllowed(f.settings, documentId, f.envelope, 'dsa', f.fetchImpl), /REGISTER_UNAVAILABLE/)
  assert.equal(f.posts(), 0)
})
test('Seguimiento updates authorized rows without exposing closure actor or intent details', async () => {
  const item = id => ({ document: { id }, assignmentStatus: 'UNASSIGNED' })
  const workload = { assignments: ['closed', 'denied'].map(id => ({ document: { id } })),
    coverage: { status: 'INDETERMINATE' }, receivedDocuments: {
      counts: { UNASSIGNED: 3, CLOSED: 0, UNVERIFIABLE: 0 }, items: ['closed', 'prepared', 'denied'].map(item),
    } }
  await annotateWorkloadClosures(workload, ids => {
    assert.deepEqual(new Set(ids), new Set(['closed', 'prepared', 'denied']))
    return new Map([['closed', 'COMMITTED'], ['prepared', 'PREPARED'], ['denied', 'UNCERTAIN']])
  })
  assert.deepEqual(workload.receivedDocuments.counts, { UNASSIGNED: 0, CLOSED: 1, UNVERIFIABLE: 2 })
  assert.equal(workload.coverage.status, 'PARTIAL')
  assert.deepEqual(workload.assignments.map(row => row.document.id), ['denied'])
})
