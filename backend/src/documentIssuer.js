import { officeCode } from './officeScope.js'
const fail = code => { throw Object.assign(new Error(code), { status: 503 }) }
const code = value => typeof value === 'string' && /^[A-Z][A-Z0-9]*(?:[-_][A-Z0-9]+)*$/.test(value)

function initials(person) {
  const words = [person?.firstName, person?.lastName].filter(value => typeof value === 'string').join(' ')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean)
  return words.length ? words.map(word => word[0]).join('') : ''
}

function groupIds(value) {
  return (Array.isArray(value) ? value : [value]).filter(id => typeof id === 'string' && /^GROUP_[A-Za-z0-9_-]+$/.test(id))
}

async function groupMembers(get, groupId, memberType) {
  let skip = 0, total
  const result = []
  for (;;) {
    const query = new URLSearchParams({ where: `(memberType='${memberType}')`, maxItems: '100', skipCount: String(skip) })
    const list = (await get(`/groups/${encodeURIComponent(groupId)}/members?${query}`))?.list
    const page = list?.pagination
    if (!Array.isArray(list?.entries) || list.entries.length > 100 || page?.skipCount !== skip ||
        page.count !== list.entries.length || !Number.isSafeInteger(page.totalItems) || page.totalItems < 0 ||
        typeof page.hasMoreItems !== 'boolean' || total !== undefined && total !== page.totalItems ||
        list.entries.some(item => typeof item?.entry?.id !== 'string' || !item.entry.id)) fail('DOCUMENT_ISSUER_DIRECTORY_INVALID')
    total = page.totalItems
    result.push(...list.entries.map(item => item.entry))
    skip += list.entries.length
    if (skip > total || page.hasMoreItems !== (skip < total) || page.hasMoreItems && !list.entries.length) {
      fail('DOCUMENT_ISSUER_DIRECTORY_INVALID')
    }
    if (!page.hasMoreItems) return result
  }
}

async function groupTree(get, groupId, ancestors = new Set()) {
  if (ancestors.has(groupId)) fail('DOCUMENT_ISSUER_DIRECTORY_INVALID')
  const path = new Set(ancestors)
  path.add(groupId)
  const [people, groups] = await Promise.all([
    groupMembers(get, groupId, 'PERSON'),
    groupMembers(get, groupId, 'GROUP'),
  ])
  const allPeople = new Set(people.map(person => person.id))
  const allGroups = new Set([groupId])
  for (const child of groups) {
    const nested = await groupTree(get, child.id, path)
    nested.people.forEach(id => allPeople.add(id))
    nested.groups.forEach(id => allGroups.add(id))
  }
  return { people: allPeople, groups: allGroups }
}

async function personInitials(get, personId, actor) {
  const person = personId === actor.id ? actor : (await get(`/people/${encodeURIComponent(personId)}`))?.entry
  if (!person || person.id !== personId) fail('DOCUMENT_ISSUER_DIRECTORY_INVALID')
  const value = initials(person)
  if (!value) fail('DOCUMENT_ISSUER_SIGNATORY_CODE_REQUIRED')
  return value
}

export async function resolveDocumentIssuer(settings, identity, get, options = {}) {
  const hasOrganizationalAssignments = settings.documentIssuerAssignments != null || Boolean(settings.resolveActiveUnit)
  if (options.organizational === true || options.organizational !== false && hasOrganizationalAssignments && identity?.functionalRole !== 'direccion') {
    return resolveOrganizationalIssuer(settings, identity, get)
  }
  const dependency = String(identity?.dependency || '').toUpperCase()
  if (!officeCode(dependency)) fail('DOCUMENT_ISSUER_ROLE_NOT_ALLOWED')
  if (identity.functionalRole === 'direccion') return { code: dependency, dependency, unitId: null }
  if (!['jefe-unidad', 'especialista'].includes(identity.functionalRole)) fail('DOCUMENT_ISSUER_ROLE_NOT_ALLOWED')
  if (typeof get !== 'function' || typeof identity.person?.id !== 'string' || !Array.isArray(identity.groups)) {
    fail('DOCUMENT_ISSUER_DIRECTORY_REQUIRED')
  }

  const unitPrefix = `GROUP_GD_${dependency}_U_`
  const unitIds = identity.groups.filter(id => typeof id === 'string' && id.startsWith(unitPrefix))
  if (unitIds.length !== 1) fail('DOCUMENT_ISSUER_MEMBERSHIP_NOT_VERIFIED')
  const unitGroupId = unitIds[0]
  const unitCode = unitGroupId.slice(unitPrefix.length)
  if (!code(unitCode) || /^TEST(?:[-_]|$)/i.test(unitCode)) fail('DOCUMENT_ISSUER_UNIT_NOT_VERIFIED')

  const dependencyGroups = groupIds(settings.groupMappings?.dependencies?.[dependency])
  if (!dependencyGroups.length) fail('DOCUMENT_ISSUER_DIRECTORY_REQUIRED')
  const unitGroup = (await get(`/groups/${encodeURIComponent(unitGroupId)}`))?.entry
  if (unitGroup?.id !== unitGroupId) fail('DOCUMENT_ISSUER_DIRECTORY_INVALID')

  const dependencyTrees = await Promise.all(dependencyGroups.map(id => groupTree(get, id)))
  if (!dependencyTrees.some(tree => tree.groups.has(unitGroupId))) fail('DOCUMENT_ISSUER_UNIT_NOT_VERIFIED')
  const unitTree = await groupTree(get, unitGroupId)
  if (!unitTree.people.has(identity.person.id)) fail('DOCUMENT_ISSUER_MEMBERSHIP_NOT_VERIFIED')

  const configuredRoleGroups = groupIds(settings.groupMappings?.functions?.[identity.functionalRole])
  if (!configuredRoleGroups.length) fail('DOCUMENT_ISSUER_DIRECTORY_REQUIRED')
  const roleTrees = await Promise.all(configuredRoleGroups.map(id => groupTree(get, id)))
  const roleMembers = new Set(roleTrees.flatMap(tree => [...tree.people]))
  if (!roleMembers.has(identity.person.id)) fail('DOCUMENT_ISSUER_MEMBERSHIP_NOT_VERIFIED')

  const individualRoleGroups = [
    ...groupIds(settings.groupMappings?.functions?.['jefe-unidad']),
    ...groupIds(settings.groupMappings?.functions?.especialista),
  ]
  const individualTrees = await Promise.all([...new Set(individualRoleGroups)].map(id => groupTree(get, id)))
  const individualMembers = new Set(individualTrees.flatMap(tree => [...tree.people]).filter(id => unitTree.people.has(id)))
  const signatory = await personInitials(get, identity.person.id, identity.person)
  for (const personId of individualMembers) {
    if (personId !== identity.person.id && await personInitials(get, personId, identity.person) === signatory) {
      fail('DOCUMENT_ISSUER_SIGNATORY_CODE_CONFLICT')
    }
  }
  const documentCode = `${dependency}-${unitCode}-${signatory}`
  if (!code(documentCode)) fail('DOCUMENT_ISSUER_CODE_CONFLICT')
  return { code: documentCode, dependency, unitId: unitGroupId }
}

async function resolveOrganizationalIssuer(settings, identity, get) {
  const dependency = String(identity?.dependency || '').toUpperCase()
  const personId = identity?.person?.id
  if (!officeCode(dependency) || !['jefe-unidad', 'especialista'].includes(identity?.functionalRole) ||
      typeof personId !== 'string' || typeof get !== 'function') fail('DOCUMENT_ISSUER_DIRECTORY_REQUIRED')
  const explicit = settings.documentIssuerAssignments?.[personId]
  const unitAssignment = identity.unit || await settings.resolveActiveUnit?.(identity)
  if (settings.resolveActiveUnit && (!unitAssignment || explicit && explicit.unitId !== unitAssignment.id)) {
    fail('DOCUMENT_ISSUER_MEMBERSHIP_NOT_VERIFIED')
  }
  const configured = explicit || (unitAssignment && { unitId: unitAssignment.id })
  if (!configured?.unitId || !/^[a-f0-9-]{36}$/i.test(configured.unitId)) fail('DOCUMENT_ISSUER_CONFIGURATION_REQUIRED')
  if (explicit && identity.functionalRole === 'especialista' && !code(configured.signatoryCode)) fail('DOCUMENT_ISSUER_CODE_CONFLICT')
  const duplicateSignatory = Object.entries(settings.documentIssuerAssignments || {}).some(([otherId, other]) =>
    otherId !== personId && other?.unitId === configured.unitId &&
    String(other.signatoryCode || '').toUpperCase() === String(configured.signatoryCode || '').toUpperCase())
  if (explicit && duplicateSignatory) fail('DOCUMENT_ISSUER_CODE_CONFLICT')
  const unit = (await get(`/nodes/${encodeURIComponent(configured.unitId)}?include=properties`))?.entry
  const properties = unit?.properties || {}
  const unitCode = String(properties['gdo:codigoUnidad'] || '').trim().toUpperCase()
  if (unit?.id !== configured.unitId || unit.nodeType !== 'gdo:unidad' || properties['gdo:estadoUnidad'] !== 'ACTIVA' ||
      String(properties['gdo:codigoDependencia'] || '').toUpperCase() !== dependency || !code(unitCode)) {
    fail('DOCUMENT_ISSUER_UNIT_NOT_VERIFIED')
  }
  let skipCount = 0, total, actorAssignments = 0, activeHeads = 0
  for (;;) {
    const list = (await get(`/nodes/${encodeURIComponent(unit.id)}/children?include=properties&maxItems=100&skipCount=${skipCount}`))?.list
    const page = list?.pagination
    if (!Array.isArray(list?.entries) || page?.skipCount !== skipCount || page.count !== list.entries.length ||
        !Number.isSafeInteger(page.totalItems) || page.totalItems < 0 || typeof page.hasMoreItems !== 'boolean' ||
        total !== undefined && total !== page.totalItems) fail('DOCUMENT_ISSUER_UNIT_NOT_VERIFIED')
    total = page.totalItems
    for (const { entry } of list.entries) {
      const assignment = entry?.properties
      if (entry?.nodeType !== 'gdo:asignacion' || assignment?.['gdo:estadoAsignacion'] !== 'ACTIVA') continue
      if (assignment['gdo:rolAsignacion'] === 'jefe-unidad') activeHeads++
      if (assignment['gdo:idUsuario'] === personId && assignment['gdo:idUnidad'] === unit.id &&
          assignment['gdo:rolAsignacion'] === identity.functionalRole &&
          String(assignment['gdo:dependenciaAsignacion'] || '').toUpperCase() === dependency) actorAssignments++
    }
    skipCount += list.entries.length
    if (skipCount > total || page.hasMoreItems !== (skipCount < total) || page.hasMoreItems && !list.entries.length) {
      fail('DOCUMENT_ISSUER_UNIT_NOT_VERIFIED')
    }
    if (!page.hasMoreItems) break
  }
  if (actorAssignments !== 1 || identity.functionalRole === 'jefe-unidad' && activeHeads !== 1) {
    fail('DOCUMENT_ISSUER_MEMBERSHIP_NOT_VERIFIED')
  }
  const suffix = unitCode.startsWith(`${dependency}-`) ? unitCode.slice(dependency.length + 1) : unitCode
  if (!code(suffix)) fail('DOCUMENT_ISSUER_CODE_CONFLICT')
  const baseCode = `${dependency}-${suffix}`
  if (!explicit) return { code: 'gd_' + dependency.toLowerCase() + '_u_' + suffix,
    legacyCode: baseCode, dependency, unitId: unit.id, unitCode: suffix }
  const expectedLegacyCode = identity.functionalRole === 'especialista'
    ? `${baseCode}-${String(configured.signatoryCode || '').toUpperCase()}` : baseCode
  if (configured.documentCode !== expectedLegacyCode || identity.functionalRole === 'especialista' && !code(configured.signatoryCode)) {
    fail('DOCUMENT_ISSUER_CODE_CONFLICT')
  }
  return { code: `gd_${dependency.toLowerCase()}_u_${suffix}`, legacyCode: configured.documentCode,
    dependency, unitId: unit.id, unitCode: suffix }
}

export async function resolveDocumentIssuerWithService(settings, identity, fetchImpl = globalThis.fetch) {
  if (identity?.functionalRole === 'direccion') return resolveDocumentIssuer(settings, identity, async () => null)
  // Organizational assignments live in GDO, whose reader has independent ACLs.
  const service = settings.documentIssuerAssignments != null || settings.resolveActiveUnit ? settings.hierarchyService : settings.distributionService
  if (!service?.username || !service.password) fail('DOCUMENT_ISSUER_DIRECTORY_REQUIRED')
  const authorization = `Basic ${Buffer.from(`${service.username}:${service.password}`).toString('base64')}`
  const get = async path => {
    let response
    try {
      response = await fetchImpl(settings.alfrescoTarget + '/alfresco/api/-default-/public/alfresco/versions/1' + path, {
        method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { Accept: 'application/json', Authorization: authorization },
      })
    } catch { fail('DOCUMENT_ISSUER_DIRECTORY_UNAVAILABLE') }
    if (!response.ok) fail(response.status === 401 || response.status === 403
      ? 'DOCUMENT_ISSUER_DIRECTORY_ACCESS_DENIED'
      : 'DOCUMENT_ISSUER_DIRECTORY_UNAVAILABLE')
    try { return await response.json() } catch { fail('DOCUMENT_ISSUER_DIRECTORY_INVALID') }
  }
  const serviceIdentity = (await get('/people/-me-'))?.entry
  if (serviceIdentity?.id !== service.username || serviceIdentity.enabled !== true ||
      serviceIdentity.capabilities?.isAdmin !== false || ['admin', 'administrator'].includes(service.username.toLowerCase())) {
    fail('DOCUMENT_ISSUER_DIRECTORY_IDENTITY_REJECTED')
  }
  return resolveDocumentIssuer(settings, identity, get)
}
