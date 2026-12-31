import { officeCode } from './officeScope.js'
const failure = (code, status = 403) => Object.assign(new Error(code), { code, status })
const normalized = value => String(value || '').trim().toUpperCase()

export function officeReceiptTarget(settings, sourceDependency, recipientDependency) {
  const from = normalized(sourceDependency)
  const dependency = normalized(recipientDependency)
  if (!officeCode(from) || !officeCode(dependency) ||
      !settings.groupMappings?.dependencies?.[from] || !settings.groupMappings.dependencies[dependency] ||
      !settings.officeGroupIds?.[dependency]) return null
  const sourceOffice = settings.officeInboxNodeIds?.[from]
  const targetOffice = settings.officeInboxNodeIds?.[dependency]
  const source = sourceOffice?.emitidos
  const destination = targetOffice?.porAtender
  if (!source || !destination || source === destination ||
      (from !== dependency && Object.values(sourceOffice).includes(destination)) ||
      Object.entries(targetOffice).some(([kind, id]) => kind !== 'porAtender' && id === destination)) return null
  const scope = settings.documentWriteAcceptance
  if (scope && (!scope.folderIds.has(source) || !scope.folderIds.has(destination))) return null
  return { source, destination, dependency }
}

function authorizedIssuer(session) {
  return session?.authorizationStatus === 'active' && ['direccion', 'jefe-unidad', 'especialista'].includes(session.functionalRole) &&
    session.capabilities?.includes('documents:write') && typeof session.dependency === 'string' && session.dependency.trim()
}

export function listRecipientDependencies(session, settings, dependencyCatalog = []) {
  if (!authorizedIssuer(session)) throw failure('RECIPIENT_DIRECTORY_FORBIDDEN')
  const ownDependency = normalized(session.dependency)
  const configuredDependencies = settings.groupMappings?.dependencies || {}
  if (!Object.keys(configuredDependencies).some(key => normalized(key) === ownDependency)) throw failure('RECIPIENT_DIRECTORY_FORBIDDEN')
  return dependencyCatalog
    .filter(({ id }) => Object.keys(configuredDependencies).some(key => normalized(key) === normalized(id)))
    .map(({ id, acronym, name, description, officeActive }) => {
      const code = normalized(id)
      const folders = settings.officeInboxNodeIds?.[code] || {}
      const receivingConfigured = Boolean(settings.officeGroupIds?.[code] && folders.porAtender)
      const active = officeActive !== false
      return {
        id: code, acronym: acronym || code, name: name || code, consultable: true, available: active && receivingConfigured,
        receivingConfigured: active && receivingConfigured,
        currentEmissionFlowSupportsReception: active && receivingConfigured,
        description: description || 'DescripciÃ³n no registrada',
      }
    })
}

const safePerson = (person, role, unit = null, settings = {}) => ({
  id: person.id,
  displayName: person.displayName,
  dependency: normalized(person.dependency),
  role,
  unit,
  functions: 'Funciones no registradas',
  specialty: role === 'especialista' ? 'Especialidad no registrada' : null,
  deliveryAvailable: role === 'direccion' || Boolean(settings.userInboxNodeIds?.[person.id] &&
    (!settings.documentWriteAcceptance || settings.documentWriteAcceptance.folderIds.has(settings.userInboxNodeIds[person.id]))),
})

export async function readRecipientDirectory({ dependency, session, settings, hierarchyReadService, directory, dependencyCatalog = [] }) {
  const allowed = listRecipientDependencies(session, settings, dependencyCatalog)
  const code = normalized(dependency)
  const selectedDependency = allowed.find(item => item.id === code)
  if (!selectedDependency) throw failure('RECIPIENT_DEPENDENCY_NOT_ALLOWED')

  const [hierarchy, directorCandidates] = await Promise.all([
    hierarchyReadService.readDependency(code.toLowerCase()),
    directory.listCandidates({ dependency: code, role: 'direccion' }),
  ])
  const units = new Map((hierarchy.units || []).map(unit => [unit.id, unit]))
  const people = new Map((hierarchy.recipients || []).map(person => [person.id, person]))
  const unitValue = unit => ({ id: unit.id, name: unit.name, code: unit.code || '', description: unit.description || '' })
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
      heads.push(safePerson(person, 'jefe-unidad', unitValue(unit), settings))
    }
    if (assignment.laneId === 'especialistas' && person.functionalRole === 'especialista' && !seenSpecialists.has(person.id)) {
      seenSpecialists.add(person.id)
      const head = people.get(assignment.unitHeadUserId)
      specialists.push({
        ...safePerson(person, 'especialista', unitValue(unit), settings),
        supervisor: head ? { id: head.id, displayName: head.displayName } : null,
      })
    }
  }

  const directors = (directorCandidates || [])
    .filter(person => person.enabled === true && normalized(person.dependency) === code)
    .map(person => safePerson(person, 'direccion', null, settings))
  const directorResolution = directors.length === 1 ? 'UNIQUE' : directors.length > 1 ? 'AMBIGUOUS' : 'NOT_FOUND'

  return {
    source: 'alfresco',
    dependency: selectedDependency,
    description: selectedDependency.description,
    directorResolution,
    directors,
    principals: [...directors, ...heads],
    specialists,
    units: [...units.values()].map(unitValue),
  }
}
