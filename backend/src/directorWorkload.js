import { isDeepStrictEqual } from 'node:util'
import { assignmentIsActive } from './attentionPolicy.js'

const roles = new Set(['jefe-unidad', 'especialista'])
const text = value => typeof value === 'string' && value.trim() ? value.trim() : null
const unit = value => text(value?.id) ? { id: value.id, name: text(value.name) } : null

export function buildDirectorWorkload(dependency, hierarchy, snapshot, evaluatedAt = new Date().toISOString()) {
  const people = hierarchy.recipients
    .filter(person => person.dependency === dependency && roles.has(person.functionalRole))
    .map(person => ({ id: person.id, name: person.displayName || person.id, role: person.functionalRole, unit: unit(person.unit) }))
  const peopleById = new Map(people.map(person => [person.id, person]))
  const assignments = new Map()
  const conflicts = new Set()
  const missingNodes = new Set()

  for (const dispatch of snapshot.dispatches) {
    if (dispatch.senderDependency !== dependency) continue
    const node = snapshot.actorNodes.get(dispatch.documentId)
    // The shared reader only returns records decoded from nodes visible to the actor.
    if (!node || node.id !== dispatch.documentId) {
      missingNodes.add(dispatch.documentId)
      continue
    }
    const document = {
      id: node.id,
      title: text(node.properties?.['cm:title']) || text(node.name) || 'Documento',
      name: text(node.name),
      mimeType: text(node.content?.mimeType),
      status: text(node.properties?.['gd:estado']),
    }
    for (const assignment of dispatch.recipients) {
      if (!assignmentIsActive(assignment) || assignment.dependency !== dependency || conflicts.has(assignment.id)) continue
      const person = peopleById.get(assignment.userId)
      const row = {
        id: assignment.id,
        document,
        userId: assignment.userId,
        userName: assignment.displayName || assignment.userId,
        assignedRole: assignment.functionalRole,
        responsibleStatus: !person ? 'NOT_CURRENT' : person.role !== assignment.functionalRole ? 'ROLE_CHANGED' : 'CURRENT',
        recordedUnit: unit(assignment.unit),
        priority: dispatch.priority,
        assignedAt: assignment.assignedAt || assignment.createdAt,
        status: assignment.status,
        deadlineSnapshot: assignment.deadlineSnapshot ?? null,
      }
      const previous = assignments.get(row.id)
      if (!previous) assignments.set(row.id, row)
      else if (!isDeepStrictEqual(previous, row)) {
        assignments.delete(row.id)
        conflicts.add(row.id)
      }
    }
  }

  const { pagesRead, foldersConfigured, foldersCompleted, incompletePagination, discoveryFailures } = snapshot.discoveryCoverage
  const knownNodeOmissions = snapshot.discoveryCoverage.knownNodeOmissions + missingNodes.size
  const hasKnownGaps = foldersCompleted < foldersConfigured || !snapshot.discoveryCoverage.hasOwnFolders ||
    incompletePagination > 0 || discoveryFailures > 0 || knownNodeOmissions > 0 || conflicts.size > 0
  return {
    source: 'alfresco',
    dependency,
    evaluatedAt,
    hierarchyRevision: hierarchy.revision ?? null,
    coverage: {
      // Folder discovery is not an authoritative, ACL-independent inventory.
      status: hasKnownGaps ? 'PARTIAL' : 'INDETERMINATE',
      scope: 'CONFIGURED_VISIBLE_INSTITUTIONAL_FOLDERS',
      pagesRead, foldersConfigured, foldersCompleted, incompletePagination, discoveryFailures, knownNodeOmissions,
      conflictingAssignmentIds: conflicts.size,
    },
    people,
    assignments: [...assignments.values()].sort((a, b) => Date.parse(b.assignedAt) - Date.parse(a.assignedAt) || a.id.localeCompare(b.id)),
  }
}
