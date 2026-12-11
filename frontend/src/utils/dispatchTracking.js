const activeStatuses = new Set(['ASIGNADO', 'DESPACHADO'])
const labels = { ASIGNADO: 'Asignado', DESPACHADO: 'Despachado', ATENDIDO: 'Atendido', ANULADO: 'Anulado' }

export function dispatchUnitLabel(assignment) {
  return assignment.unitId && assignment.unit?.id === assignment.unitId && assignment.unit.name
    ? assignment.unit.name
    : 'Unidad no registrada'
}

export function dispatchTrackingRows(records, documents = []) {
  const documentById = new Map(documents.map((document) => [document.id, document]))
  return records.filter((record) => record.persistence === 'alfresco').flatMap((record) => record.recipients.map((assignment) => ({
    id: assignment.id,
    assignment,
    documentId: record.documentId,
    documentName: documentById.get(record.documentId)?.subject || documentById.get(record.documentId)?.attachmentName || 'Documento ' + record.documentId,
    receivedAt: documentById.get(record.documentId)?.receivedAt || null,
    unitId: assignment.unitId || '',
    unitName: dispatchUnitLabel(assignment),
    responsible: assignment.displayName || assignment.userId,
    status: labels[assignment.status] || assignment.status,
    active: activeStatuses.has(assignment.status),
    date: record.createdAt || assignment.assignedAt,
    assignedAt: assignment.assignedAt || assignment.createdAt,
    priority: record.priority,
  }))).sort((left, right) => Date.parse(right.date) - Date.parse(left.date))
}
