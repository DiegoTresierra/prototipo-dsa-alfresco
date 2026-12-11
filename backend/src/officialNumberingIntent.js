import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { numberingSeriesKey } from './alfrescoNumbering.js'
import { sha256, stableJson } from './emissionReconciliation.js'

const fail = (code = 'NUMBERING_RESULT_UNCERTAIN') => Object.assign(new Error(code), { status: 409 })

export function validLegacyNumberingHolds(holds) {
  return Array.isArray(holds) && holds.every(hold =>
    typeof hold?.documentCode === 'string' && /^[a-z0-9_-]+$/i.test(hold.documentCode) &&
    typeof hold.documentType === 'string' && Boolean(hold.documentType.trim()) &&
    Number.isSafeInteger(hold.cycle) && hold.cycle > 0)
}

export function createOfficialNumberingIntent(target, leasePath, holds = []) {
  const directory = leasePath + '.pending-numbering'
  const completed = leasePath + '.confirmed-numbering'
  const requestFile = (actorId, requestKey) => 'request-' + sha256(stableJson([target, actorId, requestKey]))
  const snapshot = (scope, payload, record) => ({
    series: numberingSeriesKey(scope),
    hash: payload.context.hash,
    number: record.number,
  })

  async function read(file) {
    try { return await fs.readFile(file, 'utf8') }
    catch (error) { if (error.code === 'ENOENT') return null; throw fail() }
  }

  async function readRecord(file) {
    const raw = await read(file)
    if (raw === null) return null
    try {
      const value = JSON.parse(raw)
      if (typeof value.series !== 'string' || !/^[0-9a-f]{64}$/.test(value.hash) ||
          !Number.isSafeInteger(value.number) || value.number < 1) throw fail()
      return value
    } catch { throw fail() }
  }

  async function write(dir, name, value) {
    const temporary = path.join(dir, '.writing-' + randomUUID())
    try {
      await fs.mkdir(dir, { recursive: true, mode: 0o700 })
      await fs.writeFile(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600, flush: true })
      await fs.link(temporary, path.join(dir, name))
    } catch { throw fail() }
    finally { await fs.unlink(temporary).catch(() => {}) }
  }

  async function assertAttempt(requestKey, context, nodeId) {
    const name = requestFile(context.actorId, requestKey)
    const receipt = await readRecord(path.join(completed, name))
    if (receipt && (receipt.documentId !== nodeId || receipt.hash !== context.hash)) {
      throw fail(nodeId ? 'NUMBERING_RETRY_CONFLICT' : 'NUMBERING_RESULT_UNCERTAIN')
    }
    const attempt = await readRecord(path.join(directory, name))
    if (attempt && (!nodeId || attempt.hash !== context.hash)) throw fail()
  }

  async function check(scope, payload, record) {
    const { actorId, hash } = payload.context
    const name = requestFile(actorId, payload.requestKey || record?.requestKey)
    const series = numberingSeriesKey(scope)
    const codes = new Set([scope.documentCode, payload.context.legacyDocumentCode].filter(Boolean))
    const type = scope.documentType
    const unitPrefix = scope.sequence?.unitId
      ? scope.sequence.dependency + '-' + scope.documentCode.split('_u_')[1]
      : null
    if (!record && holds.some(hold =>
      (codes.has(hold.documentCode) || unitPrefix && (hold.documentCode === unitPrefix || hold.documentCode.startsWith(unitPrefix + '-'))) &&
      hold.documentType.trim().toUpperCase() === type?.trim().toUpperCase() && hold.cycle === scope.cycle)) {
      throw fail('OFFICIAL_LEGACY_NUMBERING_RECONCILIATION_REQUIRED')
    }
    for (const code of codes) {
      const legacyFile = sha256(stableJson([target, type, code, scope.cycle]))
      const legacy = await read(path.join(directory, legacyFile))
      if (legacy !== null && (!record || legacy !== sha256(stableJson([type, code, scope.cycle,
        record.number, record.requestKey, actorId, hash])))) throw fail()
    }
    let names
    try { names = await fs.readdir(directory) }
    catch (error) { if (error.code === 'ENOENT') return false; throw fail() }
    let own = false
    for (const candidate of names.filter(item => /^request-[a-f0-9]{64}$/.test(item))) {
      const value = await readRecord(path.join(directory, candidate))
      if (!value) continue
      if (candidate === name) {
        if (!record || value.hash !== hash || value.series !== series || value.number !== record.number) throw fail()
        own = true
      } else if (value.series === series && !record) {
        throw fail()
      }
    }
    return own
  }

  return {
    check, assertAttempt,
    async assertCoverage(scope, records) {
      let names
      try { names = await fs.readdir(completed) }
      catch (error) { if (error.code === 'ENOENT') return; throw fail() }
      const visibleNumbers = new Map(records.map(record => [record.documentId, record.number]))
      const series = numberingSeriesKey(scope)
      for (const name of names.filter(item => /^request-[a-f0-9]{64}$/.test(item))) {
        const receipt = await readRecord(path.join(completed, name))
        if (receipt?.series === series && visibleNumbers.get(receipt.documentId) !== receipt.number) {
          throw fail('NUMBERING_COVERAGE_NOT_VERIFIED')
        }
      }
    },
    async begin(scope, payload, record) {
      await write(directory, requestFile(payload.context.actorId, record.requestKey), snapshot(scope, payload, record))
    },
    async abort(scope, payload, record) {
      const name = requestFile(payload.context.actorId, record.requestKey)
      const file = path.join(directory, name)
      const value = await readRecord(file)
      if (!value || stableJson(value) !== stableJson(snapshot(scope, payload, record))) throw fail()
      try { await fs.unlink(file) } catch { throw fail() }
    },
    async confirm(scope, payload, record) {
      if (!record.documentId) throw fail()
      const own = await check(scope, payload, record)
      await assertAttempt(record.requestKey, payload.context, record.documentId)
      const name = requestFile(payload.context.actorId, record.requestKey)
      if (!await readRecord(path.join(completed, name))) {
        await write(completed, name, { ...snapshot(scope, payload, record), documentId: record.documentId })
      }
      if (own) {
        try { await fs.unlink(path.join(directory, name)) } catch { throw fail() }
      }
    },
  }
}
