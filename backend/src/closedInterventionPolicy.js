import { officeCodes } from './officeScope.js'
import { verifyInstitutionalWriteIntent } from './institutionalDocumentWrite.js'
import { validateOrdinaryClosures } from './ordinaryClosureContract.js'
import { independentClosureRepository } from './independentClosureRepository.js'
export function assertInterventionMutable(envelope, dependency, { sharedDocument = false } = {}) {
  validateOrdinaryClosures(envelope)
  if ((envelope.closureOperations || []).some(o => o.executionMode === 'ALFRESCO' && o.phase !== 'COMMITTED' && (sharedDocument || o.dependency === dependency))) {
    throw Object.assign(new Error('DOCUMENT_INTERVENTION_CLOSURE_PENDING'), { status: 409 })
  }
  if ((envelope.closureProcesses || []).some(p => p.executionMode === 'ALFRESCO' && p.state === 'CERRADA' && (sharedDocument || p.dependency === dependency))) {
    throw Object.assign(new Error('DOCUMENT_INTERVENTION_CLOSED'), { status: 409 })
  }
}

export async function readIndependentClosureState(settings, documentId, dependency, fetchImpl) {
  return (await independentClosureRepository(settings, fetchImpl)?.read(documentId, dependency))?.state
}

export async function assertObligationWriteAllowed(settings, documentId, envelope, dependency, fetchImpl, legacyObserved) {
  assertInterventionMutable(envelope, dependency)
  await verifyInstitutionalWriteIntent(settings, documentId, envelope, undefined, { legacyObserved })
  if (!settings.documentClosure?.independentFolderId) return
  if (envelope.closureOperations?.some(o => o.executionMode === 'ALFRESCO' && o.phase !== 'COMMITTED')) {
    throw Object.assign(new Error('DOCUMENT_INTERVENTION_CLOSURE_PENDING'), { status: 409 })
  }
  const others = officeCodes().map(code => code.toLowerCase()).filter(key => key !== dependency)
  const states = await Promise.all([dependency, ...others].map(key =>
    readIndependentClosureState(settings, documentId, key, fetchImpl)))
  if (states.includes('PREPARED') || states.includes('UNCERTAIN')) {
    throw Object.assign(new Error('DOCUMENT_INTERVENTION_CLOSURE_PENDING'), { status: 409 })
  }
  if (states[0] === 'COMMITTED') throw Object.assign(new Error('DOCUMENT_INTERVENTION_CLOSED'), { status: 409 })
}
