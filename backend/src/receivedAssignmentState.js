import { assignmentIsActive } from './attentionPolicy.js'
import { assertInterventionMutable } from './closedInterventionPolicy.js'

const hasValue = value => Array.isArray(value) ? value.length > 0 : value != null && value !== ''
const stateKeys = ['gd:responsableActual', 'gd:dependenciaResponsableActual', 'gd:responsablesActuales', 'gd:dependenciasResponsablesActuales']

export function classifyReceivedAssignment(node, envelope, dependency, receiptVerified) {
  const props = node.properties
  if (!receiptVerified || node.nodeType !== 'cm:content' || !envelope || !props ||
      typeof props !== 'object' || Array.isArray(props) || !Array.isArray(node.aspectNames)) return 'UNVERIFIABLE'
  try { assertInterventionMutable(envelope, dependency) }
  catch (error) { return error.message === 'DOCUMENT_INTERVENTION_CLOSED' ? 'CLOSED' : 'UNVERIFIABLE' }

  const assignments = envelope.dispatches
    .filter(record => record.senderDependency === dependency)
    .flatMap(record => record.recipients.filter(assignment => assignment.dependency === dependency))
  if (assignments.some(assignmentIsActive)) return 'ACTIVE'
  if (assignments.length || (envelope.reviewProcesses || []).some(process => process.dependency === dependency) ||
      (envelope.responses || []).some(response => response.emitterDependency === dependency)) return 'HISTORY'

  // An empty current envelope does not explain historical singleton projections or an opaque state.
  if (stateKeys.slice(0, 2).some(key => hasValue(props[key])) ||
      props['gd:asignaciones'] === undefined && (node.aspectNames.includes('gd:tramite') || stateKeys.slice(2).some(key => hasValue(props[key]))) ||
      (hasValue(props['gd:estado']) && props['gd:estado'] !== 'POR_ATENDER') ||
      (envelope.closureEvidence?.classifications || []).some(c => c.dependency === dependency && c.exclusive)) return 'UNVERIFIABLE'
  return 'UNASSIGNED'
}
