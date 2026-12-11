import assert from 'node:assert/strict'
import test from 'node:test'
import { createLeaseLifecycle } from './leaseLifecycle.js'

test('releases registered leases once in reverse acquisition order', () => {
  const events = []
  const lifecycle = createLeaseLifecycle()
  lifecycle.register(() => events.push('admin'))
  lifecycle.register(() => events.push('hierarchy'))
  lifecycle.register(() => events.push('dispatch'))
  lifecycle.releaseAll()
  lifecycle.releaseAll()
  assert.deepEqual(events, ['dispatch', 'hierarchy', 'admin'])
})

test('continues cleanup after an individual release callback fails', () => {
  const events = []
  const errors = []
  const lifecycle = createLeaseLifecycle(error => errors.push(error.message))
  lifecycle.register(() => events.push('first'))
  lifecycle.register(() => { throw new Error('close failure') })
  lifecycle.register(() => events.push('last'))
  lifecycle.releaseAll()
  assert.deepEqual(events, ['last', 'first'])
  assert.deepEqual(errors, ['close failure'])
})

test('releases a lease registered after shutdown has begun immediately', () => {
  const lifecycle = createLeaseLifecycle()
  lifecycle.releaseAll()
  let released = false
  lifecycle.register(() => { released = true })
  assert.equal(released, true)
})
