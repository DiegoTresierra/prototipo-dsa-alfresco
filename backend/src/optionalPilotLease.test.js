import assert from 'node:assert/strict'
import test from 'node:test'
import { acquireOptionalPilotLease } from './optionalPilotLease.js'

test('keeps the service available in read-only mode when writer lease acquisition fails', () => {
  const error = Object.assign(new Error('busy'), { code: 'LEASE_OWNER_ACTIVE' })
  let reported
  const result = acquireOptionalPilotLease(() => { throw error }, caught => { reported = caught.code })
  assert.equal(result.ready, false)
  assert.equal(reported, 'LEASE_OWNER_ACTIVE')
  assert.doesNotThrow(() => result.release())
})

test('preserves the acquired lease release callback when acquisition succeeds', () => {
  let released = false
  const result = acquireOptionalPilotLease(() => () => { released = true })
  assert.equal(result.ready, true)
  result.release()
  assert.equal(released, true)
})
