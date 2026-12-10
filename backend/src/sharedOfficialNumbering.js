import { createRequire } from 'node:module'
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { sha256, stableJson } from './emissionReconciliation.js'

const require = createRequire(import.meta.url)
const fail = (message, status = 503) => Object.assign(new Error(message), { status })

export function createSharedOfficialNumbering(target, filename) {
  if (!fs.statSync(filename, { throwIfNoEntry: false })?.isFile()) throw fail('OFFICIAL_SHARED_DATABASE_REQUIRED')
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(filename)
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS official_claim (
      key TEXT PRIMARY KEY, owner TEXT NOT NULL, acquired_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS official_intent (
      key TEXT PRIMARY KEY, request TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS official_high_water (
      key TEXT PRIMARY KEY, number INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS official_completed_request (
      key TEXT PRIMARY KEY, node TEXT NOT NULL, payload TEXT NOT NULL
    );
  `)

  const key = (...values) => sha256(stableJson([target, ...values]))
  const series = scope => key(scope.documentCode, scope.documentType, scope.cycle)
  const fingerprint = (record, payload) => key(record.number, record.requestKey, payload.context.actorId, payload.context.hash)
  const getPending = db.prepare('SELECT fingerprint FROM official_intent WHERE key = ?')
  const request = (context, requestKey) => key('completed-request', context.actorId, requestKey)
  const insertPending = db.prepare('INSERT OR IGNORE INTO official_intent (key, request, fingerprint) VALUES (?, ?, ?)')
  const deletePending = db.prepare('DELETE FROM official_intent WHERE key = ? AND fingerprint = ?')
  const getHigh = db.prepare('SELECT number FROM official_high_water WHERE key = ?')
  const updateHigh = db.prepare(`INSERT INTO official_high_water (key, number) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET number = max(number, excluded.number)`)
  const acquire = db.prepare('INSERT OR IGNORE INTO official_claim (key, owner, acquired_at) VALUES (?, ?, ?)')
  const release = db.prepare('DELETE FROM official_claim WHERE key = ? AND owner = ?')
  const getCompleted = db.prepare('SELECT node, payload FROM official_completed_request WHERE key = ?')
  const putCompleted = db.prepare('INSERT OR IGNORE INTO official_completed_request (key, node, payload) VALUES (?, ?, ?)')

  function check(scope, payload, record) {
    const row = getPending.get(series(scope))
    if (!row) return false
    if (!record || row.fingerprint !== fingerprint(record, payload)) throw fail('NUMBERING_RESULT_UNCERTAIN', 409)
    return true
  }

  function assertAttempt(requestKey, context, nodeId) {
    const previous = getCompleted.get(request(context, requestKey))
    if (previous && (previous.node !== nodeId || previous.payload !== context.hash)) {
      throw fail(nodeId ? 'NUMBERING_RETRY_CONFLICT' : 'NUMBERING_RESULT_UNCERTAIN', 409)
    }
  }

  return {
    check, assertAttempt,
    maximum: scope => getHigh.get(series(scope))?.number || 0,
    begin(scope, payload, record) {
      if (!insertPending.run(series(scope), request(payload.context, record.requestKey), fingerprint(record, payload)).changes) {
        throw fail('NUMBERING_RESULT_UNCERTAIN', 409)
      }
    },
    abort(scope, payload, record) {
      if (check(scope, payload, record)) deletePending.run(series(scope), fingerprint(record, payload))
    },
    confirm(scope, payload, record) {
      db.exec('BEGIN IMMEDIATE')
      try {
        if (!record.documentId) throw fail('NUMBERING_RESULT_UNCERTAIN', 409)
        assertAttempt(record.requestKey, payload.context, record.documentId)
        const pending = check(scope, payload, record)
        updateHigh.run(series(scope), record.number)
        putCompleted.run(request(payload.context, record.requestKey), record.documentId, payload.context.hash)
        if (pending) deletePending.run(series(scope), fingerprint(record, payload))
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },
    async withClaim(kind, identity, operation) {
      const claim = key(kind, identity)
      const owner = randomUUID()
      if (!acquire.run(claim, owner, new Date().toISOString()).changes) {
        throw fail(kind === 'document' ? 'DOCUMENT_WRITE_BUSY' : 'OFFICIAL_NUMBERING_BUSY', 409)
      }
      try { return await operation() }
      finally { release.run(claim, owner) }
    },
    close: () => db.close(),
  }
}
