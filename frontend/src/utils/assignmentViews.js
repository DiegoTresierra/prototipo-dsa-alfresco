const assignmentOrder = { ASIGNADO: 0, DESPACHADO: 0, ATENDIDO: 1 }

export function assignmentRows(records, userId, mode = 'received') {
  return records.flatMap((dispatch) => (dispatch.recipients || [])
    .filter((assignment) => mode === 'sent' ? dispatch.senderUserId === userId :
      assignment.userId === userId && ['ASIGNADO', 'DESPACHADO', 'ATENDIDO'].includes(assignment.status))
    .map((assignment) => ({ dispatch, assignment })))
    .sort((left, right) => (assignmentOrder[left.assignment.status] ?? 2) - (assignmentOrder[right.assignment.status] ?? 2))
}

export function canDeriveAssignment(sessionRoles, assignment, userId) {
  return Boolean(sessionRoles?.includes('especialista') && assignment?.userId === userId &&
    assignment.functionalRole === 'jefe-unidad' && ['ASIGNADO', 'DESPACHADO'].includes(assignment.status))
}
