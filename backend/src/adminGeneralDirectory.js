function failure(code, status = 503) {
  return Object.assign(new Error(code), { code, status })
}

const normalized = value => String(value || '').trim().toUpperCase()

/** Read-only projection over the configured office groups and persisted hierarchy. */
export async function readAdminGeneralDirectory({ directory, hierarchyReadService, search = '', retired = new Set(), persistedOffices = [], officeGroupIds = {} }) {
  if (!directory || !hierarchyReadService) throw failure('ADMIN_GENERAL_DIRECTORY_UNAVAILABLE')
  const catalog = await directory.listDependencyCatalog()
  const offices = []
  const users = new Map()
  const persistedByCode = new Map(persistedOffices.map(office => [normalized(office.codigoOficina), office]))

  for (const office of catalog) {
    const code = normalized(office.id)
    if (retired.has(code)) continue
    let hierarchy, hierarchyIssue
    try {
      hierarchy = await hierarchyReadService.readDependency(code.toLowerCase(), { allowUnverifiedBindings: true })
      if (hierarchy.unverifiedBindings) hierarchyIssue = 'HIERARCHY_ASSIGNMENT_MEMBERSHIP_INVALID'
    } catch (error) {
      if (!['HIERARCHY_REVISION_CONFLICT', 'HIERARCHY_SPECIALIST_MULTIPLE_ACTIVE_UNITS',
        'HIERARCHY_UNIT_MULTIPLE_ACTIVE_HEADS', 'HIERARCHY_HEAD_MULTIPLE_ACTIVE_UNITS'].includes(error.code)) throw error
      hierarchyIssue = error.code
      hierarchy = { units: [], assignments: [], recipients: [] }
    }
    const persisted = persistedByCode.get(code)
    const assignmentsByUser = new Map(hierarchy.assignments.map(assignment => [assignment.userId, assignment]))
    const directorCandidates = await directory.listCandidates({ dependency: code, role: 'direccion' })
    const directorResolution = directorCandidates.length === 1 ? 'UNIQUE'
      : directorCandidates.length > 1 ? 'AMBIGUOUS' : 'NOT_FOUND'
    const members = []

    for (const role of ['direccion', 'jefe-unidad', 'especialista']) {
      const candidates = role === 'direccion' ? directorCandidates
        : hierarchy.recipients.filter(person => person.functionalRole === role)
      for (const person of candidates) {
        const assignment = assignmentsByUser.get(person.id)
        const member = {
          id: person.id,
          displayName: person.displayName || person.id,
          officeCode: code,
          officeName: office.name || code,
          role,
          status: 'ACTIVE',
          unit: assignment ? { id: assignment.unitId, name: assignment.unitName || '' } : null,
        }
        users.set(`${code}:${person.id}`, member)
        members.push(member)
      }
    }

    if (typeof directory.listDependencyMembers === 'function') {
      for (const person of await directory.listDependencyMembers(code)) {
        if (members.some(member => member.id === person.id)) continue
        const assignment = assignmentsByUser.get(person.id)
        const member = {
          id: person.id,
          displayName: person.displayName || person.id,
          officeCode: code,
          officeName: persisted?.nombreOficina || office.name || code,
          role: person.functionalRole || 'sin-función documental identificada',
          status: 'ACTIVE',
          unit: assignment ? { id: assignment.unitId, name: assignment.unitName || '' } : null,
        }
        users.set(`${code}:${person.id}`, member)
        members.push(member)
      }
    }

    offices.push({
      id: code,
      groupId: persisted?.grupoOficina || officeGroupIds[code] || null,
      acronym: persisted?.siglaOficina || office.acronym || code,
      name: persisted?.nombreOficina || office.name || code,
      description: persisted?.descripcionOficina || null,
      source: persisted ? 'PERSISTED_ALFRESCO_OFFICE' : 'CONFIGURED_ALFRESCO_GROUP',
      persistentId: persisted?.id || null,
      administrativeStatus: persisted ? (persisted.oficinaActiva ? 'ACTIVA' : 'INACTIVA') : 'NO_REGISTRADA',
      directorResolution,
      hierarchyIssue: hierarchyIssue || null,
      unverifiedAssignments: hierarchy.unverifiedBindings || 0,
      directors: directorCandidates.map(person => ({ id: person.id, displayName: person.displayName || person.id })),
      units: hierarchy.units.map(unit => ({ id: unit.id, name: unit.name, code: unit.code, description: unit.description, status: unit.status })),
      members,
    })
  }

  const query = String(search || '').trim().toLocaleLowerCase('es')
  const filteredUsers = [...users.values()].filter(person => !query ||
    [person.id, person.displayName, person.officeCode, person.officeName].some(value =>
      String(value || '').toLocaleLowerCase('es').includes(query)))
  return { source: 'alfresco', catalogMode: 'configured-groups', offices, users: filteredUsers }
}
