import assert from 'node:assert/strict'
import test from 'node:test'
import { adminOfficeRemovalAssessmentFingerprint, consumeAdminOfficeRemovalAuthorization,
  issueAdminOfficeRemovalAuthorization } from './adminGeneralRemovalReauth.js'

const binding = { sessionId: 'session-1', userId: 'Admin_ALF', officeId: 'office-1', officeCode: 'NEW',
  operationId: 'retire-office-1', assessmentFingerprint: 'assessment-1' }

test('office retirement reauthentication is bound, expires and is single-use', () => {
  let now = 10_000
  const { token } = issueAdminOfficeRemovalAuthorization(binding, { now: () => now })
  assert.equal(consumeAdminOfficeRemovalAuthorization(token, { ...binding, officeCode: 'OTHER' }, { now: () => now }), false)
  assert.equal(consumeAdminOfficeRemovalAuthorization(token, binding, { now: () => now }), false)

  const second = issueAdminOfficeRemovalAuthorization(binding, { now: () => now })
  assert.equal(consumeAdminOfficeRemovalAuthorization(second.token, binding, { now: () => now }), true)
  assert.equal(consumeAdminOfficeRemovalAuthorization(second.token, binding, { now: () => now }), false)

  const third = issueAdminOfficeRemovalAuthorization(binding, { now: () => now })
  now += 120_001
  assert.equal(consumeAdminOfficeRemovalAuthorization(third.token, binding, { now: () => now }), false)
})

test('assessment fingerprint changes when the preflight outcome changes', () => {
  const ready = { office: { id: 'office-1', code: 'NEW' }, blockers: [], checks: { assignments: { status: 'VERIFIED', count: 0 } } }
  const blocked = { ...ready, blockers: [{ code: 'ACTIVE_ASSIGNMENTS' }] }
  assert.notEqual(adminOfficeRemovalAssessmentFingerprint(ready), adminOfficeRemovalAssessmentFingerprint(blocked))
})
