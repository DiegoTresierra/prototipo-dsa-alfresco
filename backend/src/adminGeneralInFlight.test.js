import assert from 'node:assert/strict'
import test from 'node:test'
import { listAdminGeneralInFlight, trackAdminGeneralInFlight } from './adminGeneralInFlight.js'

test('tracks only live admin requests and releases each request independently', () => {
  const before = listAdminGeneralInFlight()
  const releaseFirst = trackAdminGeneralInFlight({ operationId: 'op-1', action: 'CREATE_OFFICE', startedAt: '2026-12-15T10:00:00.000Z' })
  const releaseSecond = trackAdminGeneralInFlight({ operationId: 'op-1', action: 'CREATE_OFFICE', startedAt: '2026-12-15T10:00:01.000Z' })
  try {
    assert.equal(listAdminGeneralInFlight().length, before.length + 2)
    releaseFirst()
    releaseFirst()
    const active = listAdminGeneralInFlight().slice(before.length)
    assert.equal(active.length, 1)
    assert.equal(active[0].startedAt, '2026-12-15T10:00:01.000Z')
  } finally {
    releaseFirst()
    releaseSecond()
  }
  assert.deepEqual(listAdminGeneralInFlight(), before)
})
