import { createAlfrescoProposalAdapter } from './alfrescoProposalAdapter.js'
import { createResponseProposalOperations } from './responseProposalOperations.js'
import { createResponseReviewDecisions } from './responseReviewDecisions.js'
import { canWriteResponseProposals } from './proposalWritePolicy.js'
import { assignmentResponseKeys } from './responseProposalJournal.js'
import { textProposalPdf } from './textProposalPdf.js'
import { randomUUID } from 'node:crypto'
import { resolveProposalFolder } from './proposalFolder.js'

const fail = (message, status = 422) => { throw Object.assign(new Error(message), { status }) }
const validId = value => typeof value === 'string' && /^[A-Za-z0-9-]{1,250}$/.test(value)
const maxUpload = 25 * 1024 * 1024
async function proposalInput(request, requestBody, submit = false) {
  const contentType = request.get('content-type') || ''
  if (!/^multipart\/form-data\s*;/i.test(contentType)) fail('PROPOSAL_INVALID_INPUT', 415)
  const raw = await requestBody(request, maxUpload + 32768)
  let form
  try { form = await new Response(raw, { headers: { 'Content-Type': contentType } }).formData() }
  catch { fail('PROPOSAL_INVALID_INPUT') }
  const keys = ['action', 'documentId', 'processId', 'assignmentId', 'requestKey', 'expectedRevision', 'title', 'description', 'file']
  const found = [...form.keys()]
  if (new Set(found).size !== found.length || found.some(key => !keys.includes(key))) fail('PROPOSAL_INVALID_INPUT')
  const input = Object.fromEntries(form)
  if (submit) {
    if (found.some(key => !['documentId', 'assignmentId', 'description', 'file'].includes(key)) ||
        !validId(input.documentId) || !validId(input.assignmentId) || typeof input.description !== 'string' ||
        (!input.description.trim() && !input.file) || input.description.length > 4000 ||
        (input.file !== undefined && (!(input.file instanceof Blob) || input.file.type !== 'application/pdf' || !input.file.size || input.file.size > maxUpload))) fail('PROPOSAL_INVALID_INPUT')
    const description = input.description.trim()
    return { documentId: input.documentId, assignmentId: input.assignmentId, description, title: 'Respuesta del encargo',
      expectedRevision: 0, file: input.file ? Buffer.from(await input.file.arrayBuffer()) : textProposalPdf(description) }
  }
  if (input.action === 'REVISE' && !input.file && typeof input.description === 'string' && input.description.trim() && input.description.length <= 4000) {
    input.file = new Blob([textProposalPdf(input.description.trim())], { type: 'application/pdf' })
  }
  if (typeof input.expectedRevision !== 'string' || !/^\d{1,10}$/.test(input.expectedRevision) ||
      !(input.file instanceof Blob) || input.file.type !== 'application/pdf' || input.file.size > maxUpload ||
      found.some(key => key !== 'file' && typeof input[key] !== 'string')) fail('PROPOSAL_INVALID_INPUT')
  return { ...input, expectedRevision: Number(input.expectedRevision), file: Buffer.from(await input.file.arrayBuffer()) }
}

async function submitAssignmentResponse(operations, input, session, setPhase, resumeOnly = false) {
  // One submission from this form per institutional author and assignment.
  // A correction or a new version uses the existing proposal workflow.
  const keys = assignmentResponseKeys(input.documentId, input.assignmentId)
  const draft = { ...input, requestKey: keys.draft }
  setPhase('draft')
  let process
  try { process = await operations.reconcile({ ...draft, action: 'CREATE' }, session, { resumeNamedCreate: !resumeOnly }) }
  catch (error) {
    if (resumeOnly || error.message !== 'PROPOSAL_OPERATION_NOT_FOUND') throw error
    process = await operations.create(draft, session)
  }
  const creation = process.events.find(event => event.action === 'CREATE' && event.requestKey === draft.requestKey)
  if (!creation?.snapshot) fail('PROPOSAL_RESULT_UNCERTAIN', 502)
  setPhase('review')
  const decision = { documentId: input.documentId, processId: process.id, action: 'SUBMIT', requestKey: keys.submit,
    expectedRevision: creation.expectedRevision + 1, expectedVersionId: creation.snapshot.versionId, reason: '' }
  let result
  try { result = await operations.reconcileDecision(decision, session) }
  catch (error) {
    if (error.message !== 'REVIEW_OPERATION_NOT_FOUND') throw error
    result = await operations.decide(decision, session)
  }
  const receipt = result.process.events.find(event => event.action === 'SUBMIT' && event.requestKey === decision.requestKey)
  if (!receipt?.review?.recipient) fail('REVIEW_RESULT_UNCERTAIN', 502)
  return { process: result.process, recipient: receipt.review.recipient }
}

function publicSubmission({ process, recipient }) {
  return { process: { processId: process.id, state: process.state, revision: process.revision, versionId: process.snapshot?.versionId },
    ...(recipient ? { recipient } : {}), persistence: 'alfresco' }
}

function assignmentRequest(input) {
  if (!input || Object.keys(input).length !== 2 || !validId(input.documentId) || !validId(input.assignmentId)) fail('PROPOSAL_INVALID_INPUT')
  return { documentId: input.documentId, assignmentId: input.assignmentId }
}

const errorCode = error => /^[A-Z][A-Z0-9_]+$/.test(error.message || '') ? error.message : 'PROPOSAL_WRITE_FAILED'

export function installResponseProposalWrites(app, settings, {
  repository, requireSession, requireCsrf, requireInstitutionalIdentity, requestBody, authorizeDocument, institutionalWriteTurn,
  operations, enabled = canWriteResponseProposals,
}) {
  if (!operations) {
    const adapter = createAlfrescoProposalAdapter(settings, { withDocument: repository.withDocument, readInstitutionalReceipt: repository.readInstitutionalReceipt })
    const decisionService = createResponseReviewDecisions({ alfrescoAdapter: adapter, institutionalProvider: settings.organizationalHierarchyProvider })
    operations = createResponseProposalOperations({ alfrescoAdapter: adapter, decisionService })
  }
  const prefix = '/api/documents/response-proposals'
  app.get(prefix + '/submission-status', requireSession, requireInstitutionalIdentity, async (request, response) => {
    response.set('Cache-Control', 'no-store')
    try {
      if (repository.kind !== 'alfresco') fail('PROPOSAL_WRITES_DISABLED', 503)
      const input = assignmentRequest(request.query)
      if (!await authorizeDocument(request, input.documentId, input, false)) fail('DOCUMENT_READ_NOT_ALLOWED', 403)
      const result = await operations.assignmentSubmission(input, request.session)
      const writesEnabled = !result.blockReason && await enabled(settings, request.session)
      return response.json({ outcome: result.outcome, writesEnabled, persistence: 'alfresco',
        ...(result.blockReason ? { blockReason: result.blockReason } : {}),
        ...(result.outcome === 'SUBMITTED' ? publicSubmission(result) : {}) })
    } catch (error) {
      return response.status(error.status || 502).json({ error: errorCode(error) })
    }
  })
  for (const { suffix, decide, reconcile, submit, resume } of [
    { suffix: '' }, { suffix: '/reconcile', reconcile: true },
    { suffix: '/decisions', decide: true }, { suffix: '/decisions/reconcile', decide: true, reconcile: true },
    { suffix: '/submit', submit: true }, { suffix: '/resume-submission', submit: true, resume: true },
  ]) {
    app.post(prefix + suffix, requireSession, requireCsrf, requireInstitutionalIdentity, async (request, response) => {
      response.set('Cache-Control', 'no-store')
      let release, phase = 'validation', input
      try {
        if (repository.kind !== 'alfresco' || !await enabled(settings, request.session)) fail('PROPOSAL_WRITES_DISABLED', 503)
        if (submit && !['jefe-unidad', 'especialista'].includes(request.session.functionalRole)) fail('PROPOSAL_AUTHOR_FORBIDDEN', 403)
        input = resume ? assignmentRequest(request.body) : decide ? request.body : await proposalInput(request, requestBody, submit)
        if (!validId(input?.documentId)) fail('PROPOSAL_INVALID_INPUT')
        if (!await authorizeDocument(request, input.documentId, input, decide)) fail('DOCUMENT_READ_NOT_ALLOWED', 403)
        release = await institutionalWriteTurn()
        let result
        if (submit) {
          if (resume) {
            phase = 'verification'
            const existing = await operations.assignmentSubmission(input, request.session)
            if (existing.outcome === 'SUBMITTED') return response.json(publicSubmission(existing))
            if (existing.outcome !== 'RECOVERABLE') fail('PROPOSAL_RECOVERY_NOT_AVAILABLE', 409)
            input = existing.input
          }
          result = await submitAssignmentResponse(operations, input, request.session, value => { phase = value }, resume)
        }
        else if (decide) result = await operations[reconcile ? 'reconcileDecision' : 'decide'](input, request.session)
        else {
          const { action, ...draft } = input
          if (!['CREATE', 'REVISE'].includes(action)) fail('PROPOSAL_INVALID_INPUT')
          const namedOperation = action === 'CREATE' ? 'create' : 'revise'
          result = reconcile ? await operations.reconcile(input, request.session) : await operations[namedOperation](draft, request.session)
        }
        return response.json(publicSubmission(decide || submit ? result : { process: result }))
      } catch (error) {
        const code = errorCode(error)
        const status = error.status || 502
        if (!submit) return response.status(status).json({ error: code })
        const reference = randomUUID()
        const cause = [error.cause?.code, error.cause?.message, error.cause?.cause?.code].find(value => /^[A-Z][A-Z0-9_]+$/.test(value || ''))
        const upstream = error.upstream || error.cause?.upstream || error.cause?.cause?.upstream
        const dependency = request.session.dependency
        console.warn('[response-submission]', { reference, phase, status, code, dependency,
          folder: resolveProposalFolder(settings, dependency), documentId: input?.documentId, assignmentId: input?.assignmentId,
          ...(cause ? { cause } : {}), ...(upstream ? { upstream } : {}), ...error.draftDiagnostic })
        return response.status(status).json({ error: code, phase, reference })
      } finally {
        release?.()
      }
    })
  }
}
