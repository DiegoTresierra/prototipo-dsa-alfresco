export { evaluateAssignmentDeadline as deliveryDeadline } from '../../../backend/src/assignmentDeadline.js'

const formatDate = new Intl.DateTimeFormat('es-PE', { timeZone: 'UTC', dateStyle: 'short' })
const formatInstant = new Intl.DateTimeFormat('es-PE', { timeZone: 'America/Lima', dateStyle: 'short', timeStyle: 'short' })

export function formatDeliveryDeadline({ dueDate, dueAt }) {
  if (dueDate) return formatDate.format(new Date(dueDate))
  return dueAt ? formatInstant.format(new Date(dueAt)) : 'No definida'
}
