import { officeContext } from './officeScope.js'
import { Buffer } from 'node:buffer'
import { readClassicInstitutionalGroup } from './dispatchDirectory.js'
import { resolveRole } from './roleResolver.js'

const CORE = '/alfresco/api/-default-/public/alfresco/versions/1'

function failure(code, status = 403) {
  return Object.assign(new Error(code), { code, status })
}

async function readJson(fetchImpl, target, path, authorization) {
  let response
  try {
    response = await fetchImpl(`${target}${path}`, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(12_000),
      headers: { Accept: 'application/json', Authorization: authorization },
    })
  } catch { throw failure('ADMIN_GENERAL_AUTHORITY_UNAVAILABLE', 503) }
  if (!response.ok) throw failure('ADMIN_GENERAL_AUTHORITY_UNAVAILABLE', response.status >= 500 ? 503 : 403)
  try { return await response.json() } catch { throw failure('ADMIN_GENERAL_AUTHORITY_INVALID_RESPONSE', 503) }
}

function basicAuthorization(username, password) {
  return `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`
}

/**
 * The Alfresco super-administrator group is not an application role. The pilot
 * grants the application role only to the explicitly approved account, after
 * verifying its active/admin identity and current membership in that group.
 */
export async function verifyAdminGeneralIdentity(settings, person, fetchImpl = globalThis.fetch) {
  const pilotUserId = settings?.adminGeneral?.pilotUserId
  const administratorsGroupId = settings?.adminGeneral?.administratorsGroupId
  if (!pilotUserId || !/^GROUP_[A-Za-z0-9_-]+$/.test(administratorsGroupId || '') ||
      person?.id !== pilotUserId || person.enabled !== true || person.capabilities?.isAdmin !== true) return false

  const { username, password } = settings?.distributionService || {}
  if (!username || !password) throw failure('ADMIN_GENERAL_AUTHORITY_UNAVAILABLE', 503)
  const serviceAuthorization = basicAuthorization(username, password)
  const serviceIdentity = (await readJson(fetchImpl, settings.alfrescoTarget, `${CORE}/people/-me-`, serviceAuthorization))?.entry
  if (serviceIdentity?.id !== username || serviceIdentity.enabled !== true || serviceIdentity.capabilities?.isAdmin !== false) {
    throw failure('ADMIN_GENERAL_VERIFIER_IDENTITY_INVALID', 503)
  }

  const members = await readClassicInstitutionalGroup(administratorsGroupId, path =>
    readJson(fetchImpl, settings.alfrescoTarget, path, serviceAuthorization))
  return members.has(pilotUserId)
}

export async function resolveAuthenticatedApplicationRole(settings, person, groups, fetchImpl = globalThis.fetch) {
  if (await verifyAdminGeneralIdentity(settings, person, fetchImpl)) {
    return { roleId: 'admin-general', dependency: null, functionalRole: 'administrador-general', authorizationStatus: 'active' }
  }
  const mapped = resolveRole(groups, settings.groupMappings, person?.id || null)
  const personnel = await settings.resolveManagedPersonnel?.(person, groups, mapped)
  if (personnel) return personnel
  const authority = await resolvePersistedOfficeDirector(settings, person, groups, mapped, fetchImpl)
  if (authority.overrides) return authority.identity || {
    userId: person?.id || null, dependency: null, functionalRole: null, authorizationStatus: 'incomplete',
    status: 'incomplete', roleId: null, groups,
  }
  return authority.identity || mapped
}

/**
 * New offices are not part of the static dependency map. Their Director role is
 * granted only when the persisted gdo:directorOficina, office group membership,
 * and the already configured functional Dirección group agree. Existing DTI/DSA
 * group-based roles remain the fallback while those records have no director field.
 */
export async function resolvePersistedOfficeDirector(settings, person, groups, mappedRole, fetchImpl = globalThis.fetch) {
  const catalog = officeContext()
  if (catalog && settings.adminGeneral?.documentRootId) {
    const memberships = [...catalog.registry.values()].filter(o => groups.includes(o.grupoOficina))
    const code = mappedRole?.dependency
    const record = catalog.registry.get(code)
    const denied = { overrides: true, identity: null }
    if (person?.enabled !== true || memberships.length > 1 ||
        memberships.some(o => o !== record || !o.oficinaActiva) ||
        code && !catalog.officeInboxNodeIds[code]) return denied
    if (mappedRole.authorizationStatus !== 'active') return { overrides: false, identity: null }
    if (mappedRole.functionalRole === 'direccion' && record?.directorOficina && record.directorOficina !== person.id) return denied
    if (mappedRole.functionalRole !== 'direccion' && catalog.dynamicGroups.includes(code)) {
      const unit = await settings.resolveActiveUnit?.(mappedRole)
      if (!unit) return denied
      return { overrides: true, identity: { ...mappedRole, unit } }
    }
    return { overrides: false, identity: null }
  }
  const groupSet = new Set(Array.isArray(groups) ? groups : [])
  const directionGroups = [settings.groupMappings?.functions?.direccion].flat().filter(Boolean)
  const hasDirectionGroup = directionGroups.some(group => groupSet.has(group))
  const dependencies = Object.entries(settings.groupMappings?.dependencies || {}).flatMap(([code, values]) =>
    [values].flat().filter(Boolean).map(groupId => ({ code: code.toUpperCase(), groupId })))
  const configuredFunctionGroups = Object.values(settings.groupMappings?.functions || {}).flatMap(values => [values].flat())
  const customOfficeMembership = [...groupSet].some(groupId => /^GROUP_GD_[A-Z0-9_-]+$/.test(groupId) &&
    !dependencies.some(item => item.groupId === groupId) && !configuredFunctionGroups.includes(groupId))
  const shouldRead = mappedRole?.functionalRole === 'direccion' || (customOfficeMembership && hasDirectionGroup)
  if (!shouldRead) return { overrides: false, identity: null }

  const { username, password } = settings.distributionService || {}
  const parentId = settings.adminGeneral?.officesContainerNodeId
  if (!username || !password || !parentId) return { overrides: false, identity: null }
  const authorization = basicAuthorization(username, password)
  const target = settings.alfrescoTarget
  const request = async path => readJson(fetchImpl, target, path, authorization)
  const service = (await request(`${CORE}/people/-me-`))?.entry
  if (service?.id !== username || service.enabled !== true || service.capabilities?.isAdmin !== false) {
    throw failure('OFFICE_DIRECTOR_AUTHORITY_UNAVAILABLE', 503)
  }
  const parent = (await request(`${CORE}/nodes/${encodeURIComponent(parentId)}?include=properties`))?.entry
  if (parent?.id !== parentId || parent.name !== 'Oficinas_Institucionales' || parent.nodeType !== 'cm:folder' || parent.isFolder !== true) {
    throw failure('OFFICE_DIRECTOR_AUTHORITY_UNAVAILABLE', 503)
  }
  const entries = []
  let skipCount = 0
  for (;;) {
    const query = new URLSearchParams({ include: 'properties', maxItems: '100', skipCount: String(skipCount) })
    const list = (await request(`${CORE}/nodes/${encodeURIComponent(parentId)}/children?${query}`))?.list
    if (!Array.isArray(list?.entries) || typeof list.pagination?.hasMoreItems !== 'boolean' ||
        list.pagination.skipCount !== undefined && list.pagination.skipCount !== skipCount) throw failure('OFFICE_DIRECTOR_AUTHORITY_UNAVAILABLE', 503)
    const page = list.entries.map(row => row.entry).filter(Boolean)
    entries.push(...page.filter(entry => entry.nodeType === 'gdo:oficina' && entry.parentId === parentId))
    if (!list.pagination.hasMoreItems) break
    if (!page.length || (skipCount += page.length) > 10000) throw failure('OFFICE_DIRECTOR_AUTHORITY_UNAVAILABLE', 503)
  }
  const records = entries.map(entry => ({
    code: String(entry.properties?.['gdo:codigoOficina'] || '').toUpperCase(),
    groupId: entry.properties?.['gdo:grupoOficina'],
    directorId: entry.properties?.['gdo:directorOficina'] || '',
    active: entry.properties?.['gdo:oficinaActiva'] === true,
  })).filter(office => office.code && typeof office.groupId === 'string')
  const currentOffices = records.filter(office => groupSet.has(office.groupId))
  if (currentOffices.length > 1 || currentOffices.some(office => !office.active) ||
      mappedRole?.authorizationStatus === 'ambiguous') return { overrides: true, identity: null }
  const authoritative = currentOffices.filter(office => office.directorId === person?.id)
  if (authoritative.length > 1) return { overrides: true, identity: null }
  if (!authoritative.length) {
    const mappedOffice = currentOffices.find(office => office.code === mappedRole?.dependency)
    if (mappedRole?.functionalRole === 'direccion' && mappedOffice?.directorId) return { overrides: true, identity: null }
    return { overrides: false, identity: null }
  }
  if (!hasDirectionGroup || mappedRole?.dependency !== authoritative[0].code || person?.enabled !== true) return { overrides: true, identity: null }
  const office = authoritative[0]
  const identity = { userId: person.id, dependency: office.code, functionalRole: 'direccion',
    authorizationStatus: 'active', status: 'active', roleId: `director-${office.code.toLowerCase()}`, groups }
  return { overrides: true, identity }
}

export async function revalidateAdminGeneralSession(settings, session, fetchImpl = globalThis.fetch) {
  const pilotUserId = settings?.adminGeneral?.pilotUserId
  if (!pilotUserId || session?.alfresco?.id !== pilotUserId || !session.authorization ||
      session.authorizationStatus !== 'active' || session.roleId !== 'admin-general') {
    throw failure('ADMIN_GENERAL_FORBIDDEN', 403)
  }
  const person = (await readJson(fetchImpl, settings.alfrescoTarget, `${CORE}/people/-me-`, session.authorization))?.entry
  if (person?.id !== pilotUserId || person.enabled !== true || person.capabilities?.isAdmin !== true ||
      !await verifyAdminGeneralIdentity(settings, person, fetchImpl)) {
    throw failure('ADMIN_GENERAL_FORBIDDEN', 403)
  }
  return person
}
