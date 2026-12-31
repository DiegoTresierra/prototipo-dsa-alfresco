import { isServiceIdentity } from './institutionalIdentity.js'
import { createHierarchyServiceClient } from './hierarchyServiceClient.js'
import { resolveRole } from './roleResolver.js'

const assignableRoles = new Set(['direccion', 'jefe-unidad', 'especialista'])

function failure(code, status = 403) {
  return Object.assign(new Error(code), { code, status })
}

function groupIds(mapping = {}) {
  return [...new Set(Object.values(mapping).flatMap((value) => Array.isArray(value) ? value : [value]).filter((value) => typeof value === 'string' && value))]
}

export function createHierarchyDirectory(settings, { fetchImpl = globalThis.fetch } = {}) {
  const service = createHierarchyServiceClient(settings, fetchImpl)
  const mappings = settings?.groupMappings || { dependencies: {}, functions: {} }
  const functions = mappings.functions || {}

  function assertMapping(dependency, role) {
    if (!Object.hasOwn(mappings.dependencies, dependency) || !groupIds({ [dependency]: mappings.dependencies[dependency] }).length) {
      throw failure('HIERARCHY_DEPENDENCY_GROUP_NOT_CONFIGURED', 503)
    }
    if (!assignableRoles.has(role)) throw failure('HIERARCHY_ASSIGNMENT_ROLE_INVALID', 400)
    if (!Object.hasOwn(functions, role) || !groupIds({ [role]: functions[role] }).length) {
      throw failure('HIERARCHY_FUNCTION_GROUP_NOT_CONFIGURED', 503)
    }
  }

  async function loadMemberships(extraGroups = []) {
    const membership = new Map()
    const allGroupIds = [...new Set([...groupIds(mappings.dependencies), ...groupIds(functions), ...extraGroups])]
    if (!allGroupIds.length) throw failure('HIERARCHY_GROUP_MAPPINGS_REQUIRED', 503)
    for (const groupId of allGroupIds) {
      const members = await service.getInstitutionalGroupMembers(groupId)
      for (const member of members) {
        if (!membership.has(member.id)) membership.set(member.id, new Set())
        membership.get(member.id).add(groupId)
      }
    }
    return membership
  }

  // Exact configured memberships only; this fallback never infers a unit assignment.
  async function getConfiguredGroupsForPerson(userId, extraGroups) {
    if (typeof userId !== 'string' || !userId.trim()) throw failure('HIERARCHY_USER_REQUIRED', 400)
    const memberships = await loadMemberships(extraGroups)
    return [...(memberships.get(userId) || [])]
  }

  async function validateCandidate(userId, { dependency, role, memberships, firstAssignment = false } = {}) {
    assertMapping(dependency, role)
    if (typeof userId !== 'string' || !userId.trim()) throw failure('HIERARCHY_USER_REQUIRED', 400)
    const memberGroups = memberships || await loadMemberships()
    const userGroups = memberGroups.get(userId)
    if (!userGroups) throw failure('HIERARCHY_USER_NOT_IN_CONFIGURED_GROUPS', 403)
    let person
    try {
      person = await service.getPerson(userId)
    } catch (error) {
      if (error.status === 404) throw failure('HIERARCHY_USER_NOT_FOUND', 404)
      throw error
    }
    if (person.id !== userId) throw failure('HIERARCHY_PERSON_ID_MISMATCH', 502)
    if (person.enabled !== true) throw failure('HIERARCHY_USER_DISABLED', 403)
    // Alfresco administrative capability is technical, not a functional role.
    // Exact office + function memberships and an enabled account remain required.
    if (isServiceIdentity(settings, person.id)) throw failure('HIERARCHY_TECHNICAL_ACCOUNT_NOT_ASSIGNABLE', 403)
    const resolved = resolveRole([...userGroups], mappings, userId)
    if (resolved.authorizationStatus === 'ambiguous') throw failure('HIERARCHY_USER_MEMBERSHIP_AMBIGUOUS', 409)
    if (resolved.dependency !== dependency) throw failure('HIERARCHY_USER_DEPENDENCY_MISMATCH', 403)
    if (resolved.functionalRole && resolved.functionalRole !== role) throw failure('HIERARCHY_USER_FUNCTION_MISMATCH', 403)
    if (resolved.authorizationStatus !== 'active') {
      if (role === 'direccion' || (!firstAssignment && !await settings.hasPersistedHierarchyAssignment?.(userId, dependency, role)) ||
          !await isOfficeParticipant(person, dependency, [...userGroups])) {
        throw failure('HIERARCHY_USER_MEMBERSHIP_INCOMPLETE', 403)
      }
    }
    return {
      id: person.id,
      displayName: person.displayName || person.id,
      firstName: person.firstName || '',
      lastName: person.lastName || '',
      email: person.email || '',
      enabled: true,
      dependency: resolved.dependency,
      role,
      groups: [...userGroups],
      requiresFirstAssignment: resolved.authorizationStatus !== 'active',
    }
  }

  async function isGeneralMember(userId) {
    const id = settings.adminGeneral?.generalUsersGroupId
    if (id !== 'GROUP_GD_UAC_USUARIOS') return false
    if (settings.isManagedGeneralUser) return settings.isManagedGeneralUser(userId)
    const group = await service.getGroupDetails(id)
    if (group.displayName !== 'Usuarios de Gestión Documental UAC') throw failure('HIERARCHY_GENERAL_GROUP_INVALID', 503)
    return (await service.getInstitutionalGroupMembers(id)).some(member => member.id === userId)
  }

  async function isOfficeParticipant(person, dependency, groups) {
    if (!settings.canUseManagedHierarchy?.(dependency) || person.enabled !== true || person.capabilities?.isAdmin !== false ||
        isServiceIdentity(settings, person.id)) return false
    const own = groupIds({ office: mappings.dependencies[dependency] })
    return own.some(id => groups.includes(id)) &&
      !groupIds(functions).some(id => groups.includes(id)) && await isGeneralMember(person.id)
  }

  async function validateAssignmentCandidate(userId, options) {
    return validateCandidate(userId, options)
  }

  async function listCandidates({ dependency, role } = {}) {
    assertMapping(dependency, role)
    const memberships = await loadMemberships()
    const candidates = []
    const candidateIds = [...memberships.keys()].sort((a, b) => a.localeCompare(b))
    for (const userId of candidateIds) {
      try {
        candidates.push(await validateCandidate(userId, { dependency, role, memberships }))
      } catch (error) {
        if (![
          'HIERARCHY_USER_NOT_FOUND',
          'HIERARCHY_USER_DISABLED',
          'HIERARCHY_TECHNICAL_ACCOUNT_NOT_ASSIGNABLE',
          'HIERARCHY_USER_MEMBERSHIP_AMBIGUOUS',
          'HIERARCHY_USER_MEMBERSHIP_INCOMPLETE',
          'HIERARCHY_USER_DEPENDENCY_MISMATCH',
          'HIERARCHY_USER_FUNCTION_MISMATCH',
        ].includes(error.code)) throw error
      }
    }
    return candidates
  }

  async function listDependencyCatalog() {
    return Promise.all(Object.entries(mappings.dependencies).map(async ([code, configured]) => {
      const ids = Array.isArray(configured) ? configured : [configured]
      const groups = await Promise.all(ids.map((id) => service.getGroupDetails(id)))
      return { id: code, acronym: code, name: groups.map((group) => group.displayName || group.id).join(' / ') }
    }))
  }

  async function listDependencyMembers(dependency) {
    const code = String(dependency || '').toUpperCase()
    const mapped = mappings.dependencies[code]
    if (!mapped) throw failure('HIERARCHY_DEPENDENCY_GROUP_NOT_CONFIGURED', 503)
    const groupIdsForOffice = new Set(Array.isArray(mapped) ? mapped : [mapped])
    const memberships = await loadMemberships()
    const result = []
    const ids = [...memberships.entries()].filter(([, userGroups]) => [...userGroups].some(groupId => groupIdsForOffice.has(groupId))).map(([id]) => id)
    for (const id of ids.sort((a, b) => a.localeCompare(b))) {
      const person = await service.getPerson(id)
      if (person.id !== id || person.enabled !== true || isServiceIdentity(settings, id)) continue
      const role = resolveRole([...(memberships.get(id) || [])], mappings, id)
      result.push({ id, displayName: person.displayName || id,
        functionalRole: role.authorizationStatus === 'active' && role.dependency === code ? role.functionalRole : null })
    }
    return result
  }

  return { isGeneralMember, isOfficeParticipant, listCandidates, listDependencyCatalog, listDependencyMembers,
    validateAssignmentCandidate, getConfiguredGroupsForPerson, getInstitutionalPerson: service.getPerson }
}
