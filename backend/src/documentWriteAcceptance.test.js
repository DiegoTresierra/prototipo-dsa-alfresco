import test from 'node:test'
import assert from 'node:assert/strict'
import { isEmissionCodeAllowed, parseDocumentWriteAcceptance } from './documentWriteAcceptance.js'

const officeInboxNodeIds = { DTI: { borradores: '00000000-0000-4000-8000-000000000001', emitidos: '00000000-0000-4000-8000-000000000002' },
  DSA: { borradores: '00000000-0000-4000-8000-000000000003', emitidos: '00000000-0000-4000-8000-000000000004' } }
const timestamp = new Date('2026-12-03T00:00:00.000Z')

test('DEV scope permits empty read-only inventory and limits dynamic issuer codes to configured dependencies', () => {
  const raw = JSON.stringify({ version: 1, expiresAt: '2026-12-03T12:00:00.000Z',
    folderIds: Object.values(officeInboxNodeIds).flatMap(Object.values), readOnlyDocumentIds: [],
    allowedEmissionCodes: ['DTI-*', 'DSA-*'] })
  const scope = parseDocumentWriteAcceptance(raw, { officeInboxNodeIds, now: timestamp.getTime() })
  assert.equal(isEmissionCodeAllowed(scope, 'DTI', 'DTI'), true)
  assert.equal(isEmissionCodeAllowed(scope, 'DSA', 'DSA-UPSI-AMMR'), true)
  assert.equal(isEmissionCodeAllowed(scope, 'DTI', 'DSA-UPSI'), false)
  assert.equal(isEmissionCodeAllowed(scope, 'DSA', 'DSA-OTHER'), true)
})

test('DEV scope rejects folder drift, overlong expiry and wildcard codes outside mapped dependencies', () => {
  const base = { version: 1, expiresAt: '2026-12-03T12:00:00.000Z',
    folderIds: Object.values(officeInboxNodeIds).flatMap(Object.values), readOnlyDocumentIds: [],
    allowedEmissionCodes: ['DTI-*'] }
  assert.throws(() => parseDocumentWriteAcceptance(JSON.stringify({ ...base,
    folderIds: [...base.folderIds, '00000000-0000-4000-8000-000000000005'] }), {
    officeInboxNodeIds, now: timestamp.getTime(),
  }), /DOCUMENT_DEV_ACCEPTANCE_SCOPE_INVALID/)
  assert.throws(() => parseDocumentWriteAcceptance(JSON.stringify({ ...base, allowedEmissionCodes: ['UNKNOWN-*'] }), {
    officeInboxNodeIds, now: timestamp.getTime(),
  }), /DOCUMENT_DEV_ACCEPTANCE_SCOPE_INVALID/)
  assert.throws(() => parseDocumentWriteAcceptance(JSON.stringify({ ...base,
    expiresAt: '2026-12-04T00:00:00.001Z' }), { officeInboxNodeIds, now: timestamp.getTime() }),
  /DOCUMENT_DEV_ACCEPTANCE_SCOPE_INVALID/)
})
