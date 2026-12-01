function failure(code, status = 503) {
  return Object.assign(new Error(code), { code, status })
}

function mappedDependency(dependencies, dependency) {
  return Object.keys(dependencies || {}).find((key) => key.toLowerCase() === String(dependency || '').toLowerCase()) || null
}

function sameDependency(left, right) {
  return String(left || '').trim().toLowerCase() === String(right || '').trim().toLowerCase()
}

function toAssignment(record, unit, unitHeadUserId = null) {
  const laneId = record.role === 'jefe-unidad' ? 'jefes' : 'especialistas'
  return {
    laneId,
    userId: record.userId,
    dependency: String(record.dependency).toLowerCase(),
    updatedAt: record.modifiedAt || null,
    updatedBy: record.assignedBy,
    unitId: unit.id,
    unitName: unit.name,
    unitCode: unit.code || '',
    ...(laneId === 'especialistas' && unitHeadUserId ? { unitHeadUserId } : {}),
  }
}

export function createHierarchyReadService({ repository, directory, groupMappings }) {
  if (!repository || !directory) throw failure('HIERARCHY_READ_DEPENDENCIES_REQUIRED', 500)

  async function readDependency(dependency, { allowUnverifiedBindings = false, forDispatch = false } = {}) {
    const normalizedDependency = String(dependency || '').trim().toLowerCase()
    const directoryDependency = mappedDependency(groupMappings?.dependencies, normalizedDependency)
    if (!normalizedDependency || !directoryDependency) throw failure('HIERARCHY_DEPENDENCY_MAPPING_UNAVAILABLE', 503)

    const revisionBefore = typeof repository.getRevision === 'function' ? await repository.getRevision() : null
    const [{ units: allUnits }, { assignments: allAssignments }, heads, specialists] = await Promise.all([
      repository.listUnits({ dependency: normalizedDependency, includeInactive: false }),
      repository.listAssignments({ ...(forDispatch ? {} : { dependency: normalizedDependency }), includeInactive: false }),
      directory.listCandidates({ dependency: directoryDependency, role: 'jefe-unidad' }),
      directory.listCandidates({ dependency: directoryDependency, role: 'especialista' }),
    ])
    const revision = typeof repository.getRevision === 'function' ? await repository.getRevision() : null
    if (revisionBefore !== revision) throw failure('HIERARCHY_REVISION_CONFLICT', 409)

    const units = allUnits.filter((unit) => sameDependency(unit.dependency, normalizedDependency) && unit.status === 'ACTIVA')
    const unitsById = new Map(units.map((unit) => [unit.id, unit]))
    const activeBindings = allAssignments.filter((assignment) =>
      sameDependency(assignment.dependency, normalizedDependency) &&
      assignment.status === 'ACTIVA' && unitsById.has(assignment.unitId))
    const liveCandidates = [...heads, ...specialists]
    if (forDispatch) {
      if (unitsById.size !== units.length || allAssignments.some(binding => binding.status === 'ACTIVA' &&
          sameDependency(binding.dependency, normalizedDependency) && !unitsById.has(binding.unitId))) {
        throw failure('HIERARCHY_ASSIGNMENT_UNIT_INVALID', 409)
      }
      const occurrences = new Map()
      for (const binding of allAssignments.filter(binding => binding.status === 'ACTIVA')) {
        occurrences.set(binding.userId, (occurrences.get(binding.userId) || 0) + 1)
      }
      if (activeBindings.some(binding => occurrences.get(binding.userId) !== 1)) {
        throw failure('HIERARCHY_ACTIVE_RELATION_AMBIGUOUS', 409)
      }
    }
    const assignments = activeBindings.filter(assignment => liveCandidates.some(candidate =>
      candidate.id === assignment.userId && candidate.enabled === true &&
      candidate.role === assignment.role && sameDependency(candidate.dependency, normalizedDependency)))
    const unverifiedBindings = activeBindings.length - assignments.length
    if (unverifiedBindings && !allowUnverifiedBindings && !forDispatch) {
      throw failure('HIERARCHY_ASSIGNMENT_MEMBERSHIP_INVALID', 409)
    }
    const assignmentsByUnit = new Map()
    const activeSpecialistUnit = new Map()
    for (const assignment of assignments) {
      if (!assignmentsByUnit.has(assignment.unitId)) assignmentsByUnit.set(assignment.unitId, [])
      assignmentsByUnit.get(assignment.unitId).push(assignment)
      if (assignment.role === 'especialista') {
        if (activeSpecialistUnit.has(assignment.userId)) throw failure('HIERARCHY_SPECIALIST_MULTIPLE_ACTIVE_UNITS', 409)
        activeSpecialistUnit.set(assignment.userId, assignment.unitId)
      }
    }

    const blockedUnitIds = new Set()
    if (forDispatch) {
      // Keep raw bindings in the decision: an omitted member invalidates its whole unit.
      const verified = new Set(assignments)
      for (const binding of activeBindings) {
        if (!verified.has(binding)) blockedUnitIds.add(binding.unitId)
      }
    }
    const headByUnit = new Map()
    const unitByUser = new Map([...activeSpecialistUnit].map(([id, unitId]) => [id, unitsById.get(unitId)]))
    for (const unit of units) {
      const activeHeads = (assignmentsByUnit.get(unit.id) || []).filter((assignment) => assignment.role === 'jefe-unidad')
      if (activeHeads.length > 1) throw failure('HIERARCHY_UNIT_MULTIPLE_ACTIVE_HEADS', 409)
      if (forDispatch && activeHeads.length === 0 && activeBindings.some(binding => binding.unitId === unit.id)) {
        blockedUnitIds.add(unit.id)
      }
      if (activeHeads.length === 1) {
        const head = activeHeads[0]
        if (unitByUser.has(head.userId)) throw failure('HIERARCHY_HEAD_MULTIPLE_ACTIVE_UNITS', 409)
        headByUnit.set(unit.id, head.userId)
        unitByUser.set(head.userId, unit)
      }
    }

    const mappedAssignments = assignments.filter(binding => !blockedUnitIds.has(binding.unitId)).map((assignment) => {
      const unit = unitsById.get(assignment.unitId)
      const headUserId = assignment.role === 'especialista' ? headByUnit.get(unit.id) : null
      return toAssignment(assignment, unit, headUserId)
    })
    const candidates = [...heads, ...specialists]
      .filter((candidate) => candidate.enabled === true && sameDependency(candidate.dependency, normalizedDependency))
      .map((candidate) => ({
        id: candidate.id,
        displayName: candidate.displayName || candidate.id,
        dependency: normalizedDependency,
        functionalRole: candidate.role,
        unit: unitByUser.has(candidate.id)
          ? {
              id: unitByUser.get(candidate.id).id,
              name: unitByUser.get(candidate.id).name,
              code: unitByUser.get(candidate.id).code || '',
              dependency: normalizedDependency,
            }
          : null,
      }))
      .sort((left, right) => left.displayName.localeCompare(right.displayName, 'es'))

    return {
      units: units.filter(unit => !blockedUnitIds.has(unit.id)).map((unit) => ({
        id: unit.id,
        name: unit.name,
        code: unit.code || '',
        description: unit.description || '',
        dependency: normalizedDependency,
        status: unit.status,
      })),
      recipients: candidates,
      assignments: mappedAssignments,
      ...(allowUnverifiedBindings ? { unverifiedBindings } : {}),
      ...(forDispatch ? { blockedUnitIds: [...blockedUnitIds] } : {}),
      ...(revision ? { revision } : {}),
    }
  }

  return { readDependency }
}

export function hierarchyStorageMode(config) {
  const mode = String(config?.hierarchyReadStorage || 'alfresco').trim().toLowerCase()
  if (mode !== 'alfresco') throw failure('HIERARCHY_READ_STORAGE_INVALID', 503)
  return mode
}

// Read readiness is independent from write flags and from any laboratory folder.
// Only parameter names are returned; configured values and credentials stay private.
export function assertHierarchyReadConfiguration(config) {
  const service = config?.hierarchyService || {}
  const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
  const missingConfiguration = []
  if (service.storage !== 'alfresco') missingConfiguration.push('ALFRESCO_HIERARCHY_STORAGE')
  if (typeof service.username !== 'string' || !service.username.trim()) missingConfiguration.push('ALFRESCO_HIERARCHY_SERVICE_USERNAME')
  if (typeof service.password !== 'string' || !service.password) missingConfiguration.push('ALFRESCO_HIERARCHY_SERVICE_PASSWORD')
  if (!uuid.test(service.containerNodeId || '')) missingConfiguration.push('ALFRESCO_HIERARCHY_CONTAINER_NODE_ID')
  if (!uuid.test(service.auditContainerNodeId || '') ||
      service.auditContainerNodeId.toLowerCase() === String(service.containerNodeId).toLowerCase()) missingConfiguration.push('ALFRESCO_HIERARCHY_AUDIT_CONTAINER_NODE_ID')
  if (missingConfiguration.length) throw Object.assign(failure('HIERARCHY_ALFRESCO_CONFIGURATION_REQUIRED'), { missingConfiguration })
}

export function safeHierarchyReadError(error) {
  const code = String(error?.code || error?.message || '')
  if (code === 'HIERARCHY_READ_STORAGE_INVALID') return { status: 503, error: code }
  if (code === 'HIERARCHY_ALFRESCO_CONFIGURATION_REQUIRED') return {
    status: 503, error: code,
    missingConfiguration: (error.missingConfiguration || []).filter(name => [
      'ALFRESCO_HIERARCHY_STORAGE', 'ALFRESCO_HIERARCHY_SERVICE_USERNAME', 'ALFRESCO_HIERARCHY_SERVICE_PASSWORD',
      'ALFRESCO_HIERARCHY_CONTAINER_NODE_ID', 'ALFRESCO_HIERARCHY_AUDIT_CONTAINER_NODE_ID',
    ].includes(name)),
  }
  if (/HTTP_401|HTTP_403|FORBIDDEN/.test(code)) return { status: 503, error: 'HIERARCHY_ALFRESCO_ACCESS_DENIED' }
  if (/HTTP_404|CONTAINER_INVALID|NODE_ID/.test(code)) return { status: 503, error: 'HIERARCHY_ALFRESCO_CONFIGURATION_INVALID' }
  if (/INVALID|MISMATCH|DUPLICATE|OUT_OF_SCOPE|RELATION/.test(code)) return { status: 409, error: 'HIERARCHY_ALFRESCO_DATA_INVALID' }
  return { status: 503, error: 'HIERARCHY_ALFRESCO_READ_UNAVAILABLE' }
}
