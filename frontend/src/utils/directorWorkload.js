import { deliveryDeadline } from './deliveryDeadline.js'

export const workloadDeadlineLabels = {
  EN_PLAZO: 'A tiempo',
  ULTIMO_DIA: 'Último día de atención',
  POR_VENCER: 'Por vencer',
  VENCIDO: 'Plazo vencido',
  SIN_PLAZO_REGISTRADO: 'Sin plazo verificable',
}

export function summarizeWorkload(data, now) {
  const byPerson = new Map(data.people.map(person => [person.id, { ...person, assignments: [], counts: {} }]))
  const discrepancies = []
  const counts = {}
  for (const assignment of data.assignments) {
    const person = assignment.responsibleStatus === 'CURRENT' ? byPerson.get(assignment.userId) : null
    const status = deliveryDeadline(assignment, now).status
    counts[status] = (counts[status] || 0) + 1
    if (!person) {
      discrepancies.push(assignment)
      continue
    }
    person.assignments.push({ assignment, deadlineStatus: status })
    person.counts[status] = (person.counts[status] || 0) + 1
  }
  return { groups: [...byPerson.values()], discrepancies, counts, visible: data.assignments.length }
}

export function filterWorkload(groups, filters) {
  return groups
    .filter(person => (!filters.unit || (person.unit?.id ?? 'unassigned') === filters.unit) &&
      (!filters.responsible || person.id === filters.responsible))
    .map(person => ({ ...person, visible: person.assignments.length,
      assignments: person.assignments.filter(row => !filters.deadline || row.deadlineStatus === filters.deadline)
        .map(row => row.assignment) }))
    .filter(person => !filters.deadline || person.assignments.length)
}

export function workloadCount(count, coverage) {
  if (coverage === 'COMPLETE') return count + (count === 1 ? ' encargo' : ' encargos')
  if (!count && coverage !== 'COMPLETE') return 'Carga no verificable'
  return count + (count === 1 ? ' encargo visible' : ' encargos visibles')
}
