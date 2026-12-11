import fs from 'node:fs/promises'
import path from 'node:path'
import { evidenceHash } from './closureEvidenceContract.js'
import { pilotLeaseIsHeld } from './dispatchPilot.js'
import { continuousEmissionProfile, isBoundedWriteProfile } from './documentWriteAcceptance.js'

const fail = (message, status = 503) => { throw Object.assign(new Error(message), { status }) }

function marker(settings, documentId, readOnly = false) {
  const pilot = settings.dispatchPilot
  if (!isBoundedWriteProfile(pilot?.writeProfile)) return null
  if (!pilotLeaseIsHeld(settings) && !(readOnly && pilot.writeProfile === continuousEmissionProfile)) {
    fail('DOCUMENT_INSTITUTIONAL_WRITER_NOT_READY')
  }
  return path.join(pilot.leasePath + '.pending-documents', evidenceHash([settings.alfrescoTarget, documentId]))
}

export async function verifyInstitutionalWriteIntent(settings, documentId, observed, documentaryState,
  { allowBefore = false, documentSnapshot, legacyObserved } = {}) {
  const file = marker(settings, documentId, true)
  if (!file) return
  let expected
  try { expected = await fs.readFile(file, 'utf8') }
  catch (error) {
    if (error.code === 'ENOENT') return
    fail('DOCUMENT_WRITE_RECONCILIATION_REQUIRED', 409)
  }
  if (settings.dispatchPilot.writeProfile === continuousEmissionProfile && !pilotLeaseIsHeld(settings)) {
    fail('DOCUMENT_WRITE_RECONCILIATION_REQUIRED', 409)
  }
  try {
    const intent = JSON.parse(expected)
    if (intent?.version === 1 && intent.kind === 'closure' &&
        /^[a-f0-9]{64}$/.test(intent.expectedHash || '') && /^[a-f0-9]{64}$/.test(intent.baselineHash || '')) {
      if (documentSnapshot === undefined) fail('DOCUMENT_WRITE_RECONCILIATION_REQUIRED', 409)
      const observedHash = evidenceHash({ envelope: observed, documentaryState: documentaryState ?? null, documentSnapshot })
      if (intent.expectedHash === observedHash) {
        await fs.unlink(file)
        return 'APPLIED'
      }
      if (allowBefore && intent.baselineHash === observedHash) return 'NOT_APPLIED'
      fail('DOCUMENT_WRITE_RECONCILIATION_REQUIRED', 409)
    }
  } catch (error) {
    if (error.message === 'DOCUMENT_WRITE_RECONCILIATION_REQUIRED') throw error
  }
  const attested = expected.startsWith('closure:') && (typeof documentaryState === 'string' || documentaryState === null)
    ? `closure:${evidenceHash([observed, documentaryState])}` : evidenceHash(observed)
  if (expected !== attested && (typeof legacyObserved !== 'string' || expected !== evidenceHash(legacyObserved))) {
    fail('DOCUMENT_WRITE_RECONCILIATION_REQUIRED', 409)
  }
  try { await fs.unlink(file) }
  catch { fail('DOCUMENT_WRITE_RECONCILIATION_REQUIRED', 409) }
  return 'APPLIED'
}

export async function beginInstitutionalWriteIntent(settings, documentId, next, documentaryState, baseline) {
  if (['dev-acceptance', continuousEmissionProfile].includes(settings.dispatchPilot?.writeProfile) &&
      settings.documentWriteAcceptance?.readOnlyDocumentIds.has(documentId)) {
    fail('DOCUMENT_DEV_ACCEPTANCE_LEGACY_READ_ONLY', 403)
  }
  const file = marker(settings, documentId)
  if (!file) return
  try {
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
    const expected = baseline
      ? JSON.stringify({
          version: 1,
          kind: 'closure',
          expectedHash: evidenceHash({ envelope: next, documentaryState: documentaryState ?? null, documentSnapshot: baseline.documentSnapshot }),
          baselineHash: evidenceHash({
            envelope: baseline.envelope,
            documentaryState: baseline.documentaryState ?? null,
            documentSnapshot: baseline.documentSnapshot,
          }),
        })
      : documentaryState === undefined ? evidenceHash(next) : `closure:${evidenceHash([next, documentaryState])}`
    try {
      await fs.writeFile(file, expected, { flag: 'wx', flush: true, mode: 0o600 })
    } catch (error) {
      if (error.code !== 'EEXIST' || !baseline) throw error
      const existing = await fs.readFile(file, 'utf8')
      if (existing !== expected) throw error
    }
  } catch { fail('DOCUMENT_WRITE_RECONCILIATION_REQUIRED', 409) }
}
