import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { createAdminGeneralWriterReservation } from './adminGeneralWriterReservation.js'

function repository() {
  let entry
  const methods = []
  async function fetchImpl(url, { method, body, redirect }) {
    const path = new URL(url)
    assert.equal(path.origin, 'https://alfresco.invalid')
    assert.equal(redirect, 'error')
    methods.push(method)
    if (method === 'GET') {
      assert.equal(path.searchParams.get('relativePath'), 'GD_AdminGeneral_Writer_v1')
      return entry ? Response.json({ entry }) : new Response(null, { status: 404 })
    }
    if (method === 'POST') {
      assert.equal(path.searchParams.get('autoRename'), 'false')
      if (entry) return new Response(null, { status: 409 })
      entry = { ...JSON.parse(body), id: randomUUID() }
      return Response.json({ entry }, { status: 201 })
    }
    assert.equal(method, 'DELETE')
    if (!entry || !path.pathname.endsWith('/' + entry.id)) return new Response(null, { status: 404 })
    entry = undefined
    return new Response(null, { status: 204 })
  }
  return { fetchImpl, methods }
}

const authorization = 'Basic fixture'
const machineKey = 'a'.repeat(64)
const approved = async () => {}
const live = pid => ({ state: 'running', identity: { startToken: String(pid), executable: 'fixture' } })
const writer = (repo, hostname, pid, probeProcess = live, writerKey = machineKey, localLeasePath = 'fixture-stable-journal') =>
  createAdminGeneralWriterReservation('https://alfresco.invalid', writerKey, { ...repo, hostname, pid, probeProcess, localLeasePath })

test('two hosts racing for the canonical name produce one writer', async () => {
  const repo = repository()
  const first = writer(repo, 'first', 10)
  const second = writer(repo, 'second', 20)
  const results = await Promise.allSettled([first.acquire(authorization, approved), second.acquire(authorization, approved)])
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 1)
  const [winner, loser] = results[0].status === 'fulfilled' ? [first, second] : [second, first]
  await winner.assertHeld(authorization)
  await assert.rejects(loser.assertHeld(authorization), { code: 'ADMIN_GENERAL_RESERVATION_REQUIRED' })
  await assert.rejects(loser.acquire(authorization, approved), { code: 'ADMIN_GENERAL_RESERVATION_OTHER_HOST' })
  assert.ok(!repo.methods.includes('DELETE'))
})

test('active duplicate, ambiguous identity and audit conflict cannot reclaim a reservation', async () => {
  const repo = repository()
  await writer(repo, 'same', 10).acquire(authorization, approved)
  await assert.rejects(writer(repo, 'same', 20).acquire(authorization, approved), { code: 'ADMIN_GENERAL_RESERVATION_ACTIVE' })
  const unknown = pid => pid === 10 ? { state: 'unknown' } : live(pid)
  await assert.rejects(writer(repo, 'same', 20, unknown).acquire(authorization, approved), { code: 'ADMIN_GENERAL_RESERVATION_UNVERIFIABLE' })
  const exited = pid => pid === 10 ? { state: 'exited' } : live(pid)
  await assert.rejects(writer(repo, 'same', 20, exited).acquire(authorization, async () => { throw new Error('audit incomplete') }), /audit incomplete/)
  assert.deepEqual(repo.methods.filter(m => m !== 'GET'), ['POST'])
})

test('stale owner on the same installation is replaced after audit and previous writer fails closed', async () => {
  const repo = repository()
  const first = writer(repo, 'same', 10)
  await first.acquire(authorization, approved)
  const restarted = writer(repo, 'same', 20, pid => pid === 10 ? { state: 'exited' } : live(pid))
  await assert.rejects(writer(repo, 'same', 20, live, machineKey, 'replacement-journal').acquire(authorization, approved),
    { code: 'ADMIN_GENERAL_RESERVATION_JOURNAL_MISMATCH' })
  let audits = 0
  await restarted.acquire(authorization, async () => { audits++ })
  assert.equal(audits, 2)
  await restarted.assertHeld(authorization)
  await assert.rejects(first.assertHeld(authorization), { code: 'ADMIN_GENERAL_RESERVATION_LOST' })
  assert.deepEqual(repo.methods.filter(m => m !== 'GET'), ['POST', 'DELETE', 'POST'])
  await assert.rejects(writer(repo, 'same', 30, live, 'b'.repeat(64)).acquire(authorization, approved),
    { code: 'ADMIN_GENERAL_RESERVATION_OTHER_HOST' })
})

test('an unconfigured workstation cannot acquire and an unavailable coordinator fails closed', async () => {
  const repo = repository()
  await assert.rejects(writer(repo, 'same', 10, live, '').acquire(authorization, approved), { code: 'ADMIN_GENERAL_WRITER_KEY_REQUIRED' })
  assert.deepEqual(repo.methods, [])
  const unavailable = writer({ fetchImpl: async () => { throw new Error('offline') } }, 'same', 10)
  await assert.rejects(unavailable.acquire(authorization, approved), { code: 'ADMIN_GENERAL_RESERVATION_UNAVAILABLE' })
})

test('a lost create response is recovered by the same process without a second mutation', async () => {
  const repo = repository()
  const uncertain = writer({ fetchImpl: async (url, options) => {
    const result = await repo.fetchImpl(url, options)
    if (options.method === 'POST') throw new Error('response lost')
    return result
  } }, 'same', 10)
  await assert.rejects(uncertain.acquire(authorization, approved), { code: 'ADMIN_GENERAL_RESERVATION_UNAVAILABLE' })
  await uncertain.acquire(authorization, approved)
  await uncertain.assertHeld(authorization)
  assert.deepEqual(repo.methods.filter(m => m !== 'GET'), ['POST'])
})
