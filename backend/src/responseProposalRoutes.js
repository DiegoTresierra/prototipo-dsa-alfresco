import { createAlfrescoProposalAdapter } from './alfrescoProposalAdapter.js'
import { createResponseProposalOperations } from './responseProposalOperations.js'
import { createResponseReviewDecisions } from './responseReviewDecisions.js'
import { canWriteResponseProposals } from './proposalWritePolicy.js'

const fail = (message, status = 422) => { throw Object.assign(new Error(message), { status }) }
const validId = value => typeof value === 'string' && /^[A-Za-z0-9-]{1,250}$/.test(value)
const maxUpload = 25 * 1024 * 1024
async function proposalInput(request, requestBody) {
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
  if (typeof input.expectedRevision !== 'string' || !/^\d{1,10}$/.test(input.expectedRevision) ||
      !(input.file instanceof Blob) || input.file.type !== 'application/pdf' || input.file.size > maxUpload ||
      found.some(key => key !== 'file' && typeof input[key] !== 'string')) fail('PROPOSAL_INVALID_INPUT')
  return { ...input, expectedRevision: Number(input.expectedRevision), file: Buffer.from(await input.file.arrayBuffer()) }
}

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
  for (const { suffix, decide, reconcile } of [
    { suffix: '' }, { suffix: '/reconcile', reconcile: true },
    { suffix: '/decisions', decide: true }, { suffix: '/decisions/reconcile', decide: true, reconcile: true },
  ]) {
    app.post(prefix + suffix, requireSession, requireCsrf, requireInstitutionalIdentity, async (request, response) => {
      response.set('Cache-Control', 'no-store')
      let release
      try {
        if (repository.kind !== 'alfresco' || !enabled(settings, request.session)) fail('PROPOSAL_WRITES_DISABLED', 503)
        const input = decide ? request.body : await proposalInput(request, requestBody)
        if (!validId(input?.documentId)) fail('PROPOSAL_INVALID_INPUT')
        if (!await authorizeDocument(request, input.documentId, input, decide)) fail('DOCUMENT_READ_NOT_ALLOWED', 403)
        release = await institutionalWriteTurn()
        let result
        if (decide) result = await operations[reconcile ? 'reconcileDecision' : 'decide'](input, request.session)
        else {
          const { action, ...draft } = input
          if (!['CREATE', 'REVISE'].includes(action)) fail('PROPOSAL_INVALID_INPUT')
          const namedOperation = action === 'CREATE' ? 'create' : 'revise'
          result = reconcile ? await operations.reconcile(input, request.session) : await operations[namedOperation](draft, request.session)
        }
        const process = decide ? result.process : result
        return response.json({ process: { processId: process.id, state: process.state, revision: process.revision,
          versionId: process.snapshot?.versionId }, persistence: 'alfresco' })
      } catch (error) {
        const code = typeof error.message === 'string' && /^[A-Z_]+$/.test(error.message) ? error.message : 'PROPOSAL_WRITE_FAILED'
        return response.status(error.status || 502).json({ error: code })
      } finally {
        release?.()
      }
    })
  }
}
