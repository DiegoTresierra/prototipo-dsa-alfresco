import { officeCode } from './officeScope.js'
const fail = (code, status = 422) => { throw Object.assign(new Error(code), { status }) }
const inputKeys = ['documentId', 'processId', 'requestKey', 'expectedRevision', 'expectedVersionId',
  'documentPeriod', 'priority', 'recipientDependency', 'receiptCategory']
const validId = value => typeof value === 'string' && /^[A-Za-z0-9-]{1,250}$/.test(value)

function parseInput(body) {
  if (!body || Object.keys(body).length !== inputKeys.length || Object.keys(body).some(key => !inputKeys.includes(key)) ||
      !validId(body.documentId) || !validId(body.processId) || !validId(body.requestKey) ||
      !Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 1 ||
      typeof body.expectedVersionId !== 'string' || !/^[0-9]+\.[0-9]+$/.test(body.expectedVersionId) ||
      typeof body.documentPeriod !== 'string' || !body.documentPeriod.trim() || body.documentPeriod.length > 40 ||
      !['Normal', 'Alta', 'Urgente'].includes(body.priority) ||
      !officeCode(body.recipientDependency) ||
      !['por-atender', 'por-conocimiento'].includes(body.receiptCategory)) fail('REVIEW_EMISSION_INVALID_INPUT')
  return {
    input: Object.fromEntries(['documentId', 'processId', 'requestKey', 'expectedRevision', 'expectedVersionId']
      .map(key => [key, body[key]])),
    emissionOptions: Object.fromEntries(['documentPeriod', 'priority', 'recipientDependency', 'receiptCategory']
      .map(key => [key, body[key]])),
  }
}

export function installApprovedResponseEmissionRoutes(app, {
  repository, requireSession, requireCsrf, requireInstitutionalIdentity, institutionalWriteTurn,
  authorizeDocument, enabled, createOperations,
}) {
  for (const { suffix, reconcile } of [{ suffix: '' }, { suffix: '/reconcile', reconcile: true }]) {
    app.post(`/api/documents/response-proposals/emission${suffix}`, requireSession, requireCsrf,
      requireInstitutionalIdentity, async (request, response) => {
        response.set('Cache-Control', 'no-store')
        let release
        try {
          if (repository.kind !== 'alfresco' || !await enabled(request.session)) fail('OFFICIAL_EMISSION_WRITES_DISABLED', 503)
          if (request.session.authorizationStatus !== 'active' || request.session.functionalRole !== 'direccion' ||
              !request.session.capabilities?.includes('documents:write')) fail('OFFICIAL_DIRECTION_REQUIRED', 403)
          const { input, emissionOptions } = parseInput(request.body)
          if (!await authorizeDocument(request, input.documentId)) fail('DOCUMENT_READ_NOT_ALLOWED', 403)
          release = await institutionalWriteTurn()
          const operations = createOperations(emissionOptions)
          const result = await operations[reconcile ? 'reconcile' : 'emit'](input, request.session)
          return response.json({ process: { processId: result.process.id, state: result.process.state,
            revision: result.process.revision, versionId: result.process.snapshot?.versionId },
          emission: result.emission, repeated: result.repeated, persistence: 'alfresco' })
        } catch (error) {
          const code = typeof error.message === 'string' && /^[A-Z_]+$/.test(error.message)
            ? error.message : 'REVIEW_EMISSION_FAILED'
          return response.status(error.status || 502).json({ error: code, uncertain: Boolean(error.uncertain || error.status === 502) })
        } finally {
          release?.()
        }
      })
  }
}
