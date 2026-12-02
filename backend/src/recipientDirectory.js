const institutionDependencies = Object.freeze({
  DSA: 'Dirección de Servicios Académicos (DSA)',
  DTI: 'Dirección de Tecnologías de Información (DTI)',
})

const failure = (code, status = 403) => Object.assign(new Error(code), { code, status })

function authorizedDirector(session) {
  return session?.authorizationStatus === 'active' && session.functionalRole === 'direccion' &&
    session.capabilities?.includes('documents:write') && typeof session.dependency === 'string' && session.dependency.trim()
}

export function listRecipientDependencies(session, settings) {
  if (!authorizedDirector(session)) throw failure('RECIPIENT_DIRECTORY_FORBIDDEN')
  const ownDependency = String(session.dependency).toUpperCase()
  const configuredDependencies = settings.groupMappings?.dependencies || {}
  if (!Object.keys(configuredDependencies).some(key => key.toUpperCase() === ownDependency)) {
    throw failure('RECIPIENT_DIRECTORY_FORBIDDEN')
  }
  return Object.entries(institutionDependencies)
    .filter(([code]) => Object.keys(configuredDependencies).some(key => key.toUpperCase() === code))
    .filter(([code]) => code === ownDependency || Boolean(settings.officeGroupIds?.[code] && settings.officeInboxNodeIds?.[code]?.porAtender))
    .map(([code, name]) => {
      const isOwn = code === ownDependency
      const receivingConfigured = Boolean(settings.officeGroupIds?.[code] && settings.officeInboxNodeIds?.[code]?.porAtender)
      return {
        id: code,
        acronym: code,
        name,
        consultable: true,
        receivingConfigured,
        currentEmissionFlowSupportsReception: !isOwn && receivingConfigured,
      }
    })
}

const safePerson = (person, role, unit = null) => ({
  id: person.id,
  displayName: person.displayName,
  role,
  unit,
  functions: 'Funciones no registradas',
  specialty: role === 'especialista' ? 'Especialidad no registrada' : null,
})

export async function readRecipientDirectory({ dependency, session, settings, hierarchyReadService, directory }) {
  const allowed = listRecipientDependencies(session, settings)
  const code = String(dependency || '').trim().toUpperCase()
  const selectedDependency = allowed.find(item => item.id === code)
  if (!selectedDependency) throw failure('RECIPIENT_DEPENDENCY_NOT_ALLOWED')

  const [hierarchy, directorCandidates] = await Promise.all([
    hierarchyReadService.readDependency(code.toLowerCase()),
    directory.listCandidates({ dependency: code, role: 'direccion' }),
  ])
  const units = new Map((hierarchy.units || []).map(unit => [unit.id, unit]))
  const people = new Map((hierarchy.recipients || []).map(person => [person.id, person]))
  const unitValue = unit => ({
    id: unit.id,
    name: unit.name,
    code: unit.code || '',
    description: unit.description || '',
  })
  const heads = []
  const specialists = []
  const seenHeads = new Set()
  const seenSpecialists = new Set()

  for (const assignment of hierarchy.assignments || []) {
    const unit = units.get(assignment.unitId)
    const person = people.get(assignment.userId)
    if (!unit || !person || person.dependency !== code.toLowerCase()) continue
    if (assignment.laneId === 'jefes' && person.functionalRole === 'jefe-unidad' && !seenHeads.has(person.id)) {
      seenHeads.add(person.id)
      heads.push(safePerson(person, 'jefe-unidad', unitValue(unit)))
    }
    if (assignment.laneId === 'especialistas' && person.functionalRole === 'especialista' && !seenSpecialists.has(person.id)) {
      seenSpecialists.add(person.id)
      const head = people.get(assignment.unitHeadUserId)
      specialists.push({
        ...safePerson(person, 'especialista', unitValue(unit)),
        supervisor: head ? { id: head.id, displayName: head.displayName } : null,
      })
    }
  }

  const directors = (directorCandidates || [])
    .filter(person => person.enabled === true && person.dependency === code)
    .map(person => safePerson(person, 'direccion'))
  const directorResolution = directors.length === 1 ? 'UNIQUE' : directors.length > 1 ? 'AMBIGUOUS' : 'NOT_FOUND'

  return {
    source: 'alfresco',
    dependency: selectedDependency,
    directorResolution,
    directors,
    principals: [...(directorResolution === 'UNIQUE' ? directors : []), ...heads],
    specialists,
    units: [...units.values()].map(unitValue),
  }
}
