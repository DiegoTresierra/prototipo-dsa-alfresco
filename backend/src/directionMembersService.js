import { createHierarchyServiceClient } from './hierarchyServiceClient.js'

const fail = (code, status = 403) => { throw Object.assign(new Error(code), { code, status }) }
const officeKey = value => String(value || '').trim().toUpperCase()
const groupIdFor = dependency => `GROUP_GD_${officeKey(dependency)}_APOYO_DIRECCION`

export function createDirectionMembersService({ settings, fetchImpl = globalThis.fetch, alfrescoClient, auditRepository,
  resolveOffice, listAvailableUsers, isDirector, hasIncompatibleAssignment, writesEnabled = false } = {}) {
  const alfresco = alfrescoClient || createHierarchyServiceClient(settings, fetchImpl)
  const pending = new Set()
  const assertReady = () => {
    if (typeof writesEnabled === 'function' ? !writesEnabled() : writesEnabled !== true) fail('DIRECTION_MEMBERS_WRITES_DISABLED')
    if (!auditRepository?.createEvent || !resolveOffice || !listAvailableUsers || !isDirector) fail('DIRECTION_MEMBERS_CONFIGURATION_REQUIRED', 503)
  }
  async function context(dependency, actorId) {
    const code = officeKey(dependency)
    if (!/^[A-Z][A-Z0-9_-]{0,39}$/.test(code)) fail('DIRECTION_MEMBERS_DEPENDENCY_INVALID', 400)
    const office = await resolveOffice(code)
    if (!office || office.codigoOficina !== code || !office.oficinaActiva || !office.grupoOficina || !office.directorOficina) fail('DIRECTION_MEMBERS_OFFICE_INVALID', 409)
    if (!await isDirector(actorId, office)) fail('DIRECTION_MEMBERS_DIRECTOR_REQUIRED', 403)
    return { code, office, groupId: groupIdFor(code) }
  }
  async function ensureGroup(groupId, code) {
    try {
      const group = await alfresco.getGroupDetails(groupId)
      if (group.id !== groupId) fail('DIRECTION_MEMBERS_GROUP_INVALID', 409)
      return group
    } catch (error) {
      if (error.status !== 404) throw error
      try { return await alfresco.createGroup({ id: groupId, displayName: `Apoyo de Dirección ${code}` }) }
      catch (createError) {
        if (createError.status === 409) {
          const group = await alfresco.getGroupDetails(groupId)
          if (group.id === groupId) return group
        }
        throw createError
      }
    }
  }
  async function list(dependency, actorId) {
    const { code, groupId } = await context(dependency, actorId)
    await ensureGroup(groupId, code)
    const members = await alfresco.getGroupMembers(groupId)
    return members.map(person => ({ id: person.id, displayName: person.displayName || person.id }))
  }
  async function available(dependency, actorId) {
    const { code } = await context(dependency, actorId)
    const people = await listAvailableUsers(code)
    if (!Array.isArray(people)) fail('DIRECTION_MEMBERS_DIRECTORY_INVALID', 503)
    return people.filter(person => person?.enabled === true && person.dependency === code)
      .map(person => ({ id: person.id, displayName: person.displayName || person.id }))
  }
  async function change(action, dependency, userId, actorId, operationId) {
    assertReady()
    const { code, office, groupId } = await context(dependency, actorId)
    const affectedUserId = typeof userId === 'string' ? userId.trim() : ''
    const titularUserId = typeof office.directorOficina === 'string' ? office.directorOficina.trim() : ''
    if (!affectedUserId || !titularUserId || affectedUserId === titularUserId) fail('DIRECTION_MEMBERS_USER_INVALID', 403)
    if (typeof operationId !== 'string' || !operationId.trim()) fail('DIRECTION_MEMBERS_OPERATION_REQUIRED', 400)
    userId = affectedUserId
    const lockKey = `${code}:${userId}`
    if (pending.has(lockKey)) fail('DIRECTION_MEMBERS_OPERATION_PENDING', 409)
    pending.add(lockKey)
    try {
      const group = await ensureGroup(groupId, code)
      const [members, available] = await Promise.all([alfresco.getGroupMembers(groupId), listAvailableUsers(code)])
      const existing = members.some(person => person.id === userId)
      if (action === 'ADD') {
        const candidate = available.find(person => person.id === userId)
        if (!candidate || candidate.enabled !== true || candidate.dependency !== code || await hasIncompatibleAssignment?.(userId, code)) fail('DIRECTION_MEMBERS_CANDIDATE_INVALID', 409)
        if (existing) fail('DIRECTION_MEMBERS_DUPLICATE', 409)
      } else if (!existing) fail('DIRECTION_MEMBERS_NOT_FOUND', 404)
      const eventAction = action === 'ADD' ? 'INTEGRANTE_DIRECCION_INCORPORADO' : 'INTEGRANTE_DIRECCION_RETIRADO'
      const common = { operationId, dependency: code, actorId, userId, beforeData: { kind: 'integrante-direccion', member: existing, groupId }, afterData: { kind: 'integrante-direccion', member: action === 'ADD', groupId } }
      await auditRepository.createEvent({ ...common, phase: 'INICIADA', action: eventAction })
      try {
        if (action === 'ADD') await alfresco.addGroupMember(group.id, userId)
        else await alfresco.removeGroupMember(group.id, userId)
        const verified = (await alfresco.getGroupMembers(group.id)).some(person => person.id === userId)
        if (verified !== (action === 'ADD')) fail('DIRECTION_MEMBERS_OUTCOME_UNVERIFIED', 502)
        await auditRepository.createEvent({ ...common, phase: 'COMPLETADA', action: eventAction })
        return { dependency: code, groupId, userId, action }
      } catch (error) {
        try { await auditRepository.createEvent({ ...common, phase: 'PARCIAL', action: eventAction, errorCode: error.code || 'DIRECTION_MEMBERS_OPERATION_FAILED' }) } catch { /* operation remains explicitly uncertain */ }
        throw Object.assign(error, { partialCommit: true, operationId })
      }
    } finally { pending.delete(lockKey) }
  }
  return { groupIdFor, list, available, add: (dependency, userId, actorId, operationId) => change('ADD', dependency, userId, actorId, operationId),
    remove: (dependency, userId, actorId, operationId) => change('REMOVE', dependency, userId, actorId, operationId) }
}
