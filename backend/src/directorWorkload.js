import { isDeepStrictEqual } from 'node:util'
import { classifyReceivedAssignment } from './receivedAssignmentState.js'
import { assignmentIsActive } from './attentionPolicy.js'

const roles = new Set(['jefe-unidad', 'especialista'])
const text = value => typeof value === 'string' && value.trim() ? value.trim() : null
const unit = value => text(value?.id) ? { id: value.id, name: text(value.name) } : null

function visibleDocument(node) {
  return {
    id: node.id,
    title: text(node.properties?.['cm:title']) || text(node.name) || 'Documento',
    name: text(node.name),
    mimeType: text(node.content?.mimeType),
    status: text(node.properties?.['gd:estado']),
  }
}

function receivedAssignmentState(dependency, snapshot) {
  const receipts = snapshot.receipts
  const counts = { UNASSIGNED: 0, ACTIVE: 0, UNVERIFIABLE: 0, HISTORY: 0, CLOSED: 0 }
  const items = []
  const excludedFolders = [receipts?.emittedFolder, receipts?.knowledgeFolder].filter(Boolean)
  if (receipts?.folder) for (const [id, memberships] of snapshot.institutionalMemberships) {
    const received = memberships.has(receipts.folder)
    const filed = Boolean(receipts.closedFolder && memberships.has(receipts.closedFolder))
    if (!received && !filed) continue
    const node = snapshot.actorNodes.get(id)
    if (!node || node.id !== id) continue // No identity or metadata from a technically discovered node is exposed.
    const origin = text(node.properties?.['gd:dependenciaOrigen'])
    if (!filed && (excludedFolders.some(folder => folder === node.parentId || memberships.has(folder)) ||
        (receipts.actorId && node.createdByUser?.id === receipts.actorId) || origin?.toLowerCase() === dependency)) continue
    const envelope = receipts.envelopes.get(id)
    const receipt = envelope?.closureOperations?.find(op => op.dependency === dependency && op.executionMode === 'ALFRESCO' &&
      op.phase === 'COMMITTED' && op.placement?.destination === receipts.closedFolder)
    const assignmentStatus = filed ? (!received && receipt && (!receipt.placement.updateState || node.properties?.['gd:estado'] === 'ATENDIDO')
      ? 'CLOSED' : 'UNVERIFIABLE') : classifyReceivedAssignment(node, envelope, dependency, receipts.actorReceipts.has(id))
    counts[assignmentStatus]++
    items.push({ document: visibleDocument(node), assignmentStatus, receivedAt: null })
  }
  return { scope: 'POR_ATENDER', available: Boolean(receipts?.folder), counts,
    items: items.sort((a, b) => a.document.title.localeCompare(b.document.title, 'es') || a.document.id.localeCompare(b.document.id)) }
}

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
    const document = visibleDocument(node)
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
  const unverifiedHierarchyAssignments = hierarchy.unverifiedBindings ?? 0
  const receivedDocuments = receivedAssignmentState(dependency, snapshot)
  const hasKnownGaps = (snapshot.receipts && (!receivedDocuments.available || receivedDocuments.counts.UNVERIFIABLE > 0)) || unverifiedHierarchyAssignments > 0 || foldersCompleted < foldersConfigured || !snapshot.discoveryCoverage.hasOwnFolders ||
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
      unverifiedHierarchyAssignments,
    },
    people,
    receivedDocuments,
    assignments: [...assignments.values()].sort((a, b) => Date.parse(b.assignedAt) - Date.parse(a.assignedAt) || a.id.localeCompare(b.id)),
  }
}

export async function annotateWorkloadClosures(workload, readStates) {
  const byDocument = new Map()
  for (const row of workload.receivedDocuments.items) byDocument.set(row.document.id, row)
  const ids = new Set([...byDocument.keys(), ...workload.assignments.map(row => row.document.id)])
  let statuses
  try { statuses = await readStates([...ids]) }
  catch { statuses = new Map([...ids].map(id => [id, 'UNCERTAIN'])) }
  for (const documentId of ids) {
    const state = statuses.get(documentId)
    const row = byDocument.get(documentId)
    if (!row || row.assignmentStatus === 'CLOSED') continue
    const status = state === 'COMMITTED' ? 'CLOSED' : ['PREPARED', 'UNCERTAIN'].includes(state) ? 'UNVERIFIABLE' : row.assignmentStatus
    workload.receivedDocuments.counts[row.assignmentStatus]--
    row.assignmentStatus = status
    workload.receivedDocuments.counts[status]++
  }
  workload.assignments = workload.assignments.filter(row => statuses.get(row.document.id) !== 'COMMITTED')
  if ([...statuses.values()].includes('UNCERTAIN')) workload.coverage.status = 'PARTIAL'
  return workload
}
