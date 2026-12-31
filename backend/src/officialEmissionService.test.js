import { acquirePilotLease } from './dispatchPilot.js'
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
  assert.deepEqual(results.map((r) => r.emittedEntry.properties['gd:numero']).sort(), ['1', '2'])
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
  assert.ok(f.calls.some(call => call.path.endsWith('/classes/gd_identificacion')))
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
test('continuous emission serializes concurrent requests without a database and recovers the same key', async t => {
  const f = officialFixture(t)
  f.service.release()
  f.settings.dispatchPilot.writeProfile = 'continuous-emission'
  f.settings.dispatchPilot.leasePath = f.settings.officialEmission.leasePath
  f.settings.officialEmission.legacyNumberingHolds = []
  f.settings.documentWriteAcceptance = { allowedEmissionCodes: new Set(['DTI']), readOnlyDocumentIds: new Set(),
    folderIds: new Set(Object.values(f.settings.officeInboxNodeIds).flatMap(Object.values)) }
  const release = acquirePilotLease(f.settings)
  const service = createOfficialEmissionService(f.settings, f.fetch, () => f.clock.now)
  f.beforeCleanup(() => { service.release(); release() })
  const session = f.session('DTI')
  const input = f.input('continuous-first', 'DTI')
  const next = f.input('continuous-next', 'DTI')
  const [first, second, replay] = await Promise.all([
    service.issue(session, input), service.issue(session, next), service.issue(session, input),
  ])
  assert.deepEqual([first.number, second.number, replay.number], [1, 2, 1])
  assert.equal(first.emittedEntry.id, replay.emittedEntry.id)
  f.conditions.timeoutBeforeCreate = true
  const lost = f.input('continuous-lost', 'DTI')
  await assert.rejects(service.issue(session, lost), { uncertain: true })
  f.clock.now = new Date('2027-01-02T05:00:00Z')
  await assert.rejects(service.issue(session, lost), /NUMBERING_RESULT_UNCERTAIN/)
  assert.equal(f.calls.filter(call => call.method === 'POST' && call.path.endsWith('/children')).length, 3)
})

test('continuous office delivery uses the authorized secondary receipt even without individual node ACL', async t => {
  const f = officialFixture(t)
  f.service.release()
  Object.assign(f.settings.dispatchPilot, { writeProfile: 'continuous-emission', leasePath: f.settings.officialEmission.leasePath })
  f.settings.officialEmission.legacyNumberingHolds = []
  f.settings.documentWriteAcceptance = { allowedEmissionCodes: new Set(['DSA']), readOnlyDocumentIds: new Set(),
    folderIds: new Set(Object.values(f.settings.officeInboxNodeIds).flatMap(Object.values)) }
  f.conditions.noNodeRecipientRead = true
  const release = acquirePilotLease(f.settings)
  const service = createOfficialEmissionService(f.settings, f.fetch, () => f.clock.now)
  f.beforeCleanup(() => { service.release(); release() })
  const input = f.input('scoped-office-delivery', 'DSA')
  const original = await service.issue(f.session('DSA'), input)
  assert.equal(original.distributed, true)
  assert.equal(original.receivedEntry.id, original.emittedEntry.id)
  const replay = await service.issue(f.session('DSA'), input)
  assert.equal(replay.emittedEntry.id, original.emittedEntry.id)
  assert.deepEqual(f.children.get('DTI-attention'), [original.emittedEntry.id])
  assert.equal(f.calls.filter(call => call.method === 'POST' && call.path.endsWith('/children')).length, 1)
})

test('continuous mode without its lease or migration inventory leaves official writes unavailable', async t => {
  const f = officialFixture(t)
  f.service.release()
  f.settings.dispatchPilot.writeProfile = 'continuous-emission'
  f.settings.dispatchPilot.leasePath = f.settings.officialEmission.leasePath
  f.settings.documentWriteAcceptance = { allowedEmissionCodes: new Set(['DTI']), readOnlyDocumentIds: new Set(),
    folderIds: new Set(Object.values(f.settings.officeInboxNodeIds).flatMap(Object.values)) }
  const session = f.session('DTI')
  const input = f.input('blocked', 'DTI')
  await assert.rejects(createOfficialEmissionService(f.settings, f.fetch).issue(session, input), /DOCUMENT_INSTITUTIONAL_WRITER_NOT_READY/)
  const release = acquirePilotLease(f.settings)
  f.beforeCleanup(release)
  await assert.rejects(createOfficialEmissionService(f.settings, f.fetch).issue(session, input), /OFFICIAL_LEGACY_NUMBERING_INVENTORY_REQUIRED/)
  assert.equal(f.calls.length, 0)
})

test('selected principal, urgency and academic period are verified in Alfresco, with no second PDF on retry', async t => {
  const f = officialFixture(t)
  f.service.release()
  f.conditions.noNodeRecipientRead = true
  const authority = { id: 'fixture-receiving-director', displayName: 'Receiving Director', role: 'direccion',
    dependency: 'DTI', deliveryAvailable: true, unit: null }
  let listed = true
  const service = createOfficialEmissionService(f.settings, f.fetch, () => f.clock.now, undefined, async (session, dep) => {
    assert.equal(session.functionalRole, 'direccion')
    assert.equal(dep, 'DTI')
    return { principals: listed ? [authority] : [], specialists: [] }
  })
  f.beforeCleanup(() => service.release())
  const input = { ...f.input('selected-director'), recipientUserId: authority.id, recipientRole: authority.role, priority: 'Urgente' }
  const first = await service.issue(f.session(), input)
  const metadata = JSON.parse(first.emittedEntry.properties['gd:identidadEmision'])
  assert.equal(metadata.priority, 'Urgente')
  assert.equal(metadata.documentPeriod, input.documentPeriod)
  assert.equal(metadata.delivery.recipient.userId, authority.id)
  assert.equal(first.receivedEntry.id, first.emittedEntry.id)
  assert.equal((await service.issue(f.session(), input)).emittedEntry.id, first.emittedEntry.id)
  listed = false
  await assert.rejects(service.issue(f.session(), { ...input, requestKey: 'stale-recipient' }), /OFFICIAL_RECIPIENT_NOT_ALLOWED/)
  assert.equal(f.calls.filter(call => call.method === 'POST' && call.path.endsWith('/children')).length, 1)
})


test('selected DTI to DSA receipt recovers a lost association response inside the original emission', async t => {
  const f = officialFixture(t)
  f.service.release()
  f.conditions.noNodeRecipientRead = true
  let associationWrites = 0
  const authority = { id: 'dsa-recipient', displayName: 'Receiving Director', role: 'direccion',
    dependency: 'DSA', unit: null, deliveryAvailable: true }
  const service = createOfficialEmissionService(f.settings, async (url, options) => {
    const result = await f.fetch(url, options)
    if (options.method === 'POST' && new URL(url).pathname.endsWith('/secondary-children')) {
      associationWrites++
      throw new Error('response lost after association')
    }
    return result
  }, () => f.clock.now, undefined, async () => ({ principals: [authority], specialists: [] }))
  f.beforeCleanup(() => service.release())
  const session = f.session('DTI')
  const input = { ...f.input('lost-filing', 'DTI'), recipientUserId: authority.id, recipientRole: authority.role }
  const result = await service.issue(session, input)
  assert.equal(result.emissionConfirmed, true)
  assert.equal(result.distributed, true)
  assert.equal(result.receivedEntry.id, result.emittedEntry.id)
  assert.deepEqual(f.children.get('DSA-attention'), [result.emittedEntry.id])
  assert.equal(associationWrites, 1)
  assert.equal(f.calls.filter(call => call.method === 'POST' && call.path.endsWith('/children')).length, 1)
  assert.ok(f.calls.every(call => !['PUT', 'PATCH', 'DELETE'].includes(call.method)))
})

test('a selected office receipt can recover by key or UUID without resending the PDF or allocating again', async t => {
  const f = officialFixture(t)
  f.service.release()
  f.conditions.noNodeRecipientRead = true
  const authority = { id: 'dsa-recipient', displayName: 'Receiving Director', role: 'direccion',
    dependency: 'DSA', unit: null, deliveryAvailable: true }
  let unavailable = true
  let filingAttempts = 0
  const service = createOfficialEmissionService(f.settings, async (url, options) => {
    if (options.method === 'POST' && new URL(url).pathname.endsWith('/secondary-children')) {
      filingAttempts++
      if (unavailable) return Response.json({}, { status: 503 })
    }
    return f.fetch(url, options)
  }, () => f.clock.now, undefined, async () => ({ principals: [authority], specialists: [] }))
  f.beforeCleanup(() => service.release())
  const session = f.session('DTI')
  const input = { ...f.input('recover-by-key', 'DTI'), recipientUserId: authority.id, recipientRole: authority.role }
  const result = await service.issue(session, input)
  assert.equal(result.distributionPending, true)
  assert.equal(filingAttempts, 2)
  unavailable = false
  await assert.rejects(service.retryDirectDistribution(f.session('DTI', 'other-director'), {
    nodeId: result.emittedEntry.id, requestKey: input.requestKey,
  }), /OFFICIAL_CREATED_NODE_SCOPE_REJECTED/)
  const recovered = await service.retryDirectDistribution(session, { requestKey: input.requestKey })
  assert.equal(recovered.distributed, true)
  assert.equal(recovered.receivedEntry.id, result.emittedEntry.id)
  assert.equal(recovered.number, result.number)
  const replay = await service.retryDirectDistribution(session, { nodeId: result.emittedEntry.id, requestKey: input.requestKey })
  assert.equal(replay.receivedEntry.id, result.emittedEntry.id)
  assert.equal(filingAttempts, 3)
  assert.equal(f.calls.filter(call => call.method === 'POST' && call.path.endsWith('/children')).length, 1)
})


for (const [source, destination] of [['DTI', 'DSA'], ['DSA', 'DTI']]) {
  test(`office receipt ${source} to ${destination} uses one PDF and the same UUID on recovery`, async t => {
    const f = officialFixture(t)
    f.conditions.noNodeRecipientRead = true
    const session = f.session(source)
    assert.equal(await f.service.officeReceiptAvailable(session, destination), true)
    assert.equal(await f.service.officeReceiptAvailable(session, source), true)
    const input = { ...f.input('office-receipt', source), deliveryMode: 'INTER_OFFICE' }
    const result = await f.service.issue(session, input)
    assert.equal(result.distributed, true)
    assert.equal(f.nodes.get(result.emittedEntry.id).parentId, source + '-emitted')
    assert.deepEqual(f.children.get(destination + '-attention'), [result.emittedEntry.id])
    assert.equal(result.receivedEntry.id, result.emittedEntry.id)
    assert.equal(result.number, 1)
    const retry = await f.service.retryDirectDistribution(session, { requestKey: input.requestKey })
    assert.equal(retry.emittedEntry.id, result.emittedEntry.id)
    assert.equal(retry.number, 1)
    const writes = f.calls.filter(call => call.method === 'POST')
    assert.deepEqual(writes.map(call => call.path.split('/nodes/')[1]), [
      source + '-emitted/children', destination + '-attention/secondary-children',
    ])
    assert.equal(writes[0].authorization, session.authorization)
    assert.match(writes[1].authorization, /^Basic /)
  })
}

test('office receipt rejects unknown directions, folder aliases and denied technical create before upload', async t => {
  const f = officialFixture(t)
  const session = f.session('DSA')
  const input = { ...f.input('denied-office'), deliveryMode: 'INTER_OFFICE' }
  for (const recipientDependency of ['OTHER', 'DSA']) {
    await assert.rejects(f.service.issue(session, { ...input, recipientDependency }), /DIRECTOR_RECIPIENT_NOT_ALLOWED/)
  }
  assert.equal(await f.service.officeReceiptAvailable(session, 'OTHER'), false)
  const office = f.settings.officeInboxNodeIds.DTI
  const saved = office.porAtender
  office.porAtender = office.emitidos
  assert.equal(await f.service.officeReceiptAvailable(session, 'DTI'), false)
  await assert.rejects(f.service.issue(session, input), /DIRECTOR_RECIPIENT_NOT_ALLOWED/)
  office.porAtender = saved
  f.nodes.get(saved).allowableOperations = []
  assert.equal(await f.service.officeReceiptAvailable(session, 'DTI'), false)
  await assert.rejects(f.service.issue(session, input), /DIRECTOR_MULTIFILING_PERMISSION_REQUIRED/)
  assert.equal(f.calls.filter(call => call.method === 'POST').length, 0)
})

test('internal office receipt and delivery to the verified actor share originals without duplicating filings', async t => {
  const f = officialFixture(t)
  f.service.release()
  const session = f.session('DSA')
  const service = createOfficialEmissionService(f.settings, f.fetch, () => f.clock.now, undefined, async (_, office) => {
    assert.equal(office, 'DSA')
    return { principals: [{ id: session.alfresco.id, displayName: 'Titular verificado', role: 'direccion',
      dependency: office, deliveryAvailable: true, unit: null }], specialists: [] }
  })
  f.beforeCleanup(() => service.release())
  const internal = { ...f.input('own-office'), recipientDependency: 'DSA', deliveryMode: 'INTERNAL' }
  const toOffice = await service.issue(session, internal)
  assert.equal(toOffice.receivedEntry.id, toOffice.emittedEntry.id)
  const toSelf = { ...internal, requestKey: 'own-account', recipientUserId: session.alfresco.id, recipientRole: 'direccion' }
  const issued = await service.issue(session, toSelf)
  const metadata = JSON.parse(issued.emittedEntry.properties['gd:identidadEmision'])
  assert.equal(metadata.delivery.recipient.userId, session.alfresco.id)
  assert.equal(metadata.delivery.mode, 'INTERNAL')
  assert.equal(issued.receivedEntry.id, issued.emittedEntry.id)
  assert.equal((await service.retryDirectDistribution(session, { requestKey: toSelf.requestKey })).emittedEntry.id, issued.emittedEntry.id)
  assert.deepEqual(f.children.get('DSA-attention'), [toOffice.emittedEntry.id, issued.emittedEntry.id])
  assert.equal(f.calls.filter(call => call.method === 'POST' && call.path.endsWith('/children')).length, 2)
  await assert.rejects(service.issue(session, { ...toSelf, requestKey: 'unknown-account', recipientUserId: 'unverified' }), /OFFICIAL_RECIPIENT_NOT_ALLOWED/)
})

test('internal filing to a verified head uses the personal and office trays without copying the PDF', async t => {
  const f = officialFixture(t)
  f.service.release()
  const head = { id: 'verified-head', displayName: 'Jefatura', role: 'jefe-unidad', dependency: 'DSA',
    unit: { id: 'verified-unit', name: 'Unidad' }, deliveryAvailable: true }
  const target = 'head-inbox'
  f.settings.userInboxNodeIds = { [head.id]: target }
  f.settings.documentWriteAcceptance = { folderIds: new Set([...f.nodes.keys(), target]) }
  f.nodes.set(target, { id: target, isFolder: true, allowableOperations: ['create'] })
  f.children.set(target, [])
  f.nodes.get('DSA-emitted').permissions.inherited.push({ authorityId: head.id, name: 'Consumer', accessStatus: 'ALLOWED' })
  const service = createOfficialEmissionService(f.settings, f.fetch, () => f.clock.now, undefined,
    async () => ({ principals: [head], specialists: [] }))
  f.beforeCleanup(() => service.release())
  const input = { ...f.input('internal-head'), recipientDependency: 'DSA',
    recipientUserId: head.id, recipientRole: head.role, recipientUnitId: head.unit.id }
  const issued = await service.issue(f.session('DSA'), input)
  const id = issued.emittedEntry.id
  assert.equal(issued.receivedEntry.id, id)
  assert.equal((await service.issue(f.session('DSA'), input)).emittedEntry.id, id)
  assert.deepEqual(f.children.get(target), [id])
  assert.deepEqual(f.children.get('DSA-attention'), [id])
  assert.equal(f.calls.filter(call => call.method === 'POST' && call.path.endsWith('/children')).length, 1)
})


test('a catalog office disabled for reception never receives an office emission', async t => {
  const f = officialFixture(t)
  f.service.release()
  const service = createOfficialEmissionService(f.settings, f.fetch, () => f.clock.now, undefined, undefined,
    async () => [{ id: 'DTI', officeActive: false }, { id: 'DSA', officeActive: true }])
  f.beforeCleanup(() => service.release())
  const session = f.session('DSA')
  assert.equal(await service.officeReceiptAvailable(session, 'DTI'), false)
  await assert.rejects(service.issue(session, { ...f.input(), deliveryMode: 'INTER_OFFICE' }), /DIRECTOR_RECIPIENT_NOT_ALLOWED/)
  assert.ok(f.calls.every(call => call.method === 'GET'))
})
