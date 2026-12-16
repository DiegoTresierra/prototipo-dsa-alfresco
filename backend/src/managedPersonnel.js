import { isServiceIdentity } from './institutionalIdentity.js'

export async function resolveManagedPersonnel({ settings, registry, directory, repository, person, groups, mapped }) {
  if (!registry || !settings.adminGeneral?.documentRootId || mapped.authorizationStatus === 'ambiguous' ||
      person.enabled !== true || person.capabilities?.isAdmin !== false || isServiceIdentity(settings, person.id)) return null
  // Active institutional roles keep their existing authority checks.
  if (mapped.authorizationStatus === 'active' && registry.get(mapped.dependency)?.oficinaActiva !== false) return null
  const offices = [...registry.values()]
  const officeGroups = offices.map(office => office.grupoOficina)
  const verifiedGroups = [...new Set([...groups, ...await directory.getConfiguredGroupsForPerson(person.id, officeGroups)])]
  const memberships = offices.filter(office => verifiedGroups.includes(office.grupoOficina))
  const functions = Object.entries(settings.groupMappings.functions || {})
    .filter(([, ids]) => [ids].flat().some(id => verifiedGroups.includes(id)))
  if (memberships.length > 1 || functions.length > 1 || !await directory.isGeneralMember(person.id)) return null
  const office = memberships[0]
  const { assignments } = await repository.listAssignments({ includeInactive: false })
  const own = assignments.filter(item => item.userId === person.id)
  if (own.length > 1 || own.some(item => item.dependency.toUpperCase() !== office?.codigoOficina)) return null
  const pending = reason => ({
    ...mapped, authorizationStatus: 'incomplete', status: 'incomplete', roleId: null,
    dependency: null, functionalRole: null, pendingAssignment: { reason, office: office?.nombreOficina || null },
  })
  if (functions.length && own.length && functions[0][0] !== own[0].role) return null
  if (office && !office.oficinaActiva && (own.length || functions.length === 1)) return pending('inactive-office')
  if (functions.length) return null
  if (!office) {
    const configuredOfficeGroups = Object.values(settings.groupMappings.dependencies || {}).flat()
    return mapped.dependency || verifiedGroups.some(group => configuredOfficeGroups.includes(group)) ? null : pending('no-office')
  }
  if (!own.length) return pending('no-function')
  const role = own[0].role
  const dependency = office.codigoOficina
  if (!['jefe-unidad', 'especialista'].includes(role) ||
      !await directory.isOfficeParticipant(person, dependency, verifiedGroups)) return null
  const unit = await settings.resolveActiveUnit({ userId: person.id, dependency, functionalRole: role })
  if (!unit) return null
  return { ...mapped, authorizationStatus: 'active', status: 'active', functionalRole: role, dependency,
    roleId: role + '-' + dependency.toLowerCase(), unit, groups: verifiedGroups }
}
