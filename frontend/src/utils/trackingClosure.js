export function trackingClosure(document, assignments, evaluation) {
  const normalize = value => String(value || '').trim().toLowerCase()
  const records = new Map()
  for (const record of document?.closedInterventions || []) {
    if (record.dependency && Number.isFinite(Date.parse(record.at))) records.set(normalize(record.dependency), record)
  }
  const receipt = evaluation?.closureReceipt
  if (evaluation?.closed === true && !evaluation.uncertain && receipt?.schemaVersion === 2 &&
      receipt.executionMode === 'ALFRESCO' && receipt.documentId === document?.id &&
      receipt.dependency === evaluation.evaluation?.scope?.dependency && receipt.at === evaluation.closedAt &&
      receipt.actorUserId === evaluation.closedBy && receipt.processId === evaluation.closureProcessId &&
      receipt.operationId && Number.isFinite(Date.parse(receipt.at))) {
    records.set(normalize(receipt.dependency), receipt)
  }
  const scope = evaluation?.trackingScope
  const dependencies = scope?.dependencies ?? [
    ...assignments.filter(item => item.status !== 'ANULADO').map(item => item.dependency),
    ...(document?.recipientDependencyId ? [document.recipientDependencyId] : []),
  ]
  const active = scope?.activeDependencies
    ? scope.activeDependencies.length > 0
    : assignments.some(item => ['ASIGNADO', 'DESPACHADO'].includes(item.status))
  const allClosed = dependencies.length > 0 && dependencies.every(dependency => records.has(normalize(dependency)))
  const storedClosed = normalize(document?.status) === 'cerrado'
  const closed = !evaluation?.uncertain && !active && (storedClosed || allClosed)
  const closures = [...records.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  return { closed, inProcess: active && !storedClosed && !allClosed, closures, finalClosure: closed ? closures.at(-1) : null }
}
