const outcomes = new Set(['AVAILABLE', 'PENDING', 'RECOVERABLE', 'SUBMITTED', 'INACTIVE', 'IN_PROPOSALS'])
const submittedStates = new Set(['EN_REVISION_JEFATURA', 'EN_REVISION_DIRECCION', 'OBSERVADA', 'APROBADA', 'EMITIDA'])

export function responseReceipt(body, reviewerRole) {
  return body?.persistence === 'alfresco' && Boolean(body.process?.processId && body.recipient?.userId) &&
    submittedStates.has(body.process.state) && body.recipient.functionalRole === reviewerRole
}

export function responseStatus(body, reviewerRole) {
  if (body?.persistence !== 'alfresco' || typeof body.writesEnabled !== 'boolean' || !outcomes.has(body.outcome) ||
      (body.outcome === 'SUBMITTED' && !responseReceipt(body, reviewerRole))) throw new Error('INVALID_SUBMISSION_STATUS')
  return { outcome: body.outcome, writesEnabled: body.writesEnabled, blockReason: body.blockReason,
    receipt: body.outcome === 'SUBMITTED' ? body : null }
}

export function responseControls({ status, busy, validating, receipt, attempt, csrfToken, text, file }) {
  const editable = !busy && !receipt && !['INACTIVE', 'IN_PROPOSALS'].includes(status.outcome)
  const writable = !busy && !validating && !receipt && status.writesEnabled && Boolean(csrfToken)
  return {
    editable,
    canSend: writable && editable && status.outcome === 'AVAILABLE' && !attempt && Boolean(text.trim() || file),
    canResume: writable && (status.outcome === 'RECOVERABLE' || status.outcome === 'PENDING' && Boolean(attempt)),
  }
}
