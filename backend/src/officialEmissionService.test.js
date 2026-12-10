import test from 'node:test'
import assert from 'node:assert/strict'
import { officialFixture } from './testFixtures/officialEmission.js'
import { legacyFingerprint, sha256 } from './emissionReconciliation.js'
import { createOfficialEmissionService } from './officialEmissionService.js'
import { numberingScope } from './numberingStore.js'
import fs from 'node:fs'
import path from 'node:path'

test('January boundaries use one clock reference and idempotent replays never read the current clock', async (t) => {
  const f = officialFixture(t)
  f.service.release()
  let reads = 0
  let instant = new Date('2027-01-01T04:59:59.999Z') // December 31 in Lima.
  const service = createOfficialEmissionService(f.settings, f.fetch, () => {
    reads++
    return reads % 2 === 1 ? instant : new Date('2030-01-02T05:00:00Z')
  })
  f.beforeCleanup(() => service.release())
  for (const [key, at, date, cycle] of [
    ['year-change', '2027-01-01T04:59:59.999Z', '2026-12-31', 2026],
    ['january-first', '2027-01-02T04:59:59.999Z', '2027-01-01', 2026],
    ['january-second', '2027-01-02T05:00:00.001Z', '2027-01-02', 2027],
  ]) {
    reads = 0; instant = new Date(at)
    const first = await service.issue(f.session(), f.input(key))
    const properties = first.emittedEntry.properties
    assert.equal(reads, 1)
    assert.equal(properties['gd:fechaDocumento'], date)
    assert.equal(properties['gd:cicloDocumental'], cycle)
    assert.equal(numberingScope('DSA', 'Oficio', new Date(date + 'T12:00:00Z')).cycle, cycle)
    const repeat = await service.issue(f.session(), f.input(key))
    assert.equal(reads, 1, 'a replay must use its recorded temporal data')
    assert.equal(repeat.emittedEntry.id, first.emittedEntry.id)
    assert.equal(repeat.emittedEntry.properties['gd:fechaDocumento'], date)
    assert.equal(repeat.emittedEntry.properties['gd:cicloDocumental'], cycle)
  }
})

test('official creation persists verified descriptive fields and replays retain the original documentary date', async (t) => {
  const f = officialFixture(t)
  const input = f.input('descriptive')
  const first = await f.service.issue(f.session(), input)
  const p = first.emittedEntry.properties
  assert.equal(p['gd:tipoDocumental'], input.documentType)
  assert.equal(p['gd:dependenciaOrigen'], 'DSA')
  assert.equal(p['gd:dependenciaDestino'], 'DTI')
  assert.equal(p['gd:remitente'], f.session().alfresco.id)
  assert.match(p['gd:fechaDocumento'], /^\d{4}-\d{2}-\d{2}$/)
  const repeat = await f.service.issue(f.session(), input)
  assert.equal(repeat.emittedEntry.id, first.emittedEntry.id)
  assert.equal(repeat.emittedEntry.properties['gd:fechaDocumento'], p['gd:fechaDocumento'])
  assert.deepEqual(first.metadataWarnings, ['DOCUMENT_PRIORITY_NOT_PERSISTED', 'ACADEMIC_PERIOD_NOT_PERSISTED'])
})

test('resolution issuance is limited to verified Direction membership', async (t) => {
  for (const role of ['jefe-unidad', 'especialista']) {
    const f = officialFixture(t)
    f.conditions.actorRole = role
    const actor = { ...f.session('DSA'), functionalRole: role }
    await assert.rejects(f.service.issue(actor, { ...f.input(`resolution-${role}`), documentType: 'RESOLUCION' }),
      /OFFICIAL_DOCUMENT_TYPE_AUTHORITY_REQUIRED/)
    assert.equal(f.calls.filter(call => call.method === 'POST').length, 0)
  }
  const f = officialFixture(t)
  const result = await f.service.issue(f.session('DSA'), { ...f.input('direction-resolution'), documentType: 'RESOLUCION' })
  assert.equal(result.emittedEntry.properties['gd:tipoDocumental'], 'RESOLUCION')
})

test('real REST adapter creates PDF and metadata atomically, serializes requests, verifies GET and secondary distribution', async (t) => {
  const f = officialFixture(t)
  const results = await Promise.all(['a', 'b'].map((key) => f.service.issue(f.session('DSA', `test-director-${key}`), f.input(key))))
  assert.deepEqual(results.map((r) => r.emittedEntry.properties['gd:numero']), ['1', '2'])
  assert.deepEqual(results.map((r) => JSON.parse(r.emittedEntry.properties['gd:identidadEmision']).actorId), ['test-director-a', 'test-director-b'])
  assert.ok(results.every((r) => r.emittedEntry.id === r.receivedEntry.id))
  assert.equal(f.children.get('DTI-attention').length, 2)
  assert.equal(f.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/children')).length, 2)
  assert.ok(f.calls.some((c) => c.method === 'GET' && c.path.endsWith('/content')))
  const other = await f.service.issue(f.session('DTI'), f.input('other', 'DTI'))
  assert.equal(other.emittedEntry.properties['gd:numero'], '1')
  assert.equal(other.emittedEntry.properties['gd:codigoDocumental'], 'DTI')
})

test('same actor/key/hash replays after restart; changed bytes or parameters conflict and previous cycle is retained', async (t) => {
  const f = officialFixture(t)
  f.clock.now = new Date('2027-01-01T20:00:00Z')
  const first = await f.service.issue(f.session(), f.input())
  f.clock.now = new Date('2027-01-02T05:00:00Z')
  f.restart()
  const repeat = await f.service.issue(f.session(), f.input())
  assert.equal(repeat.emittedEntry.id, first.emittedEntry.id)
  assert.equal(repeat.emittedEntry.properties['gd:cicloDocumental'], 2026)
  await assert.rejects(f.service.issue(f.session(), { ...f.input(), title: 'different' }), /RETRY_CONFLICT/)
  await assert.rejects(f.service.issue(f.session(), { ...f.input(), file: Buffer.from('%PDF-other') }), /RETRY_CONFLICT/)
  const next = await f.service.issue(f.session(), f.input('new-cycle'))
  assert.equal(next.emittedEntry.properties['gd:cicloDocumental'], 2027)
  assert.equal(next.emittedEntry.properties['gd:numero'], '1')
})

test('timeout after create blocks next allocation and restart until same-key reconciliation succeeds', async (t) => {
  const f = officialFixture(t)
  f.conditions.timeoutAfterCreate = true
  await assert.rejects(f.service.issue(f.session(), f.input()), (e) => e.uncertain === true)
  await assert.rejects(f.service.issue(f.session(), f.input('another')), /NUMBERING_RESULT_UNCERTAIN/)
  assert.throws(() => f.restart(), /LEASE_UNAVAILABLE/)
  const recovered = await f.service.issue(f.session(), f.input())
  assert.equal(recovered.emittedEntry.properties['gd:numero'], '1')
  assert.equal(f.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/children')).length, 1)
  f.restart()
})

test('actor ACL, receiving read prerequisites, role and creation denials never change ACL', async (t) => {
  const f = officialFixture(t)
  await assert.rejects(f.service.issue({ ...f.session(), functionalRole: 'jefe-unidad' }, f.input()), /INSTITUTIONAL_IDENTITY_REJECTED/)
  await assert.rejects(f.service.issue({ ...f.session(), functionalRole: 'especialista' }, f.input()), /INSTITUTIONAL_IDENTITY_REJECTED/)
  f.conditions.noRecipientRead = true
  const permitted = await f.service.issue(f.session(), f.input('node-allowed'))
  assert.equal(permitted.emittedEntry.properties['gd:numero'], '1')
  f.conditions.noRecipientRead = false
  f.conditions.createDenied = true
  await assert.rejects(f.service.issue(f.session(), f.input('creation-denied')), (e) => e.uncertain === true)
  assert.ok(f.calls.every((c) => !['PUT', 'PATCH', 'DELETE'].includes(c.method)))
})

test('legacy data blocks unless explicitly approved and fingerprinted; changes invalidate exclusion; cancelled official numbers remain used', async (t) => {
  const f = officialFixture(t)
  const legacy = { file: Buffer.from('legacy test'), id: 'legacy', nodeType: 'cm:content', isFile: true, properties: { 'gd:numero': 'TEST-MF-001' }, content: { mimeType: 'application/pdf' } }
  f.nodes.set('legacy', legacy); f.children.get('DSA-emitted').push('legacy')
  await assert.rejects(f.service.issue(f.session(), f.input()), /RECONCILIATION_REQUIRED/)
  assert.equal(f.calls.filter((c) => c.method === 'POST').length, 0)
  f.manifest.exclusions.push({ documentId: 'legacy', contentSha256: sha256(legacy.file), fingerprint: legacyFingerprint(legacy, sha256(legacy.file)), reason: 'approved controlled test' })
  f.writeManifest(); f.restart()
  const first = await f.service.issue(f.session(), f.input())
  first.emittedEntry.properties['gd:estado'] = 'ANULADO'
  f.nodes.get(first.emittedEntry.id).properties['gd:estado'] = 'ANULADO'
  assert.equal((await f.service.issue(f.session(), f.input('next'))).emittedEntry.properties['gd:numero'], '2')
  legacy.properties['gd:numero'] = 'changed'
  await assert.rejects(f.service.issue(f.session(), f.input('changed-exclusion')), /RECONCILIATION_CHANGED/)
})

test('a failed GET or content mismatch is never absence and never authorizes another upload', async (t) => {
  const f = officialFixture(t)
  f.conditions.corruptContent = true
  await assert.rejects(f.service.issue(f.session(), f.input()), (e) => e.uncertain === true)
  f.conditions.corruptContent = false
  f.conditions.readDenied = true
  await assert.rejects(f.service.issue(f.session(), f.input()), /ALFRESCO_REJECTED/)
  assert.equal(f.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/children')).length, 1)
})

test('empty DSA sequence does not require approval for incompatible DTI histories', async (t) => {
  const f = officialFixture(t)
  f.settings.officialEmission.reconciliationPath = ''
  f.settings.officialEmission.reconciliationSha256 = ''
  f.restart()
  const legacy = { id: 'DTI-only-legacy', nodeType: 'cm:content', isFile: true, properties: { 'gd:numero': 'TEST-001' }, content: { mimeType: 'application/pdf' } }
  f.nodes.set(legacy.id, legacy); f.children.get('DTI-emitted').push(legacy.id)
  assert.equal((await f.service.issue(f.session(), f.input())).emittedEntry.properties['gd:numero'], '1')
  await assert.rejects(f.service.issue(f.session('DTI'), f.input('dti', 'DTI')), /RECONCILIATION_REQUIRED/)
})

test('missing recipient node read is an explicit partial, with no ACL write or association until manual authorization', async (t) => {
  const f = officialFixture(t)
  f.conditions.noRecipientRead = true
  f.conditions.noNodeRecipientRead = true
  await assert.rejects(f.service.issue(f.session(), f.input()), (error) => {
    assert.equal(error.message, 'OFFICIAL_RECIPIENT_NODE_READ_REQUIRED')
    assert.equal(error.emittedNodeId, 'pdf-1')
    assert.equal(error.uncertain, true)
    return true
  })
  assert.equal(f.children.get('DTI-attention').length, 0)
  assert.equal(f.calls.filter((call) => call.method === 'POST' && call.path.endsWith('/children')).length, 1)
  // Authorized operator intervention is simulated only in repository state.
  f.nodes.get('pdf-1').permissions = { isInheritanceEnabled: true, locallySet: [{ authorityId: 'GROUP_DTI', name: 'Consumer', accessStatus: 'ALLOWED' }] }
  const recovered = await f.service.issue(f.session(), f.input())
  assert.equal(recovered.emittedEntry.id, 'pdf-1')
  assert.equal(f.children.get('DTI-attention').length, 1)
  assert.ok(f.calls.every((call) => !['PUT', 'PATCH', 'DELETE'].includes(call.method)))
  assert.equal(f.calls.filter((call) => call.method === 'POST' && call.path.endsWith('/children')).length, 1)
})

test('secondary association denial does not bypass permissions or duplicate the PDF', async (t) => {
  const f = officialFixture(t)
  f.conditions.associationDenied = true
  await assert.rejects(f.service.issue(f.session(), f.input()), (error) => error.uncertain === true)
  assert.equal(f.children.get('DTI-attention').length, 0)
  assert.equal(f.calls.filter((call) => call.method === 'POST' && call.path.endsWith('/children')).length, 1)
})

test('legitimate attention changes do not invalidate approved test classification during emission', async (t) => {
  const f = officialFixture(t)
  const bytes = Buffer.from('legacy test')
  const node = { id: 'test-active', nodeType: 'cm:content', isFile: true, parentId: 'DSA-emitted', file: bytes,
    properties: { 'gd:numero': 'TEST', 'gd:asignaciones': JSON.stringify({ schemaVersion: 1, revision: 0, documentId: 'test-active', dispatches: [], history: [] }) }, content: { mimeType: 'application/pdf' } }
  f.nodes.set(node.id, node); f.children.get('DSA-emitted').push(node.id)
  f.manifest.exclusions.push({ documentId: node.id, contentSha256: sha256(bytes), fingerprint: legacyFingerprint(node, sha256(bytes)), reason: 'approved test' })
  f.writeManifest(); f.restart()
  node.properties['gd:asignaciones'] = JSON.stringify({ schemaVersion: 1, revision: 1, documentId: 'test-active', dispatches: [], history: [] })
  node.properties['gd:estado'] = 'ATENDIDO'
  node.modifiedAt = '2026-11-19T00:00:00Z'
  assert.equal((await f.service.issue(f.session(), f.input())).emittedEntry.properties['gd:numero'], '1')
})

test('controlled official issuance holds its own lease with dispatch and attention switched off', async t => {
  const f = officialFixture(t)
  f.settings.dispatchPilot.writesEnabled = false
  f.settings.dispatchPilot.attentionWritesEnabled = false
  const service = f.restart()
  const result = await service.issue(f.session(), f.input('official-only'))
  assert.equal(result.emittedEntry.properties['gd:numero'], '1')
  assert.equal(result.emittedEntry.id, result.receivedEntry.id)
})

for (const failAt of ['timeoutBeforeCreate', 'timeoutAfterCreate']) {
  test('numbering intent survives restart and operator recovery of the lease after ' + failAt, async t => {
    const f = officialFixture(t)
    f.conditions[failAt] = true
    const original = f.input('durable-series')
    await assert.rejects(f.service.issue(f.session(), original), /NUMBERING_RESULT_UNCERTAIN/)
    // Simulate the prior process being gone and its stale OS lease having been reconciled.
    fs.unlinkSync(f.settings.officialEmission.leasePath)
    const service = f.restart()
    await assert.rejects(service.issue(f.session(), f.input('other-key')), /NUMBERING_RESULT_UNCERTAIN/)
    if (failAt === 'timeoutAfterCreate') {
      const recovered = await service.issue(f.session(), original)
      assert.equal(recovered.emittedEntry.properties['gd:numero'], '1')
      assert.equal((await service.issue(f.session(), f.input('next-key'))).emittedEntry.properties['gd:numero'], '2')
    } else {
      await assert.rejects(service.issue(f.session(), original), /NUMBERING_RESULT_UNCERTAIN/)
    }
    const posted = f.calls.filter(call => call.method === 'POST' && call.path.endsWith('/children'))
    assert.equal(posted.length, failAt === 'timeoutAfterCreate' ? 2 : 1)
  })
}
test('DTI retries the association without requiring a recipient ACL or creating another PDF', async (t) => {
  const f = officialFixture(t)
  const session = f.session('DTI')
  const input = f.input('direct-delivery', 'DTI')
  f.conditions.noNodeRecipientRead = true
  f.conditions.associationDenied = true
  const pending = await f.service.issue(session, input)
  assert.equal(pending.emissionConfirmed, true)
  assert.equal(pending.number, 1)
  assert.equal(pending.distributionPending, true)
  assert.equal(pending.distributionError, 'Alfresco denied association')
  assert.equal(pending.distributionStatus, 403)
  assert.equal(f.nodes.get(pending.emittedEntry.id).parentId, 'DTI-emitted')
  assert.deepEqual(f.children.get('DSA-attention'), [])
  assert.deepEqual(f.calls.filter((call) => call.method === 'POST').map((call) => [call.path.split('/nodes/')[1], call.authorization]), [
    ['DTI-emitted/children', session.authorization],
    ['DSA-attention/secondary-children', 'Basic ' + Buffer.from('fixture_distribution:test-only').toString('base64')],
  ])
  assert.equal(f.calls.some((call) => call.path.includes('/classes/') || call.path.includes('/cmm/')), false)
  await assert.rejects(f.service.retryDirectDistribution(f.session('DTI', 'another-director'), {
    nodeId: pending.emittedEntry.id, requestKey: input.requestKey,
  }), /OFFICIAL_CREATED_NODE_SCOPE_REJECTED/)
  f.conditions.associationDenied = false
  for (let i = 0; i < 2; i++) {
    const retry = await f.service.retryDirectDistribution(session, { nodeId: pending.emittedEntry.id, requestKey: input.requestKey })
    assert.equal(retry.distributed, true)
    assert.equal(retry.receivedEntry.id, pending.emittedEntry.id)
  }
  assert.deepEqual(f.children.get('DSA-attention'), [pending.emittedEntry.id])
  assert.deepEqual(f.nodes.get(pending.emittedEntry.id).permissions, { isInheritanceEnabled: true, inherited: [] })
  assert.equal(f.calls.filter((call) => call.method === 'POST' && call.path.endsWith('/children')).length, 1)
  assert.equal((await f.service.issue(session, f.input('next-direct-delivery', 'DTI'))).number, 2)
})

test('DTI releases a rejected creation, resolves a lost confirmed response and never resends an unknown creation', async (t) => {
  const f = officialFixture(t)
  const session = f.session('DTI')
  const input = f.input('direct-timeout', 'DTI')
  f.conditions.createDenied = true
  await assert.rejects(f.service.issue(session, input), { status: 403, alfrescoError: 'Alfresco denied creation' })
  assert.equal(f.children.get('DTI-emitted').length, 0)
  f.conditions.createDenied = false
  f.conditions.timeoutAfterCreate = true
  const recovered = await f.service.issue(session, input)
  assert.equal(recovered.number, 1)
  assert.equal(recovered.receivedEntry.id, recovered.emittedEntry.id)
  f.conditions.timeoutBeforeCreate = true
  const unknown = f.input('direct-unknown', 'DTI')
  await assert.rejects(f.service.issue(session, unknown), { uncertain: true })
  await assert.rejects(f.service.issue(session, { ...unknown, reconcileOnly: true }), /NUMBERING_RESULT_UNCERTAIN/)
  assert.equal(f.calls.filter((call) => call.method === 'POST' && call.path.endsWith('/children')).length, 3)
  assert.deepEqual(f.children.get('DTI-emitted'), [recovered.emittedEntry.id])
})
test('continuous emission shares numbering immediately across service instances on the authorized DEV origin', async (t) => {
  const f = officialFixture(t)
  f.service.release()
  const filename = path.join(path.dirname(f.settings.officialEmission.leasePath), 'shared.sqlite')
  fs.writeFileSync(filename, '')
  f.settings.dispatchPilot.writeProfile = 'continuous-emission'
  f.settings.officialEmission.sharedDatabase = filename
  f.settings.documentWriteAcceptance = { allowedEmissionCodes: new Set(['DTI']), readOnlyDocumentIds: new Set(),
    folderIds: new Set(Object.values(f.settings.officeInboxNodeIds).flatMap(Object.values)) }
  let releasePost
  const holdPost = new Promise(resolve => { releasePost = resolve })
  let started
  const startedPost = new Promise(resolve => { started = resolve })
  const first = createOfficialEmissionService(f.settings, async (url, options) => {
    if (options.method === 'POST' && new URL(url).pathname.endsWith('/children')) {
      started()
      await holdPost
    }
    return f.fetch(url, options)
  }, () => f.clock.now)
  const second = createOfficialEmissionService(f.settings, f.fetch, () => f.clock.now)
  f.beforeCleanup(() => { releasePost(); first.release(); second.release() })
  const session = f.session('DTI')
  const input = f.input('shared-first', 'DTI')
  const next = f.input('shared-next', 'DTI')
  const issuing = first.issue(session, input)
  await Promise.race([startedPost, issuing])
  try {
    await assert.rejects(second.issue(session, next), /OFFICIAL_NUMBERING_BUSY/)
  } finally { releasePost() }
  const confirmed = await issuing
  assert.equal(confirmed.number, 1)
  assert.equal(second.status().shared, true)
  assert.equal((await second.issue(session, next)).number, 2)
  f.conditions.timeoutBeforeCreate = true
  const lost = f.input('shared-lost', 'DTI')
  await assert.rejects(first.issue(session, lost), { uncertain: true })
  await assert.rejects(second.issue(session, lost), /NUMBERING_RESULT_UNCERTAIN/)
  assert.equal(f.calls.filter(call => call.method === 'POST' && call.path.endsWith('/children')).length, 3)
})
