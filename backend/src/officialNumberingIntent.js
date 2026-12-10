import fs from 'node:fs/promises'
import path from 'node:path'
import { sha256, stableJson } from './emissionReconciliation.js'

const fail = () => { throw Object.assign(new Error('NUMBERING_RESULT_UNCERTAIN'), { status: 409 }) }

export function createOfficialNumberingIntent(target, leasePath) {
  const directory = leasePath + '.pending-numbering'
  const file = scope => path.join(directory, sha256(stableJson([target, scope.documentType, scope.documentCode, scope.cycle])))
  const fingerprint = (scope, payload, record) => sha256(stableJson([scope.documentType, scope.documentCode, scope.cycle,
    record.number, record.requestKey, payload.context.actorId, payload.context.hash]))
  async function check(scope, payload, record) {
    let expected
    try { expected = await fs.readFile(file(scope), 'utf8') }
    catch (error) {
      if (error.code === 'ENOENT') return false
      fail()
    }
    if (!record || expected !== fingerprint(scope, payload, record)) fail()
    return true
  }
  return {
    check,
    async begin(scope, payload, record) {
      try {
        await fs.mkdir(directory, { recursive: true, mode: 0o700 })
        await fs.writeFile(file(scope), fingerprint(scope, payload, record), { flag: 'wx', mode: 0o600, flush: true })
      } catch { fail() }
    },
    async confirm(scope, payload, record) {
      if (!await check(scope, payload, record)) return
      try { await fs.unlink(file(scope)) } catch { fail() }
    },
  }
}
