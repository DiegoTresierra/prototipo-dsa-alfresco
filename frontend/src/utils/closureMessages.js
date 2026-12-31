export function closureReasonMessage(code) {
  const messages = {
    RESPONSE_APPROVAL_PENDING: 'Falta aprobar una respuesta de un encargo.',
    CLOSURE_REGISTER_CONFIGURATION_REQUIRED: 'Falta configurar el registro de cierre independiente.',
    CLOSURE_FOLDERS_NOT_CONFIGURED: 'Falta acreditar las carpetas de recepción y Cerrados de esta dependencia.',
    CLOSURE_SECONDARY_RECEIPT_REQUIRED: 'La recepción debe estar acreditada como asociación secundaria.',
    CLOSURE_WRITES_DISABLED: 'La escritura de cierre está desactivada en este entorno.',
    CLOSURE_DOCUMENT_TRIAL_RESTRICTED: 'El perfil de ensayo solo admite despacho y atención individual.',
    CLOSURE_REAL_READINESS_BLOCKED: 'El registro de cierre independiente no está habilitado para Alfresco real.',
    CLOSURE_EXCLUSIVE_WRITER_NOT_CONFIRMED: 'La instancia no tiene adquirido el lease local de escritura.',
    CLOSURE_WRITE_ENVIRONMENT_UNAVAILABLE: 'La configuración de escritura de cierre no está acreditada.',
    OBLIGATIONS_PENDING: 'Hay obligaciones pendientes de atención.', CANCELLATION_EVIDENCE_MISSING: 'Falta acreditar la autorización de una anulación.',
    NO_CLASSIFIED_OBLIGATIONS: 'No hay obligaciones ni clasificación suficiente para decidir el cierre.', RECONCILIATION_REQUIRED: 'Existe una operación pendiente de conciliación.',
    KNOWLEDGE_CLASSIFICATION_UNVERIFIED: 'Falta verificar la clasificación de conocimiento.', PROPOSAL_EVIDENCE_INCOMPLETE: 'No se pudo verificar una propuesta relacionada.',
    PROJECTION_MISMATCH: 'Las responsabilidades registradas presentan una inconsistencia.', KNOWLEDGE_CONFIRMATIONS_PENDING: 'Faltan confirmaciones de conocimiento.',
    DOCUMENT_WRITE_RECONCILIATION_REQUIRED: 'El documento tiene una escritura pendiente de conciliación. Verifica el registro institucional antes de continuar.',
    CLOSURE_RESULT_UNCERTAIN: 'El resultado es incierto: se requiere conciliación.', DISPATCH_INVALID_ASSIGNMENTS: 'No se pudo validar el registro de asignaciones.',
    CLOSURE_STALE_EVALUATION: 'Las asignaciones cambiaron; vuelve a evaluar.' }
  return messages[code] || 'Hay un requisito de cierre pendiente de verificar.'
}

export function closureEventLabel(action) {
  return {
    DOCUMENT_EMITTED: 'Documento emitido',
    DOCUMENT_RECEIVED: 'Recepción registrada',
    DISPATCH_CREATED: 'Documento derivado o asignado',
    ASSIGNMENT_ATTENDED: 'Encargo atendido',
    RESPONSE_LINKED: 'Respuesta vinculada',
    DOCUMENT_RESPONSE_LINKED: 'Documento de respuesta vinculado',
    CLOSURE_REQUESTED: 'Cierre solicitado',
    CLOSURE_APPROVED: 'Cierre aprobado',
    CLOSURE_ABORTED: 'Operación de cierre descartada',
    CLOSE_INTERVENTION: 'Cierre formal de la intervención',
    DOCUMENT_CLOSED: 'Documento cerrado',
    REVIEW_SUBMIT: 'Respuesta presentada a revisión',
    REVIEW_ELEVATE: 'Respuesta elevada a Dirección',
    REVIEW_APPROVE: 'Versión de respuesta aprobada',
    REVIEW_OBSERVE: 'Versión de respuesta observada',
    REVIEW_RETURN: 'Respuesta devuelta para corrección',
  }[action] || 'Evento documental'
}
