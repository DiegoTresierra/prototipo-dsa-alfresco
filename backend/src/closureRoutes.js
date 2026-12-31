import { responseOptions, verifyFinalResponse } from './finalResponse.js'
import { createResponseProposalReader } from './responseProposalReader.js'
import { createClosureAuthority } from './closureAuthority.js'
import { createClosurePreflight } from './closurePreflight.js'
import { createAlfrescoClosureStore, assertClosureWritesEnabled } from './alfrescoClosureStore.js'
import { independentClosureProcess } from './independentClosureEngine.js'
import { createAlfrescoOrdinaryClosureEngine } from './ordinaryClosureEngine.js'
import { closureFolders, createClosurePlacement } from './closurePlacement.js'
import { assertObligationWriteAllowed } from './closedInterventionPolicy.js'
import { independentClosureRepository } from './independentClosureRepository.js'
import { documentTimeline, interventionAssignments, listClosureInbox } from './closureInbox.js'
import { officeKey } from './officeScope.js'
import { evidenceHash } from './closureEvidenceContract.js'
import { continuousEmissionProfile } from './documentWriteAcceptance.js'
export function installClosureRoutes(app, settings, { repository, requireSession, requireCsrf, fetchImpl = (...args) => globalThis.fetch(...args) }) {
  const provider = createClosureAuthority(settings, fetchImpl)
  const preflight = createClosurePreflight(settings, { fetchImpl, institutionalProvider: provider })
  const store = createAlfrescoClosureStore(settings, { withDocument: repository.withDocument, fetchImpl })
  const records = independentClosureRepository(settings, fetchImpl)
  const placement = createClosurePlacement(settings, fetchImpl)
  const reader = createResponseProposalReader(settings, fetchImpl, repository.readInstitutionalReceipt)
  const messageFor = (envelope, id, session) => reader.approvedMessage(envelope.reviewProcesses.find(p => p.id === id), session)
  const engine = createAlfrescoOrdinaryClosureEngine(settings, { store, fetchImpl, institutionalProvider: provider, placement, beforePrepare: async (id, envelope, dependency, session, finalResponse) => {
    await assertObligationWriteAllowed(settings, id, envelope, dependency, fetchImpl)
    await verifyFinalResponse(finalResponse, envelope, dependency, session.alfresco.id, key => messageFor(envelope, key, session))
  } })
  const error = (response, e) => response.status(e.status || 503).json({ error: /^[A-Z_]+$/.test(e.message) ? e.message : 'CLOSURE_UNAVAILABLE', uncertain: e.message === 'CLOSURE_RESULT_UNCERTAIN' })
  async function evaluate(documentId, session, includeTimeline = false) {
      const scope = { type: 'dependency', dependency: String(session.dependency).toLowerCase() }
      const evaluation = await preflight({ documentId, scope }, session)
      const sessionStore = store.forSession(session)
      const read = () => sessionStore.readForReconciliation(evaluation.documentId)
      const current = settings.dispatchPilot?.writeProfile === continuousEmissionProfile
        ? await repository.withDocument(evaluation.documentId, read) : await read()
      if (current.envelope.revision !== evaluation.envelopeRevision) throw Object.assign(new Error('CLOSURE_STALE_EVALUATION'), { status: 409 })
      await provider.authorizeOrdinaryClosure({ documentId: evaluation.documentId, dependency: scope.dependency, actorUserId: session.alfresco.id,
        authorization: session.authorization, action: 'CLOSE_INTERVENTION', envelopeRevision: current.envelope.revision })
      let writeBlockReason = null
      try { assertClosureWritesEnabled(settings); closureFolders(settings, scope.dependency) }
      catch (error) { writeBlockReason = /^CLOSURE_[A-Z_]+$/.test(error.message) ? error.message : 'CLOSURE_WRITE_ENVIRONMENT_UNAVAILABLE' }
      const enabled = writeBlockReason === null
      const independent = await records?.read(evaluation.documentId, scope.dependency)
      const historical = current.envelope.closureProcesses?.find(p => p.schemaVersion === 2 && p.executionMode === 'ALFRESCO' && p.state === 'CERRADA' && p.dependency === scope.dependency)
      const pending = current.envelope.closureOperations?.filter(o => o.phase !== 'COMMITTED') || []
      if (historical && independent?.prepared || pending.length && independent?.prepared) throw Object.assign(new Error('CLOSURE_REGISTER_CONFLICT'), { status: 409 })
      const closed = independent?.state === 'COMMITTED' ? independentClosureProcess(independent) : historical
      const own = pending.find(o => o.placement && o.actorUserId === session.alfresco.id && o.dependency === scope.dependency)
      const closedOperation = current.envelope.closureOperations?.find(o => o.id === closed?.events[0]?.operationId)
      const placementUnverified = closedOperation?.placement && !await placement.verify(documentId, closedOperation.placement, session, {
        verifyBaseline: current.envelope.revision === closedOperation.expectedEnvelopeRevision + 2,
      })
      const uncertain = Boolean(store.hasUncertain(evaluation.documentId) || independent?.state === 'UNCERTAIN' || placementUnverified)
      const verifiedClosure = closed && !uncertain && !pending.some(o => o.dependency === scope.dependency)
      const closureAuditEvents = independent?.prepared ? [
        { id: `${independent.prepared.operationId}:request`, action: 'CLOSURE_REQUESTED', actorUserId: independent.prepared.actorUserId,
          dependency: independent.prepared.dependency, at: independent.prepared.at, observation: independent.prepared.reason },
        ...(independent.outcome ? [{ id: `${independent.prepared.operationId}:result`,
          action: independent.outcome.state === 'COMMITTED' ? 'CLOSURE_APPROVED' : 'CLOSURE_ABORTED', actorUserId: independent.prepared.actorUserId,
          dependency: independent.prepared.dependency, at: independent.outcome.at,
          observation: independent.outcome.state === 'ABORTED' ? independent.outcome.evidence : '' }] : []),
      ] : []
      const closureOperationState = verifiedClosure ? 'COMMITTED' : uncertain ? 'UNCERTAIN' : pending.length ? 'PREPARED' : independent?.state || 'NO_RECORD_OBSERVED'
      const eligible = enabled && closureOperationState === 'NO_RECORD_OBSERVED' && evaluation.preliminaryCompliance === 'MET' && !evaluation.blockingReasons.length && !evaluation.knowledgeSummary.exclusivelyKnowledge
      let placementBlockReason = null
      if (eligible) {
        try { await placement.prepare(documentId, scope.dependency, current.envelope, session) }
        catch (error) { placementBlockReason = /^CLOSURE_[A-Z_]+$/.test(error.message) ? error.message : 'CLOSURE_PLACEMENT_UNAVAILABLE' }
      }
      const result = { evaluation, closureOperationState, placementBlockReason, sourcePropertiesHash: evidenceHash(current.node.properties || {}),
        writesEnabled: enabled, writeBlockReason, uncertain, closed: Boolean(verifiedClosure), closedAt: verifiedClosure ? closed.at : null,
        closedBy: verifiedClosure ? closed.authority.userId : null, closureProcessId: verifiedClosure ? closed.id : null,
        closureReceipt: verifiedClosure ? { schemaVersion: 2, executionMode: 'ALFRESCO', processId: closed.id, documentId: closed.documentId,
          dependency: closed.dependency, actorUserId: closed.authority.userId, at: closed.at, operationId: closed.events[0].operationId } : null,
        canClose: eligible && !placementBlockReason, closureAuditEvents,
        resolutionReason: independent?.state === 'ABORTED' ? independent.outcome.evidence : null,
        pendingOperation: own ? { requestKey: own.requestKey, reason: own.reason, ...(own.finalResponse ? { finalResponse: own.finalResponse } : {}), expectedEnvelopeRevision: own.expectedEnvelopeRevision } : null }
      if (!includeTimeline) return result
      const { envelope } = current
      if (result.canClose) {
        const options = responseOptions(envelope, scope.dependency, session.alfresco.id)
        for (const m of options.messages) m.text ??= await messageFor(envelope, m.id, session)
        result.responseOptions = { ...options, messages: options.messages.filter(m => m.text.trim()) }
      }
      const assignments = envelope.dispatches.flatMap(dispatch => dispatch.recipients)
      const destination = String(current.node.properties?.['gd:dependenciaDestino'] || '').toLowerCase()
      return { ...result, documentTimeline: documentTimeline(envelope, result), assignments: interventionAssignments(envelope, scope.dependency),
        trackingScope: {
          dependencies: [...new Set([
            ...assignments.filter(a => a.status !== 'ANULADO').map(a => a.dependency),
            ...(envelope.closureEvidence?.classifications || []).map(item => item.dependency),
            ...(envelope.reviewProcesses || []).map(item => item.dependency),
            ...(envelope.closureProcesses || []).filter(item => item.executionMode === 'ALFRESCO').map(item => item.dependency),
            ...(officeKey(destination) ? [destination] : []),
            ...(verifiedClosure ? [scope.dependency] : []),
          ])],
          activeDependencies: [...new Set(assignments.filter(a => ['ASIGNADO', 'DESPACHADO'].includes(a.status)).map(a => a.dependency))],
        } }
  }
  app.get('/api/documents/closure', requireSession, async (request, response) => {
    response.set('Cache-Control', 'no-store')
    try {
      if (request.session.functionalRole !== 'direccion' || repository.kind !== 'alfresco') throw Object.assign(new Error('CLOSURE_DIRECTION_REQUIRED'), { status: 403 })
      if (!Object.keys(request.query).length) return response.json(await listClosureInbox(settings, request.session, evaluate, fetchImpl, repository.readInstitutionalReceipt))
      if (Object.keys(request.query).join(',') !== 'documentId') throw Object.assign(new Error('CLOSURE_INVALID_REQUEST'), { status: 400 })
      return response.json(await evaluate(request.query.documentId, request.session, true))
    } catch (e) { return error(response, e) }
  })
  app.post(['/api/documents/closure', '/api/documents/closure/reconcile'], requireSession, requireCsrf, async (request, response) => {
    response.set('Cache-Control', 'no-store')
    try {
      assertClosureWritesEnabled(settings)
      if (repository.kind !== 'alfresco' || request.session.functionalRole !== 'direccion') throw Object.assign(new Error('CLOSURE_DIRECTION_REQUIRED'), { status: 403 })
      const body = request.body
      if (!body || Object.keys(body).sort().join(',') !== (body.finalResponse === undefined ? 'documentId,expectedEnvelopeRevision,reason,requestKey' : 'documentId,expectedEnvelopeRevision,finalResponse,reason,requestKey')) throw Object.assign(new Error('CLOSURE_INVALID_REQUEST'), { status: 400 })
      const input = { ...body, scope: { type: 'dependency', dependency: String(request.session.dependency).toLowerCase() } }
      return response.json(await engine[request.path.endsWith('/reconcile') ? 'reconcile' : 'decide'](input, request.session))
    } catch (e) { return error(response, e) }
  })
}
