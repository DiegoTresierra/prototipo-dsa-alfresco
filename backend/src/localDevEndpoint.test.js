import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:net'
import test from 'node:test'
import { backendDevHost, checkBackendDevEndpoint } from './localDevEndpoint.js'

test('a duplicate development listener is rejected before backend initialization', async () => {
  const other = createServer().listen(0, backendDevHost)
  await once(other, 'listening')
  const { port } = other.address()
  try {
    await assert.rejects(checkBackendDevEndpoint(backendDevHost, port), { code: 'EADDRINUSE' })
  } finally { await new Promise(resolve => other.close(resolve)) }
  await checkBackendDevEndpoint(backendDevHost, port)
})
