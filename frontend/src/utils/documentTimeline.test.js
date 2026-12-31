import test from 'node:test'
import assert from 'node:assert/strict'
import { buildDocumentTimeline } from './documentTimeline.js'

const at = '2026-12-14T15:00:00Z'

test('personal timeline keeps only authorized dispatch history, with no synthetic emission from a documentary date', () => {
  const document = { id: 'original', createdByUserId: 'creator', emissionDate: '2026-12-13' }
  const events = [
    { id: 'allowed-event', action: 'DISPATCH_CREATED', at, dispatchId: 'own' },
    { id: 'foreign-event', action: 'ASSIGNMENT_ATTENDED', at, dispatchId: 'foreign' },
    { id: 'unrelated-response', action: 'DOCUMENT_RESPONSE_LINKED', at, actorUserId: 'other' },
  ]
  const options = { requireCompleteScope: true, restrictToRecords: true }
  const { events: timeline } = buildDocumentTimeline(document, [
    { id: 'own', documentId: document.id, persistence: 'alfresco', history: events },
    { id: 'foreign', documentId: document.id, persistence: 'local', history: events },
  ], null, options)
  assert.deepEqual(timeline.map(item => item.id), ['allowed-event'])
})

test('an intervention is distinct from a definitive closure, and date-only evidence is preserved', () => {
  const document = { id: 'original', recipientDependencyId: 'DSA', documentIdentity: { officialIssuer: { userId: 'issuer' } },
    emissionDate: '2026-12-13', closedInterventions: [{ dependency: 'dsa', at, actorUserId: 'director' }] }
  const options = { requireCompleteScope: true }
  const withoutScope = buildDocumentTimeline(document, [], null, options).events
  assert.deepEqual(withoutScope.map(event => event.action), ['DOCUMENT_EMITTED', 'CLOSE_INTERVENTION'])
  assert.equal(withoutScope[0].at, '2026-12-13')
  const verified = buildDocumentTimeline(document, [], { trackingScope: { dependencies: ['dsa'], activeDependencies: [] } }, options).events
  assert.deepEqual(verified.map(event => event.action), ['DOCUMENT_EMITTED', 'CLOSE_INTERVENTION', 'DOCUMENT_CLOSED'])
})
