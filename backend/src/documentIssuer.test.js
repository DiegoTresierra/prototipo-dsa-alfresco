import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveDocumentIssuer } from './documentIssuer.js'
import { officialFixture } from './testFixtures/officialEmission.js'
import { validateAttentionInput } from './attentionPolicy.js'
const unitId = 'GROUP_GD_DTI_U_UNIT'
function configure(f, role, actorId = 'author-fixture') {
  f.conditions.actorRole = role
  const roleGroup = f.settings.groupMappings.functions[role]
  f.conditions.actorGroups = ['GROUP_GD_DTI', roleGroup, unitId]
  f.groups.set(unitId, { id: unitId, displayName: 'DTI UNIT' })
  if (!f.groupMembers.has(unitId)) f.groupMembers.set(unitId, [])
  const members = f.groupMembers.get(unitId)
  if (!members.some(member => member.entry.id === actorId)) members.push({ type: 'PERSON', entry: { id: actorId } })
  const children = f.groupMembers.get('GROUP_GD_DTI')
  if (!children.some(member => member.entry.id === unitId)) children.push({ type: 'GROUP', entry: { id: unitId } })
  const roleMembers = f.groupMembers.get(roleGroup)
  if (!roleMembers.some(member => member.entry.id === actorId)) roleMembers.push({ type: 'PERSON', entry: { id: actorId } })
  if (!f.people.has(actorId)) f.people.set(actorId, { id: actorId, firstName: 'Bob', lastName: 'Other' })
  return { ...f.session('DTI', actorId), functionalRole: role }
}
for (const role of ['jefe-unidad', 'especialista']) test(`${role} issues one numbered own PDF without recipient, reception or ACL mutation`, async t => {
  const f = officialFixture(t), actor = configure(f, role)
  const request = { ...f.input('own-emission'), recipientDependency: '', receiptCategory: '' }
  const first = await f.service.issue(actor, request)
  assert.equal(first.receivedEntry, null); assert.equal(first.distributed, false)
  assert.equal(first.emittedEntry.properties['gd:numero'], '1')
  assert.equal(first.emittedEntry.properties['gd:codigoDocumental'], 'DTI-UNIT-AF')
  assert.equal(first.emittedEntry.properties['gd:dependenciaOrigen'], 'DTI')
  assert.ok(!first.emittedEntry.properties['gd:dependenciaDestino'])
  assert.equal(first.emittedEntry.properties['gd:asignaciones'], undefined)
  assert.equal(f.children.get('DSA-attention').length, 0)
  assert.ok(!f.calls.some(c => c.path.endsWith('/secondary-children')))
  f.restart()
  const repeat = await f.service.issue(actor, request)
  assert.equal(repeat.emittedEntry.id, first.emittedEntry.id)
  assert.equal(f.calls.filter(c => c.method === 'POST' && c.path.endsWith('/children')).length, 1)
})
test('same shared issuer keeps direction, unit and personal sequences independent', async t => {
  const f = officialFixture(t)
  const own = { ...f.input('own'), recipientDependency: '', receiptCategory: '' }
  const d = await f.service.issue(f.session('DTI'), { ...own, requestKey: 'direction' })
  const head = configure(f, 'jefe-unidad'), h = await f.service.issue(head, { ...own, requestKey: 'head' })
  const specialist = configure(f, 'especialista', 'specialist-fixture'), s = await f.service.issue(specialist, { ...own, requestKey: 'specialist' })
  assert.deepEqual([d, h, s].map(r => r.emittedEntry.properties['gd:numero']), ['1', '1', '1'])
  assert.deepEqual([d, h, s].map(r => r.emittedEntry.properties['gd:codigoDocumental']), ['DTI', 'DTI-UNIT-AF', 'DTI-UNIT-BO'])
})
test('missing group, wrong hierarchy, absent membership and duplicate initials fail before PDF creation', async t => {
  for (const kind of ['missing', 'wrong-hierarchy', 'absent-membership', 'duplicate']) {
    const f = officialFixture(t), actor = configure(f, 'especialista')
    if (kind === 'missing') f.conditions.actorGroups = ['GROUP_GD_DTI', 'GROUP_GD_ESPECIALISTA']
    if (kind === 'wrong-hierarchy') f.groupMembers.get('GROUP_GD_DTI').length = 0
    if (kind === 'absent-membership') f.groupMembers.set(unitId, [])
    if (kind === 'duplicate') {
      f.people.set('other-person', { id: 'other-person', firstName: 'Alice', lastName: 'Fixture' })
      f.groupMembers.get(unitId).push({ type: 'PERSON', entry: { id: 'other-person' } })
      f.groupMembers.get('GROUP_GD_ESPECIALISTA').push({ type: 'PERSON', entry: { id: 'other-person' } })
    }
    await assert.rejects(f.service.issue(actor, { ...f.input(kind), recipientDependency: '', receiptCategory: '' }), /DOCUMENT_ISSUER_/)
    assert.ok(!f.calls.some(c => c.method === 'POST'))
  }
})
test('own emission is not permission to distribute or bypass Direction review', async t => {
  const f = officialFixture(t), actor = configure(f, 'especialista')
  await assert.rejects(f.service.issue(actor, f.input('distributed', 'DTI')), /DOCUMENT_DISTRIBUTION_AUTHORITY_PENDING/)
  assert.ok(!f.calls.some(c => c.method === 'POST'))
})
test('GET-based code resolver rejects incomplete group pagination', async () => {
  const identity = { dependency: 'DTI', functionalRole: 'especialista', person: { id: 'person-fixture', firstName: 'Ignored Name' },
    groups: ['GROUP_GD_DTI', 'GROUP_GD_ESPECIALISTA', unitId] }
  const settings = { groupMappings: { dependencies: { DTI: 'GROUP_GD_DTI' }, functions: { especialista: 'GROUP_GD_ESPECIALISTA' } } }
  const get = async path => path.includes('/members') ? { list: { entries: [], pagination: { count: 0, skipCount: 0, totalItems: 1, hasMoreItems: true } } } :
    { entry: { id: path.endsWith(encodeURIComponent(unitId)) ? unitId : 'GROUP_GD_DTI' } }
  await assert.rejects(resolveDocumentIssuer(settings, identity, get), /DIRECTORY_INVALID/)
})
test('annex and antecedent cannot be relabeled as a response by the existing API', () => {
  for (const relationType of ['annex', 'antecedent']) assert.throws(() => validateAttentionInput({ relationType }), /DOCUMENT_RELATION_TYPE_NOT_SUPPORTED/)
})
test('technical emission identity must be explicitly non-administrative before any PDF creation', async t => {
  for (const capability of [true, undefined]) {
    const f = officialFixture(t)
    f.conditions.adminService = capability === true
    f.conditions.missingServiceCapabilities = capability === undefined
    await assert.rejects(f.service.issue(f.session(), f.input()), /SERVICE_IDENTITY_REJECTED/)
    assert.ok(!f.calls.some(c => c.method === 'POST'))
  }
})
test('own emission timeout reconciles the same UUID and simultaneous retries do not allocate another PDF', async t => {
  const f = officialFixture(t), actor = configure(f, 'especialista')
  const request = { ...f.input('own-timeout'), recipientDependency: '', receiptCategory: '' }
  f.conditions.timeoutAfterCreate = true
  await assert.rejects(f.service.issue(actor, request))
  // An uncertain live issuer deliberately retains its lease. Reconcile it first;
  // never remove a writer lock to make a simulated restart pass.
  const [a, b] = await Promise.all([f.service.issue(actor, request), f.service.issue(actor, request)])
  assert.equal(a.emittedEntry.id, b.emittedEntry.id)
  assert.equal(a.emittedEntry.properties['gd:numero'], '1')
  f.restart()
  assert.equal((await f.service.issue(actor, request)).emittedEntry.id, a.emittedEntry.id)
  assert.equal(f.calls.filter(c => c.method === 'POST' && c.path.endsWith('/children')).length, 1)
})
