import test from 'node:test'
import assert from 'node:assert/strict'
import { nodeToDocument, restrictDocumentToInboxRecipient } from './documentMapping.js'

const envelope = JSON.stringify({ schemaVersion: 1, documentId: 'pdf-1', revision: 0, dispatches: [], history: [], officialEmissions: [
    { requestKey: 'issue-1', state: 'EMITIDA', recipient: { userId: 'head-1', displayName: 'Jefa' }, specificRecipient: { userId: 'specialist-1' } },
  ] })

test('maps actual persisted recipient metadata and only exposes the delivery to addressed personal inbox users', () => {
  const document = nodeToDocument({ id: 'pdf-1', name: 'doc.pdf', properties: { 'gd:asignaciones': envelope } })
  assert.equal(document.officialDelivery.recipient.userId, 'head-1')
  assert.equal(restrictDocumentToInboxRecipient(document, 'head-1').officialDelivery.recipient.displayName, 'Jefa')
  assert.equal(restrictDocumentToInboxRecipient(document, 'specialist-1').officialDelivery.specificRecipient.userId, 'specialist-1')
  assert.equal(restrictDocumentToInboxRecipient(document, 'someone-else'), null)
})

test('ignores malformed optional delivery metadata', () => {
  const document = nodeToDocument({ id: 'pdf-2', name: 'doc.pdf', properties: { 'gd:asignaciones': '{invalid' } })
  assert.equal(document.officialDelivery, null)
})
