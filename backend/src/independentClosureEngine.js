import { officeKey } from './officeScope.js'
import { evidenceHash } from './closureEvidenceContract.js'
import { closureIntentHash, closureOperationId, closureProcessId, closureSourceHash } from './ordinaryClosureContract.js'
import { assertClosureWritesEnabled } from './alfrescoClosureStore.js'

const fail = (message, status = 409) => { throw Object.assign(new Error(message), { status }) }
const digestEvaluation = ({ evaluatedAt, ...evaluation }) => evidenceHash(evaluation)
export const closureRequirementsMet = evaluation => evaluation.preliminaryCompliance === 'MET' &&
  evaluation.blockingReasons.length === 0 && evaluation.knowledgeSummary.exclusivelyKnowledge === false

export function independentClosureProcess({ prepared, outcome }) {
  return {
    schemaVersion: 2, executionMode: 'ALFRESCO', state: 'CERRADA',
    id: closureProcessId(prepared.documentId, prepared.dependency),
    documentId: prepared.documentId, dependency: prepared.dependency,
    at: outcome.at, authority: { userId: prepared.actorUserId },
    events: [{ operationId: prepared.operationId }],
  }
}

export function createIndependentClosureEngine(settings, { records, store, preflight, provider, clock = () => new Date() }) {
  async function execute(input, session, reconcile) {
    assertClosureWritesEnabled(settings)
    if (!records) fail('CLOSURE_REGISTER_CONFIGURATION_REQUIRED', 503)
    const { documentId, expectedEnvelopeRevision, requestKey, reason, scope } = input
    const dependency = scope?.dependency
    const actorUserId = session.alfresco?.id
    if (session.functionalRole !== 'direccion' || session.authorizationStatus !== 'active' || !actorUserId || !session.capabilities?.includes('documents:read') ||
        scope?.type !== 'dependency' || !officeKey(dependency) || session.dependency?.toLowerCase() !== dependency) {
      fail('CLOSURE_DIRECTION_REQUIRED', 403)
    }
    if (typeof documentId !== 'string' || !/^[a-zA-Z0-9-]{1,250}$/.test(documentId) ||
        !Number.isSafeInteger(expectedEnvelopeRevision) || expectedEnvelopeRevision < 0 ||
        typeof requestKey !== 'string' || !requestKey.trim() || requestKey.length > 250 ||
        typeof reason !== 'string' || !reason.trim() || reason.length > 2000) fail('CLOSURE_INVALID_DECISION', 400)

    const intent = { documentId, dependency, actorUserId, requestKey, reason, expectedEnvelopeRevision }
    const payloadHash = closureIntentHash(intent)
    const operationId = closureOperationId(documentId, actorUserId, requestKey)
    const reader = store.forSession(session)
    const at = () => clock().toISOString()
    const matches = prepared => prepared?.operationId === operationId && prepared.payloadHash === payloadHash
    return reader.withDocument(documentId, async () => {
      async function current() {
        const snapshot = await reader.read(documentId)
        const authority = await provider.authorizeOrdinaryClosure({ documentId, dependency, actorUserId, authorization: session.authorization,
          action: 'CLOSE_INTERVENTION', envelopeRevision: snapshot.envelope.revision })
        if (authority?.verified !== true || authority.source !== 'alfresco' || authority.documentId !== documentId ||
            authority.dependency !== dependency || authority.actorUserId !== actorUserId || authority.action !== 'CLOSE_INTERVENTION' ||
            authority.envelopeRevision !== snapshot.envelope.revision) fail('CLOSURE_AUTHORITY_NOT_VERIFIED', 403)
        return snapshot
      }
      async function evaluate(snapshot) {
        const evaluated = await preflight({ documentId, scope }, session)
        if (evaluated.envelopeRevision !== snapshot.envelope.revision ||
            (await reader.read(documentId)).raw !== snapshot.raw) fail('CLOSURE_STALE_EVALUATION')
        return evaluated
      }
      const initial = await current()
      const legacy = initial.envelope
      if (legacy.closureProcesses?.some(p => p.executionMode === 'ALFRESCO' && p.dependency === dependency)) fail('CLOSURE_ALREADY_CLOSED')
      if (legacy.closureOperations?.some(o => o.phase !== 'COMMITTED')) fail('CLOSURE_RECONCILIATION_REQUIRED')

      let record = await records.read(documentId, dependency)
      if (record.prepared && !matches(record.prepared)) fail('CLOSURE_IDEMPOTENCY_CONFLICT')
      if (record.state === 'COMMITTED') return { process: independentClosureProcess(record), repeated: true }
      if (record.state === 'ABORTED') return { aborted: true, reason: record.outcome.evidence }
      if (record.state === 'UNCERTAIN' || (reconcile && !record.prepared)) fail('CLOSURE_RESULT_UNCERTAIN', 502)
      if (record.prepared && !reconcile) fail('CLOSURE_RECONCILIATION_REQUIRED')

      if (!record.prepared) {
        if (initial.envelope.revision !== expectedEnvelopeRevision) fail('CLOSURE_STALE_REVISION')
        const evaluated = await evaluate(initial)
        if (!closureRequirementsMet(evaluated)) fail('CLOSURE_REQUIREMENTS_NOT_MET')
        record = await records.prepare({ schemaVersion: 1, state: 'PREPARED', ...intent, operationId, payloadHash,
          at: at(), sourceHash: closureSourceHash(initial.envelope), evaluationHash: digestEvaluation(evaluated) }, assertClosureWritesEnabled)
        if (!matches(record.prepared)) fail('CLOSURE_IDEMPOTENCY_CONFLICT')
        if (record.state === 'COMMITTED') return { process: independentClosureProcess(record), repeated: true }
        if (record.state === 'ABORTED') return { aborted: true, reason: record.outcome.evidence }
      }

      // Revaluate under the same document queue as ordinary obligation writers.
      const prepared = record.prepared
      const snapshot = await current()
      const evaluated = await evaluate(snapshot)
      const changed = snapshot.envelope.revision !== prepared.expectedEnvelopeRevision ||
        closureSourceHash(snapshot.envelope) !== prepared.sourceHash || digestEvaluation(evaluated) !== prepared.evaluationHash
      const abortReason = changed ? 'CLOSURE_STALE_EVALUATION' : !closureRequirementsMet(evaluated) ? 'CLOSURE_REQUIREMENTS_NOT_MET' : null
      const result = await records.finish(prepared, { schemaVersion: 1, state: abortReason ? 'ABORTED' : 'COMMITTED', at: at(),
        preparationHash: evidenceHash(prepared), evidence: abortReason || prepared.evaluationHash }, assertClosureWritesEnabled)
      if (!matches(result.prepared)) fail('CLOSURE_IDEMPOTENCY_CONFLICT')
      if (result.state === 'COMMITTED') return { process: independentClosureProcess(result), repeated: false }
      if (result.state === 'ABORTED') return { aborted: true, reason: result.outcome.evidence }
      fail('CLOSURE_RESULT_UNCERTAIN', 502)
    })
  }
  return { decide: (input, session) => execute(input, session, false), reconcile: (input, session) => execute(input, session, true) }
}
