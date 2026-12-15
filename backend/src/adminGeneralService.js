import { institutionalMode, institutionalTargetApproved } from './institutionalPolicy.js'
import { distributionReader, resolveOfficeFolders, verifyOfficeDirector } from './officeResources.js'
import { validAcronym } from './officeScope.js'
import { createHash, randomUUID } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { mapConcurrent } from './mapConcurrent.js'

const CORE = '/alfresco/api/-default-/public/alfresco/versions/1'
const OFFICE_TYPE = 'gdo:oficina'
const AUDIT_TYPE = 'gdo:eventoAdministrativo'
const officeFields = ['codigoOficina', 'siglaOficina', 'nombreOficina', 'descripcionOficina', 'grupoOficina', 'directorOficina', 'oficinaActiva']
const pendingParticipantWrites = new Set()
const pendingLocalUsers = new Set()
const pendingDirectorWrites = new Set()
const localUserAction = 'CREAR_USUARIO_LOCAL'
const unassignedOffice = 'SIN_DEPENDENCIA'
const requiredOfficeFields = ['codigoOficina', 'siglaOficina', 'nombreOficina', 'grupoOficina', 'oficinaActiva']
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i

function fail(code, status = 502) { throw Object.assign(new Error(code), { code, status }) }
function text(value, max, code) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max || /[<>\u0000-\u001f]/.test(value)) fail(code, 400)
  return value.trim()
}
function optional(value, max, code) {
  if (value === undefined || value === null || value === '') return undefined
  return text(value, max, code)
}
function operationKey(input) {
  const value = text(input, 100, 'ADMIN_GENERAL_OPERATION_ID_INVALID')
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(value)) fail('ADMIN_GENERAL_OPERATION_ID_INVALID', 400)
  return value
}
function mapOffice(entry, parentId) {
  if (entry?.nodeType !== OFFICE_TYPE || entry.parentId !== parentId || !entry.id) fail('ADMIN_GENERAL_OFFICE_INVALID', 502)
  const p = entry.properties || {}
  const office = Object.fromEntries(officeFields.map(key => [key, p[`gdo:${key}`]]))
  if (requiredOfficeFields.some(key => office[key] === undefined) || typeof office.oficinaActiva !== 'boolean') fail('ADMIN_GENERAL_OFFICE_PROPERTIES_INVALID', 502)
  return { id: entry.id, name: entry.name, registeredAt: entry.createdAt || null, ...office, allowableOperations: entry.allowableOperations || [] }
}

export function createAdminGeneralService({ settings, authorization, fetchImpl = globalThis.fetch, writesReady = false,
  readAssignments, readUnits, readDispatches, provisioningReady = false }) {
  const cfg = settings.adminGeneral || {}
  const officesParentId = cfg.officesContainerNodeId
  const auditParentId = cfg.auditContainerNodeId
  if (!uuid.test(officesParentId || '') || !uuid.test(auditParentId || '') || officesParentId.toLowerCase() === auditParentId.toLowerCase()) fail('ADMIN_GENERAL_CONTAINERS_REQUIRED', 503)
  if (typeof authorization !== 'string' || !/^(Basic|Bearer)\s+\S+/.test(authorization)) fail('ADMIN_GENERAL_FORBIDDEN', 403)
  function assertWritable() {
    if (writesReady !== true) fail('ADMIN_GENERAL_WRITES_NOT_READY', 503)
  }

  async function request(path, { method = 'GET', body, requestAuthorization = authorization } = {}) {
    let response
    try {
      response = await fetchImpl(`${settings.alfrescoTarget}${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(15_000),
        headers: { Accept: 'application/json', Authorization: requestAuthorization, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
    } catch { fail('ADMIN_GENERAL_ALFRESCO_UNAVAILABLE', 503) }
    if (!response.ok) fail(response.status === 401 || response.status === 403 ? 'ADMIN_GENERAL_ALFRESCO_FORBIDDEN' : 'ADMIN_GENERAL_ALFRESCO_REQUEST_FAILED', response.status >= 500 ? 503 : response.status)
    if (response.status === 204) return null
    try { return await response.json() } catch { fail('ADMIN_GENERAL_ALFRESCO_INVALID_RESPONSE', 502) }
  }
  async function getNode(id) {
    const payload = await request(`${CORE}/nodes/${encodeURIComponent(id)}?include=properties,permissions,allowableOperations,path`)
    if (payload?.entry?.id !== id) fail('ADMIN_GENERAL_NODE_INVALID', 502)
    return payload.entry
  }
  async function children(parentId, requestAuthorization = authorization) {
    const result = []
    let skipCount = 0
    for (;;) {
      const query = new URLSearchParams({ include: 'properties,allowableOperations', maxItems: '100', skipCount: String(skipCount) })
      const list = (await request(`${CORE}/nodes/${encodeURIComponent(parentId)}/children?${query}`, { requestAuthorization }))?.list
      if (!Array.isArray(list?.entries) || typeof list.pagination?.hasMoreItems !== 'boolean' ||
          list.pagination.skipCount !== undefined && list.pagination.skipCount !== skipCount) fail('ADMIN_GENERAL_CHILDREN_INVALID', 502)
      const page = list.entries.map(row => row?.entry).filter(Boolean)
      result.push(...page)
      if (!list.pagination.hasMoreItems) return result
      if (!page.length || (skipCount += page.length) > 10000) fail('ADMIN_GENERAL_PAGINATION_INVALID', 502)
    }
  }
  async function assertContainer(id, expectedName) {
    const node = await getNode(id)
    if (node.name !== expectedName || node.nodeType !== 'cm:folder' || node.isFolder !== true) fail('ADMIN_GENERAL_CONTAINER_MISMATCH', 409)
    return node
  }
  async function capabilities() {
    const offices = await assertContainer(officesParentId, 'Oficinas_Institucionales')
    const audit = await assertContainer(auditParentId, 'Auditoria_Administrativa')
    await verifyModels()
    const ready = writesReady === true
    const directionGroups = [cfg.groupMappings?.functions?.direccion ?? settings.groupMappings?.functions?.direccion].flat().filter(Boolean)
    let directorGroupReady = directionGroups.length === 1 && /^GROUP_[A-Za-z0-9_-]+$/.test(directionGroups[0])
    if (directorGroupReady) {
      try {
        const group = (await request(`${CORE}/groups/${encodeURIComponent(directionGroups[0])}?include=zones,parentIds`))?.entry
        directorGroupReady = group?.id === directionGroups[0] && Array.isArray(await groupMembers(directionGroups[0]))
      } catch { directorGroupReady = false }
    }
    const directorRegistryReady = directorGroupReady && await officeDirectorRegistryReadable()
    return {
      officesRead: true, usersRead: true, auditRead: true,
      officeContainerCreateAllowed: offices.allowableOperations?.includes('create') === true,
      auditAppendAllowed: audit.allowableOperations?.includes('create') === true,
      pilotLeaseReady: ready,
      institutionalAccounts: institutionalMode(settings),
      officeCreate: ready && (!cfg.documentRootId || provisioningReady) && offices.allowableOperations?.includes('create') === true && audit.allowableOperations?.includes('create') === true && directorRegistryReady,
      linkExistingOffices: ready && offices.allowableOperations?.includes('create') === true && audit.allowableOperations?.includes('create') === true,
      officeEdit: ready && audit.allowableOperations?.includes('create') === true,
      officeActivate: ready && provisioningReady,
      membershipManage: ready && Boolean(cfg.documentRootId),
      officeRetire: ready && audit.allowableOperations?.includes('create') === true,
      directorAssign: ready && offices.allowableOperations?.includes('create') === true &&
        audit.allowableOperations?.includes('create') === true && directorRegistryReady,
      auditAppend: ready && audit.allowableOperations?.includes('create') === true,
      writeBlockReason: ready ? null : 'ADMIN_GENERAL_PILOT_NOT_READY',
    }
  }

  async function officeDirectorRegistryReadable() {
    const { username, password } = settings.distributionService || {}
    if (!username || !password) return false
    const requestAuthorization = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`
    try {
      const identity = (await request(`${CORE}/people/-me-`, { requestAuthorization }))?.entry
      if (identity?.id !== username || identity.enabled !== true || identity.capabilities?.isAdmin !== false) return false
      const container = (await request(`${CORE}/nodes/${encodeURIComponent(officesParentId)}?include=properties`, { requestAuthorization }))?.entry
      if (container?.id !== officesParentId || container.name !== 'Oficinas_Institucionales' ||
          container.nodeType !== 'cm:folder' || container.isFolder !== true) return false
      await children(officesParentId, requestAuthorization)
      return true
    } catch { return false }
  }
  async function verifyModels() {
    for (const [name, required] of [['gdo_oficina', officeFields], ['gdo_eventoAdministrativo', [
      'accionAdministrativa', 'usuarioResponsable', 'oficinaAfectada', 'usuarioAfectado',
      'fechaOperacion', 'valorAnterior', 'valorNuevo', 'resultadoOperacion', 'detalleOperacion',
    ]]]) {
      const payload = await request(`/alfresco/service/api/classes/${name}`)
      const source = payload?.properties
      const names = new Set((Array.isArray(source) ? source.map(x => x?.name) : source && typeof source === 'object' ? Object.keys(source) : [])
        .filter(name => typeof name === 'string').map(name => name.split(':').at(-1)))
      if (required.some(key => !names.has(key))) fail('ADMIN_GENERAL_MODEL_INCOMPLETE', 503)
    }
  }
  async function listOffices() {
    await assertContainer(officesParentId, 'Oficinas_Institucionales')
    await verifyModels()
    const entries = await children(officesParentId)
    const offices = entries.filter(entry => entry.nodeType === OFFICE_TYPE).map(entry => mapOffice(entry, officesParentId))
    const codes = new Set()
    const acronyms = new Set()
    const directorIds = new Set()
    for (const office of offices) {
      const code = office.codigoOficina.toUpperCase()
      const acronym = office.siglaOficina.toUpperCase()
      if (codes.has(code) || acronyms.has(acronym)) fail('ADMIN_GENERAL_OFFICE_DUPLICATE', 409)
      codes.add(code); acronyms.add(acronym)
      if (office.directorOficina) {
        if (directorIds.has(office.directorOficina)) fail('ADMIN_GENERAL_DIRECTOR_DUPLICATE', 409)
        directorIds.add(office.directorOficina)
      }
    }
    return Promise.all(offices.map(async office => {
      if (!office.directorOficina) return office
      try {
        const person = await getPerson(office.directorOficina)
        return person ? { ...office, directorDisplayName: personSummary(person).name } : office
      } catch { return office }
    }))
  }
  async function appendAudit({ operationId, phase, action, officeCode, actorId, affectedUser = '', before = '', after = '', result, detail = '', existingOnly = false }) {
    const container = await assertContainer(auditParentId, 'Auditoria_Administrativa')
    if (!container.allowableOperations?.includes('create')) fail('ADMIN_GENERAL_AUDIT_CREATE_FORBIDDEN', 403)
    const digest = createHash('sha256').update(`${operationId}:${phase}`).digest('hex')
    const name = `GDA_${digest}`
    const matches = (await children(auditParentId)).filter(entry => entry.name === name)
    if (matches.length > 1) fail('ADMIN_GENERAL_AUDIT_DUPLICATE', 409)
    const payload = {
      name, nodeType: AUDIT_TYPE,
      properties: {
        'gdo:accionAdministrativa': `${action}:${phase}`,
        'gdo:usuarioResponsable': actorId,
        'gdo:oficinaAfectada': officeCode,
        'gdo:fechaOperacion': new Date().toISOString(),
        'gdo:resultadoOperacion': result,
        'gdo:detalleOperacion': JSON.stringify({ operationId, phase, detail }),
        ...(affectedUser ? { 'gdo:usuarioAfectado': affectedUser } : {}),
        ...(before ? { 'gdo:valorAnterior': before } : {}),
        ...(after ? { 'gdo:valorNuevo': after } : {}),
      },
    }
    if (matches.length === 1) {
      const existing = matches[0]
      if (existing.nodeType !== AUDIT_TYPE || existing.parentId !== auditParentId ||
          Object.entries(payload.properties).some(([key, value]) => key !== 'gdo:fechaOperacion' && existing.properties?.[key] !== value)) {
        fail('ADMIN_GENERAL_AUDIT_OPERATION_CONFLICT', 409)
      }
      return existing
    }
    if (existingOnly) return null
    const response = await request(`${CORE}/nodes/${encodeURIComponent(auditParentId)}/children?autoRename=false`, { method: 'POST', body: payload })
    if (!response?.entry?.id || response.entry.nodeType !== AUDIT_TYPE || response.entry.parentId !== auditParentId) fail('ADMIN_GENERAL_AUDIT_OUTCOME_UNKNOWN', 502)
    return response.entry
  }
  async function provisionOffice(code, input, actorId) {
    assertWritable()
    if (!provisioningReady || !cfg.documentRootId || settings.dispatchPilot?.writeProfile !== 'continuous-emission') {
      fail('ADMIN_GENERAL_PROVISIONING_NOT_READY', 503)
    }
    const office = await resolveOffice(code)
    if (!office.id || !office.directorOficina || !validAcronym(code) || office.codigoOficina !== code ||
        settings.legacyOfficeCodes?.includes(code) || !office.allowableOperations.includes('update') ||
        !await managedGroup(office, await memberEntries(office))) fail('ADMIN_GENERAL_OFFICE_NOT_OPERATIONAL', 409)
    const get = distributionReader(settings, fetchImpl)
    get.registryGroups = (await listOffices()).map(o => o.grupoOficina)
    await verifyOfficeDirector(settings, office, get)
    const audit = { operationId: operationKey(input.operationId), actorId, officeCode: code,
      action: 'ACTIVAR_OFICINA', after: JSON.stringify({ codigoOficina: code, oficinaActiva: true, id: office.id }) }
    await appendAudit({ ...audit, phase: 'INICIADA', result: 'INICIADA' })
    try {
      const admin = (path, options) => request(CORE + path, options)
      if (!office.oficinaActiva) await resolveOfficeFolders(settings, office, admin, admin)
      const folders = await resolveOfficeFolders(settings, office, get)
      if (Object.values(folders).some(id => settings.documentWriteAcceptance?.readOnlyDocumentIds.has(id) ||
          Object.entries(settings.officeInboxNodeIds).some(([key, dirs]) => key !== code && Object.values(dirs).includes(id)))) {
        fail('ADMIN_GENERAL_OFFICE_FOLDER_INVALID', 409)
      }
      await appendAudit({ ...audit, phase: 'RECURSOS_VERIFICADOS', result: 'RECURSOS_VERIFICADOS', detail: JSON.stringify(Object.entries(folders).sort()) })
      const current = mapOffice(await getNode(office.id), officesParentId)
      if (officeFields.some(key => current[key] !== office[key])) fail('ADMIN_GENERAL_OFFICE_CHANGED', 409)
      if (!current.oficinaActiva) await request(CORE + '/nodes/' + office.id, { method: 'PUT', body: { properties: { 'gdo:oficinaActiva': true } } })
      const verified = mapOffice((await get('/nodes/' + office.id + '?include=properties')).entry, officesParentId)
      if (!verified.oficinaActiva || verified.directorOficina !== office.directorOficina ||
          verified.grupoOficina !== office.grupoOficina) fail('ADMIN_GENERAL_OFFICE_OUTCOME_UNKNOWN')
      await appendAudit({ ...audit, phase: 'COMPLETADA', result: 'COMPLETADA' })
      return verified
    } catch (error) {
      try { await appendAudit({ ...audit, phase: 'PARCIAL', result: 'REVISION_REQUERIDA' }) } catch { /* preserve uncertainty */ }
      throw error
    }
  }

  async function createOffice(input, actorId, options = {}) {
    if (options.existingOfficeLink || !cfg.documentRootId) return registerOffice(input, actorId, options)
    assertWritable()
    if (!provisioningReady) fail('ADMIN_GENERAL_PROVISIONING_NOT_READY', 503)
    const operationId = operationKey(input?.operationId)
    const validated = validateNewOffice(input)
    if (!validated.directorOficina) fail('ADMIN_GENERAL_OFFICE_DIRECTOR_REQUIRED', 400)
    const existing = await listOffices()
    if (existing.some(other => other.codigoOficina !== validated.codigoOficina &&
        other.nombreOficina.trim().toUpperCase() === validated.nombreOficina.toUpperCase())) fail('ADMIN_GENERAL_OFFICE_DUPLICATE', 409)
    if (!existing.some(other => other.codigoOficina === validated.codigoOficina)) {
      await validateDirectorCandidate(validated.directorOficina, validated.codigoOficina, { creating: true, offices: existing })
    }
    const office = await registerOffice(input, actorId)
    return provisionOffice(office.codigoOficina, { operationId: 'ACT_' + directorOperationKey(operationId) }, actorId)
  }

  async function registerOffice(input, actorId, { existingOfficeLink = false } = {}) {
    assertWritable()
    const office = existingOfficeLink ? validateOffice(input) : validateNewOffice(input)
    if (!existingOfficeLink && !office.directorOficina) fail('ADMIN_GENERAL_OFFICE_DIRECTOR_REQUIRED', 400)
    const code = office.codigoOficina.toUpperCase()
    if (existingOfficeLink) {
      if (!['DSA', 'DTI'].includes(code) || office.oficinaActiva !== true || !settings.officeInboxNodeIds?.[code]) fail('ADMIN_GENERAL_EXISTING_OFFICE_LINK_NOT_ALLOWED', 403)
      await verifyConfiguredOfficeReadiness(code)
    } else {
      if (office.oficinaActiva) fail('ADMIN_GENERAL_OPERATIONAL_READINESS_REQUIRED', 409)
      if (['DSA', 'DTI'].includes(code) || (settings.legacyOfficeCodes || Object.keys(settings.officeInboxNodeIds || {})).includes(code)) fail('ADMIN_GENERAL_EXISTING_OFFICE_LINK_REQUIRED', 409)
    }
    const operationId = operationKey(input.operationId || randomUUID())
    const action = existingOfficeLink ? 'VINCULAR_OFICINA_EXISTENTE' : 'CREAR_OFICINA'
    const audit = { operationId, action, officeCode: code, actorId, after: JSON.stringify(office) }
    const intent = { ...audit, phase: 'INICIADA', result: 'INICIADA' }
    const offices = await listOffices()
    const sameCode = offices.find(item => item.codigoOficina.toUpperCase() === code)
    if (cfg.documentRootId && !existingOfficeLink && sameCode &&
        officeFields.every(key => key === 'oficinaActiva' || sameCode[key] === office[key]) &&
        await appendAudit({ ...intent, existingOnly: true })) {
      await appendAudit({ ...audit, phase: 'COMPLETADA', result: 'COMPLETADA' })
      await appendAudit({ operationId: directorOperationKey(operationId), phase: 'COMPLETADA', action: 'DESIGNAR_DIRECTOR',
        officeCode: code, actorId, affectedUser: office.directorOficina, after: JSON.stringify({ officeCode: code, directorId: office.directorOficina }), result: 'COMPLETADA' })
      return sameCode
    }
    const sameRecord = sameCode && officeFields.every(key => sameCode[key] === office[key])
    if (existingOfficeLink && sameRecord) return sameCode
    if ((sameCode && !sameRecord) || offices.some(item => item !== sameCode &&
        item.siglaOficina.toUpperCase() === office.siglaOficina.toUpperCase())) fail('ADMIN_GENERAL_OFFICE_DUPLICATE', 409)
    if (offices.some(item => item !== sameCode && item.grupoOficina === office.grupoOficina)) fail('ADMIN_GENERAL_GROUP_ALREADY_LINKED', 409)

    const groupId = office.grupoOficina
    const groupPath = CORE + '/groups/' + encodeURIComponent(groupId)
    const groupQuery = '?include=zones,parentIds'
    const group = await request(groupPath + groupQuery).then(payload => {
      if (payload?.entry?.id !== groupId) fail('ADMIN_GENERAL_GROUP_INVALID', 400)
      return payload.entry
    }).catch(error => {
      if (!existingOfficeLink && error.status === 404) return null
      throw error
    })
    const owners = Object.entries(settings.groupMappings?.dependencies || {})
      .filter(([, value]) => [value].flat().includes(groupId))
    const approved = owners.length === 1 && owners[0][0].toUpperCase() === code
    const functionalGroups = Object.values(settings.groupMappings?.functions || {}).flat()
    const officeGroups = Object.entries(settings.officeGroupIds || {})
    if (!existingOfficeLink && (functionalGroups.includes(groupId) ||
        officeGroups.some(([officeCode, id]) => id === groupId && officeCode.toUpperCase() !== code))) {
      fail('ADMIN_GENERAL_GROUP_NOT_APPROVED_FOR_LINKING', 403)
    }
    if (owners.length && !approved) fail('ADMIN_GENERAL_GROUP_NOT_APPROVED_FOR_LINKING', 403)

    const container = await assertContainer(officesParentId, 'Oficinas_Institucionales')
    if (!sameCode && !container.allowableOperations?.includes('create')) fail('ADMIN_GENERAL_OFFICE_CREATE_FORBIDDEN', 403)
    // A marker derived from the journaled operation distinguishes a lost create response from a pre-existing group.
    const marker = createHash('sha256').update(JSON.stringify([operationId, actorId, groupId])).digest('hex')
    const displayName = groupId.slice('GROUP_'.length) + ' [UAC:' + marker + ']'
    const ownsGroup = entry => entry?.id === groupId && entry.displayName === displayName &&
      Array.isArray(entry.zones) && entry.zones.includes('AUTH.ALF') && entry.zones.includes('APP.DEFAULT') &&
      entry.zones.every(zone => ['AUTH.ALF', 'APP.DEFAULT'].includes(zone)) &&
      Array.isArray(entry.parentIds) && entry.parentIds.length === 0
    const priorIntent = (sameCode || group?.displayName === displayName)
      ? await appendAudit({ ...intent, existingOnly: true })
      : null
    if (sameCode && !priorIntent) fail('ADMIN_GENERAL_OFFICE_DUPLICATE', 409)
    const managed = priorIntent && ownsGroup(group)
    if (group?.displayName === displayName && !managed) fail('ADMIN_GENERAL_GROUP_OWNERSHIP_UNVERIFIED', 409)
    if (group && !managed && !approved) fail('ADMIN_GENERAL_GROUP_NOT_APPROVED_FOR_LINKING', 403)
    if (sameCode && !group) fail('ADMIN_GENERAL_GROUP_INVALID', 409)
    if (!priorIntent) await appendAudit(intent)
    try {
      if (!group || managed) {
        if (!group) {
          await request(CORE + '/groups' + groupQuery, {
            method: 'POST', body: { id: groupId.slice('GROUP_'.length), displayName },
          })
        }
        const verifiedGroup = (await request(groupPath + groupQuery))?.entry
        if (!ownsGroup(verifiedGroup)) fail('ADMIN_GENERAL_GROUP_OWNERSHIP_UNVERIFIED', 409)
        const members = (await request(groupPath + '/members?maxItems=1'))?.list
        const existingPeople = Array.isArray(members?.entries) ? members.entries.map(row => row.entry).filter(Boolean) : null
        const expectedDirectorOnly = existingPeople?.length === 1 && existingPeople[0].memberType === 'PERSON' &&
          existingPeople[0].id === office.directorOficina && members.pagination?.hasMoreItems === false
        if (!existingPeople || members.pagination?.hasMoreItems !== false && !expectedDirectorOnly ||
            existingPeople.length && !expectedDirectorOnly) fail('ADMIN_GENERAL_GROUP_NOT_EMPTY', 409)
        await appendAudit({ ...audit, phase: 'GRUPO_CREADO', result: 'GRUPO_CREADO', detail: displayName })
      }
      if (!existingOfficeLink) {
        const director = await validateDirectorCandidate(office.directorOficina, code, { creating: true })
        if (!director) fail('ADMIN_GENERAL_DIRECTOR_INVALID', 409)
        const directionGroup = getDirectionGroup()
        const directorAudit = { ...audit, operationId: directorOperationKey(operationId), action: 'DESIGNAR_DIRECTOR', affectedUser: director.id,
          before: JSON.stringify({ directorOficina: null }),
          after: JSON.stringify({ officeCode: code, directorOficina: director.id }) }
        await appendAudit({ ...directorAudit,
          phase: 'INICIADA', result: 'INICIADA', after: JSON.stringify({ officeCode: code, directorId: director.id }) })
        await ensureGroupMember(groupId, director.id)
        await ensureGroupMember(directionGroup, director.id)
        await appendAudit({ ...directorAudit,
          phase: 'MEMBRESIAS_VERIFICADAS', result: 'MEMBRESIAS_VERIFICADAS', after: JSON.stringify({ officeCode: code, directorId: director.id }) })
      }
      if (sameCode) {
        await appendAudit({ ...audit, phase: 'COMPLETADA', result: 'COMPLETADA' })
        return sameCode
      }
      const payload = {
        name: `GDO_OFICINA_${office.codigoOficina.toUpperCase()}`, nodeType: OFFICE_TYPE,
        properties: Object.fromEntries(Object.entries(office).map(([key, value]) => [`gdo:${key}`, value])),
      }
      const created = await request(`${CORE}/nodes/${encodeURIComponent(officesParentId)}/children?autoRename=false`, { method: 'POST', body: payload })
      if (!created?.entry?.id || created.entry.nodeType !== OFFICE_TYPE || created.entry.parentId !== officesParentId) fail('ADMIN_GENERAL_OFFICE_OUTCOME_UNKNOWN', 502)
      const verified = mapOffice(await getNode(created.entry.id), officesParentId)
      await appendAudit({ operationId, phase: 'COMPLETADA', action, officeCode: office.codigoOficina, actorId, after: JSON.stringify(office), result: 'COMPLETADA' })
      if (!existingOfficeLink) await appendAudit({ operationId: directorOperationKey(operationId), phase: 'COMPLETADA', action: 'DESIGNAR_DIRECTOR',
        officeCode: code, actorId, affectedUser: office.directorOficina, after: JSON.stringify({ officeCode: code, directorId: office.directorOficina }), result: 'COMPLETADA' })
      return verified
    } catch (error) {
      try { await appendAudit({ operationId, phase: 'PARCIAL', action, officeCode: office.codigoOficina, actorId, after: JSON.stringify(office), result: 'REVISIÓN_REQUERIDA', detail: error.code || 'ERROR' }) } catch { /* preserve the original uncertainty */ }
      throw error
    }
  }
  async function verifyConfiguredOfficeReadiness(code) {
    const mapped = settings.groupMappings?.dependencies?.[code]
    const groupId = settings.officeGroupIds?.[code]
    const folders = settings.officeInboxNodeIds?.[code] || {}
    if ((Array.isArray(mapped) ? mapped.length !== 1 || mapped[0] !== groupId : mapped !== groupId) || !/^GROUP_[A-Za-z0-9_-]+$/.test(groupId || '')) fail('ADMIN_GENERAL_OFFICE_CONFIGURATION_MISMATCH', 409)
    const folderIds = ['emitidos', 'porAtender', 'porConocimiento'].map(key => folders[key])
    if (folderIds.some(id => !uuid.test(id || ''))) fail('ADMIN_GENERAL_OFFICE_NOT_OPERATIONAL', 409)
    if (settings.hierarchyReadStorage !== 'alfresco' || settings.hierarchyService?.storage !== 'alfresco' ||
        !uuid.test(settings.hierarchyService?.containerNodeId || '') || !uuid.test(settings.hierarchyService?.auditContainerNodeId || '')) fail('ADMIN_GENERAL_OFFICE_NOT_OPERATIONAL', 409)
    const group = (await request(`${CORE}/groups/${encodeURIComponent(groupId)}`))?.entry
    if (group?.id !== groupId) fail('ADMIN_GENERAL_GROUP_INVALID', 409)
    for (const folderId of folderIds) {
      const folder = await getNode(folderId)
      if (folder.nodeType !== 'cm:folder' || folder.isFolder !== true) fail('ADMIN_GENERAL_OFFICE_FOLDER_INVALID', 409)
    }
  }

  async function planExistingOfficeLinks() {
    const offices = await listOffices()
    const [officeContainer, auditContainer] = await Promise.all([
      assertContainer(officesParentId, 'Oficinas_Institucionales'),
      assertContainer(auditParentId, 'Auditoria_Administrativa'),
    ])
    const names = { DSA: 'Dirección de Servicios Académicos', DTI: 'Dirección de Tecnologías de Información' }
    return Promise.all(['DSA', 'DTI'].map(async code => {
      const groupId = settings.officeGroupIds?.[code] || ''
      const existing = offices.find(office => office.codigoOficina.toUpperCase() === code)
      if (existing) return { code, name: existing.nombreOficina, groupId, status: existing.grupoOficina === groupId ? 'ALREADY_LINKED' : 'CONFLICT' }
      if (!officeContainer.allowableOperations?.includes('create') || !auditContainer.allowableOperations?.includes('create')) {
        return { code, name: names[code], groupId, status: 'BLOCKED', reason: 'CONTAINER_CREATE_PERMISSION_REQUIRED' }
      }
      try {
        await verifyConfiguredOfficeReadiness(code)
        return { code, name: names[code], groupId, status: 'READY' }
      } catch (error) { return { code, name: names[code], groupId, status: 'BLOCKED', reason: error.code || 'OFFICE_CONFIGURATION_NOT_READY' } }
    }))
  }

  async function linkExistingOffices(actorId, requestedCodes) {
    assertWritable()
    if (!Array.isArray(requestedCodes) || !requestedCodes.length || requestedCodes.some(code => !['DSA', 'DTI'].includes(code)) || new Set(requestedCodes).size !== requestedCodes.length) fail('ADMIN_GENERAL_LINK_SELECTION_INVALID', 400)
    const plan = await planExistingOfficeLinks()
    const results = []
    for (const code of requestedCodes) {
      const entry = plan.find(item => item.code === code)
      if (entry?.status === 'ALREADY_LINKED') { results.push({ code, status: 'ALREADY_LINKED' }); continue }
      if (entry?.status !== 'READY') fail(entry?.reason || 'ADMIN_GENERAL_OFFICE_NOT_READY', 409)
      const office = await createOffice({ operationId: `LINK_EXISTING_${code}_GDO_OFFICE_V1`, codigoOficina: code,
        siglaOficina: code, nombreOficina: entry.name, grupoOficina: entry.groupId, oficinaActiva: true }, actorId, { existingOfficeLink: true })
      results.push({ code, status: 'LINKED', office })
    }
    return results
  }

  async function updateOffice(id, input, actorId) {
    assertWritable()
    if (!uuid.test(id || '')) fail('ADMIN_GENERAL_OFFICE_ID_INVALID', 400)
    const current = mapOffice(await getNode(id), officesParentId)
    if (!current.allowableOperations.includes('update')) fail('ADMIN_GENERAL_OFFICE_UPDATE_FORBIDDEN', 403)
    const updated = validateOffice({ ...current, ...input })
    if (updated.oficinaActiva !== current.oficinaActiva) fail('ADMIN_GENERAL_OPERATIONAL_READINESS_REQUIRED', 409)
    if (updated.grupoOficina !== current.grupoOficina || updated.codigoOficina !== current.codigoOficina || updated.siglaOficina !== current.siglaOficina) fail('ADMIN_GENERAL_OFFICE_IDENTITY_CHANGE_NOT_SUPPORTED', 409)
    if (updated.directorOficina !== current.directorOficina) fail('ADMIN_GENERAL_DIRECTOR_AUTHORITY_TRANSITION_REQUIRED', 409)
    const others = (await listOffices()).filter(item => item.id !== id)
    if (others.some(item => item.codigoOficina.toUpperCase() === updated.codigoOficina.toUpperCase() || item.siglaOficina.toUpperCase() === updated.siglaOficina.toUpperCase())) fail('ADMIN_GENERAL_OFFICE_DUPLICATE', 409)
    const operationId = operationKey(input.operationId || randomUUID())
    await appendAudit({ operationId, phase: 'INICIADA', action: updated.oficinaActiva === current.oficinaActiva ? 'EDITAR_OFICINA' : updated.oficinaActiva ? 'ACTIVAR_OFICINA' : 'DESACTIVAR_OFICINA', officeCode: updated.codigoOficina, actorId, before: JSON.stringify(current), after: JSON.stringify(updated), result: 'INICIADA' })
    try {
      await request(`${CORE}/nodes/${encodeURIComponent(id)}`, { method: 'PUT', body: { properties: Object.fromEntries(Object.entries(updated).map(([key, value]) => [`gdo:${key}`, value])) } })
      const verified = mapOffice(await getNode(id), officesParentId)
      await appendAudit({ operationId, phase: 'COMPLETADA', action: 'EDITAR_OFICINA', officeCode: updated.codigoOficina, actorId, before: JSON.stringify(current), after: JSON.stringify(updated), result: 'COMPLETADA' })
      return verified
    } catch (error) {
      try { await appendAudit({ operationId, phase: 'PARCIAL', action: 'EDITAR_OFICINA', officeCode: updated.codigoOficina, actorId, before: JSON.stringify(current), after: JSON.stringify(updated), result: 'REVISIÓN_REQUERIDA', detail: error.code || 'ERROR' }) } catch { /* preserve uncertainty */ }
      throw error
    }
  }

  function getDirectionGroup() {
    const groups = [settings.groupMappings?.functions?.direccion].flat().filter(Boolean)
    if (groups.length !== 1 || !/^GROUP_[A-Za-z0-9_-]+$/.test(groups[0])) fail('ADMIN_GENERAL_DIRECTOR_GROUP_UNAVAILABLE', 503)
    return groups[0]
  }

  async function groupMembers(groupId) {
    const entries = await pageEntries(`${CORE}/groups/${encodeURIComponent(groupId)}/members`)
    if (entries.some(entry => !['PERSON', 'GROUP'].includes(entry.memberType))) fail('ADMIN_GENERAL_DIRECTORY_RESPONSE_INVALID', 502)
    return entries
  }

  async function ensureGroupMember(groupId, userId) {
    const group = (await request(`${CORE}/groups/${encodeURIComponent(groupId)}?include=zones,parentIds`))?.entry
    if (group?.id !== groupId) fail('ADMIN_GENERAL_DIRECTOR_GROUP_UNAVAILABLE', 503)
    const path = `${CORE}/groups/${encodeURIComponent(groupId)}/members`
    const current = await groupMembers(groupId)
    if (!current.some(entry => entry.memberType === 'PERSON' && entry.id === userId)) {
      await request(path, { method: 'POST', body: { id: userId, memberType: 'PERSON' } })
    }
    if (!(await groupMembers(groupId)).some(entry => entry.memberType === 'PERSON' && entry.id === userId)) {
      fail('ADMIN_GENERAL_DIRECTOR_MEMBERSHIP_OUTCOME_UNKNOWN', 502)
    }
  }

  async function removeGroupMember(groupId, userId) {
    const group = (await request(`${CORE}/groups/${encodeURIComponent(groupId)}?include=zones,parentIds`))?.entry
    if (group?.id !== groupId) fail('ADMIN_GENERAL_DIRECTOR_GROUP_UNAVAILABLE', 503)
    const members = await groupMembers(groupId)
    if (!members.some(entry => entry.memberType === 'PERSON' && entry.id === userId)) return
    await request(`${CORE}/groups/${encodeURIComponent(groupId)}/members/PERSON/${encodeURIComponent(userId)}`, { method: 'DELETE' })
    if ((await groupMembers(groupId)).some(entry => entry.memberType === 'PERSON' && entry.id === userId)) {
      fail('ADMIN_GENERAL_DIRECTOR_MEMBERSHIP_OUTCOME_UNKNOWN', 502)
    }
  }

  async function validateDirectorCandidate(userId, officeCode, { creating = false, offices: knownOffices,
    assignments: knownAssignments, dispatches: knownDispatches } = {}) {
    const id = text(userId, 160, 'ADMIN_GENERAL_OFFICE_DIRECTOR_REQUIRED')
    const person = await getPerson(id)
    const serviceIds = [settings.distributionService?.username, settings.hierarchyService?.username,
      settings.responseTimes?.username, ...(settings.technicalUserIds || [])].filter(Boolean).map(value => value.toLowerCase())
    if (!person || person.enabled !== true || person.capabilities?.isAdmin !== false || serviceIds.includes(id.toLowerCase())) {
      fail('ADMIN_GENERAL_DIRECTOR_INVALID', 409)
    }
    const offices = knownOffices || await listOffices()
    if (offices.some(office => office.codigoOficina.toUpperCase() !== officeCode.toUpperCase() && office.directorOficina === id)) {
      fail('ADMIN_GENERAL_DIRECTOR_ALREADY_ASSIGNED', 409)
    }
    const groups = await personGroups(id)
    const targetOffice = offices.find(office => office.codigoOficina.toUpperCase() === officeCode.toUpperCase())
    const officeGroupIds = new Set([...offices.map(office => office.grupoOficina),
      ...Object.values(settings.officeGroupIds || {}), ...Object.values(settings.groupMappings?.dependencies || {}).flat()].filter(Boolean))
    const directionGroupIds = [settings.groupMappings?.functions?.direccion].flat().filter(Boolean)
    const belongsToOtherOffice = groups.some(group => officeGroupIds.has(group.id) && group.id !== targetOffice?.grupoOficina)
    const hasDirectionFunction = groups.some(group => directionGroupIds.includes(group.id))
    if (belongsToOtherOffice && (cfg.documentRootId || hasDirectionFunction)) {
      fail('ADMIN_GENERAL_DIRECTOR_ALREADY_ASSIGNED', 409)
    }
    const functionGroups = Object.entries(settings.groupMappings?.functions || {}).flatMap(([role, values]) =>
      [values].flat().filter(Boolean).map(groupId => ({ role, groupId })))
    if (functionGroups.some(({ role, groupId }) => role !== 'direccion' && groups.some(group => group.id === groupId))) {
      fail('ADMIN_GENERAL_DIRECTOR_RESPONSIBILITIES', 409)
    }
    const assignments = knownAssignments || (readAssignments ? await readAssignments() : null)
    const dispatches = knownDispatches || (readDispatches ? await readDispatches() : null)
    if (!Array.isArray(assignments) || !Array.isArray(dispatches)) fail('ADMIN_GENERAL_DIRECTOR_RESPONSIBILITIES_UNAVAILABLE', 503)
    if (assignments.some(item => item.userId === id && item.status !== 'INACTIVA' && item.active !== false) ||
        dispatches.some(record => record.recipients?.some(item => item.userId === id && ['ASIGNADO', 'DESPACHADO'].includes(item.status)))) {
      fail('ADMIN_GENERAL_DIRECTOR_RESPONSIBILITIES', 409)
    }
    if (!creating && !offices.some(office => office.codigoOficina.toUpperCase() === officeCode.toUpperCase())) {
      fail('ADMIN_GENERAL_OFFICE_NOT_FOUND', 404)
    }
    return person
  }

  async function directorCandidates(search, officeCode = '') {
    const term = text(search, 120, 'ADMIN_GENERAL_QUERY_INVALID')
    if (term.length < 2) fail('ADMIN_GENERAL_QUERY_INVALID', 400)
    const query = new URLSearchParams({ term, maxItems: '50' })
    const result = (await request(`${CORE}/queries/people?${query}`))?.list
    if (!Array.isArray(result?.entries)) fail('ADMIN_GENERAL_DIRECTORY_RESPONSE_INVALID', 502)
    const offices = await listOffices()
    if (officeCode && !offices.some(office => office.codigoOficina.toUpperCase() === officeCode.toUpperCase())) fail('ADMIN_GENERAL_OFFICE_NOT_FOUND', 404)
    const assignments = readAssignments ? await readAssignments() : null
    const dispatches = readDispatches ? await readDispatches() : null
    if (!Array.isArray(assignments) || !Array.isArray(dispatches)) fail('ADMIN_GENERAL_DIRECTOR_RESPONSIBILITIES_UNAVAILABLE', 503)
    const candidates = await mapConcurrent(result.entries.map(row => row.entry).filter(person => person?.id), 5, async person => {
      try {
        await validateDirectorCandidate(person.id, officeCode || '__NEW__', { creating: !officeCode, offices, assignments, dispatches })
        const members = officeCode ? await groupMembers((offices.find(item => item.codigoOficina.toUpperCase() === officeCode.toUpperCase()) || {}).grupoOficina) : []
        return { ...personSummary(person), preferred: members.some(member => member.memberType === 'PERSON' && member.id === person.id) }
      } catch (error) {
        if (['ADMIN_GENERAL_DIRECTOR_INVALID', 'ADMIN_GENERAL_DIRECTOR_ALREADY_ASSIGNED',
          'ADMIN_GENERAL_DIRECTOR_RESPONSIBILITIES'].includes(error.code)) return null
        throw error
      }
    })
    return candidates.filter(Boolean).sort((a, b) => Number(b.preferred) - Number(a.preferred) || a.name.localeCompare(b.name, 'es'))
  }

  async function assignDirector(code, input, actorId) {
    assertWritable()
    const key = text(code, 32, 'ADMIN_GENERAL_OFFICE_CODE_INVALID').toUpperCase()
    const userId = text(input?.directorOficina, 160, 'ADMIN_GENERAL_OFFICE_DIRECTOR_REQUIRED')
    const operationId = operationKey(input?.operationId || randomUUID())
    const lockKey = key
    if (pendingDirectorWrites.has(lockKey)) fail('ADMIN_GENERAL_DIRECTOR_WRITE_PENDING', 409)
    pendingDirectorWrites.add(lockKey)
    try {
      const office = await resolveOffice(key)
      if (!office.id) fail('ADMIN_GENERAL_OFFICE_NOT_FOUND', 404)
      const offices = await listOffices()
      const currentNode = await getNode(office.id)
      if (!currentNode.allowableOperations?.includes('update')) fail('ADMIN_GENERAL_OFFICE_UPDATE_FORBIDDEN', 403)
      const currentId = office.directorOficina || ''
      if (currentId === userId) fail('ADMIN_GENERAL_DIRECTOR_UNCHANGED', 409)
      const person = await validateDirectorCandidate(userId, key)
      const directionGroup = getDirectionGroup()
      if (currentId) {
        const assignments = readAssignments ? await readAssignments() : null
        const dispatches = readDispatches ? await readDispatches() : null
        if (!Array.isArray(assignments) || !Array.isArray(dispatches)) fail('ADMIN_GENERAL_DIRECTOR_RESPONSIBILITIES_UNAVAILABLE', 503)
        if (assignments.some(item => item.userId === currentId && item.status !== 'INACTIVA' && item.active !== false) ||
            dispatches.some(record => record.recipients?.some(item => item.userId === currentId && ['ASIGNADO', 'DESPACHADO'].includes(item.status)))) {
          fail('ADMIN_GENERAL_DIRECTOR_RESPONSIBILITIES', 409)
        }
      }
      const before = JSON.stringify({ directorOficina: currentId })
      const after = JSON.stringify({ directorOficina: userId })
      const audit = { operationId, action: currentId ? 'CAMBIAR_DIRECTOR' : 'ASIGNAR_DIRECTOR', officeCode: key,
        actorId, affectedUser: userId, before, after }
      await appendAudit({ ...audit, phase: 'INICIADA', result: 'INICIADA' })
      try {
        await ensureGroupMember(office.grupoOficina, person.id)
        await ensureGroupMember(directionGroup, person.id)
        await request(`${CORE}/nodes/${encodeURIComponent(office.id)}`, { method: 'PUT', body: {
          properties: { 'gdo:directorOficina': person.id },
        } })
        const verified = mapOffice(await getNode(office.id), officesParentId)
        if (verified.directorOficina !== person.id) fail('ADMIN_GENERAL_DIRECTOR_OUTCOME_UNKNOWN', 502)
        if (currentId) {
          const currentGroups = await personGroups(currentId)
          const currentGroupIds = new Set(currentGroups.map(group => group.id))
          const legacyDependencyGroups = new Set(Object.values(settings.groupMappings?.dependencies || {}).flat())
          const retainsOtherOfficeAuthority = offices.some(item => item.codigoOficina.toUpperCase() !== key &&
            (item.directorOficina === currentId || !item.directorOficina && legacyDependencyGroups.has(item.grupoOficina) && currentGroupIds.has(item.grupoOficina)))
          if (!retainsOtherOfficeAuthority) {
            await removeGroupMember(directionGroup, currentId)
          }
        }
        await appendAudit({ ...audit, phase: 'COMPLETADA', result: 'COMPLETADA' })
        if (currentId) await appendAudit({ ...audit, operationId: directorOperationKey(operationId) + '_RET', action: 'RETIRAR_FUNCION_DIRECCION', affectedUser: currentId,
          before: JSON.stringify({ directorOficina: currentId }), after: JSON.stringify({ directorOficina: null }), phase: 'COMPLETADA', result: 'COMPLETADA' })
        return verified
      } catch (error) {
        try { await appendAudit({ ...audit, phase: 'PARCIAL', result: 'REVISION_REQUERIDA', detail: error.code || 'ERROR' }) } catch { /* preserve uncertainty */ }
        throw error
      }
    } finally { pendingDirectorWrites.delete(lockKey) }
  }

  function directorOperationKey(operationId) {
    return 'DIR_' + createHash('sha256').update(operationId).digest('hex').slice(0, 40)
  }
  async function listAudit() {
    await assertContainer(auditParentId, 'Auditoria_Administrativa')
    return (await children(auditParentId)).filter(entry => entry.nodeType === AUDIT_TYPE).map(entry => ({
      id: entry.id, name: entry.name, properties: entry.properties || {}, createdAt: entry.createdAt || null,
    })).sort((a, b) => String(b.properties['gdo:fechaOperacion']).localeCompare(String(a.properties['gdo:fechaOperacion'])))
  }
  async function assessLegacyLeaseRecovery() {
    const events = await listAudit()
    const operations = new Map()
    let unlinkedHistoricalEvents = 0
    for (const event of events) {
      const properties = event.properties
      let detail
      try { detail = JSON.parse(properties['gdo:detalleOperacion'] || '{}') } catch { detail = null }
      const operationId = typeof detail?.operationId === 'string' && detail.operationId.trim() ? detail.operationId : null
      if (!operationId) {
        // Older audit entries predate operation IDs and are not evidence of an open write.
        unlinkedHistoricalEvents += 1
        continue
      }
      const encodedAction = String(properties['gdo:accionAdministrativa'] || '')
      const actionParts = encodedAction.split(':')
      const phase = String(detail?.phase || actionParts.at(-1) || properties['gdo:resultadoOperacion'] || '').toUpperCase()
      const action = actionParts.length > 1 ? actionParts.slice(0, -1).join(':') : encodedAction
      const operation = operations.get(operationId) || {
        operationId, action, officeCode: String(properties['gdo:oficinaAfectada'] || ''), phases: new Set(),
        affectedUser: String(properties['gdo:usuarioAfectado'] || ''), invalid: false, expectedAfter: null,
      }
      if (!phase || !['INICIADA', 'GRUPO_CREADO', 'RECURSOS_VERIFICADOS', 'MEMBRESIAS_VERIFICADAS', 'CUENTA_CREADA', 'COMPLETADA', 'RECHAZADA', 'PARCIAL', 'ALTA_NO_CONFIRMADA'].includes(phase)) operation.invalid = true
      operation.phases.add(phase)
      if (properties['gdo:valorNuevo']) {
        try { operation.expectedAfter = JSON.parse(properties['gdo:valorNuevo']) } catch { operation.invalid = true }
      }
      operations.set(operationId, operation)
    }
    const unfinished = [...operations.values()].filter(operation =>
      !operation.invalid && !operation.phases.has('COMPLETADA') && !operation.phases.has('RECHAZADA'))
    const ambiguous = [...operations.values()].filter(operation => operation.invalid ||
      (operation.phases.has('COMPLETADA') && operation.phases.has('RECHAZADA')))
    const inspect = [...new Map([...unfinished, ...ambiguous].map(item => [item.operationId, item])).values()]
    let currentOffices = []
    if (inspect.some(operation => operation.officeCode)) currentOffices = await listOffices()
    const pendingOperations = await Promise.all(inspect.map(async operation => {
      const current = currentOffices.find(office => office.codigoOficina?.toUpperCase() === operation.officeCode.toUpperCase())
      const expected = operation.expectedAfter
      const resourceState = !operation.officeCode ? 'NOT_APPLICABLE' : !current ? 'OFFICE_NOT_FOUND'
        : expected && ['codigoOficina', 'siglaOficina', 'nombreOficina', 'grupoOficina', 'oficinaActiva']
          .every(key => expected[key] === undefined || current[key] === expected[key])
          ? 'OFFICE_MATCHES_AUDIT' : 'OFFICE_DIFFERS_OR_AUDIT_INCOMPLETE'
      let groupState = 'NOT_APPLICABLE'
      const groupId = current?.grupoOficina || expected?.grupoOficina || ''
      if (groupId && (operation.action.includes('OFICINA') || operation.action.includes('PARTICIPANTE'))) {
        try {
          const group = (await request(`${CORE}/groups/${encodeURIComponent(groupId)}?include=zones,parentIds`))?.entry
          groupState = group?.id === groupId ? 'GROUP_EXISTS' : 'GROUP_UNVERIFIED'
        } catch (error) { groupState = error.status === 404 ? 'GROUP_NOT_FOUND' : 'GROUP_UNVERIFIED' }
      }
      let userState = 'NOT_APPLICABLE'
      let membershipState = 'NOT_APPLICABLE'
      const userId = operation.affectedUser || (operation.action.includes('USUARIO') && typeof expected?.id === 'string' ? expected.id : '')
      if (userId) {
        try {
          const person = await getPerson(userId)
          userState = !person ? 'USER_NOT_FOUND' : person.enabled === true ? 'USER_ACTIVE'
            : person.enabled === false ? 'USER_INACTIVE' : 'USER_STATUS_UNKNOWN'
          if (operation.action.includes('PARTICIPANTE') && groupId) {
            const members = await pageEntries(membershipPath({ grupoOficina: groupId }))
            membershipState = members.some(member => member.id === userId && member.memberType === 'PERSON')
              ? 'MEMBERSHIP_PRESENT' : 'MEMBERSHIP_ABSENT'
          }
        } catch { userState = 'USER_UNVERIFIED'; if (operation.action.includes('PARTICIPANTE')) membershipState = 'MEMBERSHIP_UNVERIFIED' }
      }
      return { operationId: operation.operationId, action: operation.action, officeCode: operation.officeCode || null,
        phases: [...operation.phases], resourceState, groupState, userState, membershipState,
        status: operation.invalid ? 'AMBIGUOUS' : 'UNFINISHED' }
    }))
    const pendingOperationCount = unfinished.filter(operation => !operation.invalid).length
    const ambiguousOperationCount = ambiguous.length
    return {
      auditReadComplete: true,
      auditEventCount: events.length,
      correlatedOperationCount: operations.size,
      unlinkedHistoricalEventCount: unlinkedHistoricalEvents,
      pendingOperationCount,
      ambiguousOperationCount,
      pendingOperations,
      safeToRecover: pendingOperationCount === 0 && ambiguousOperationCount === 0,
    }
  }
  async function resolveOffice(code) {
    const key = text(code, 32, 'ADMIN_GENERAL_OFFICE_CODE_INVALID').toUpperCase()
    const persisted = (await listOffices()).find(office => office.codigoOficina.toUpperCase() === key)
    if (persisted) return persisted
    const group = settings.officeGroupIds?.[key]
    if (!group) fail('ADMIN_GENERAL_OFFICE_NOT_FOUND', 404)
    return { codigoOficina: key, grupoOficina: group }
  }

  async function pageEntries(resource, params = {}) {
    const entries = []
    let skipCount = 0
    for (;;) {
      const query = new URLSearchParams({ ...params, maxItems: '100', skipCount: String(skipCount) })
      const list = (await request(resource + '?' + query))?.list
      if (!Array.isArray(list?.entries) || typeof list.pagination?.hasMoreItems !== 'boolean' ||
          list.pagination.skipCount !== undefined && list.pagination.skipCount !== skipCount ||
          list.entries.some(row => typeof row?.entry?.id !== 'string')) fail('ADMIN_GENERAL_DIRECTORY_RESPONSE_INVALID', 502)
      entries.push(...list.entries.map(row => row.entry))
      if (!list.pagination.hasMoreItems) return entries
      skipCount += list.entries.length
      if (!list.entries.length || skipCount > 10000) fail('ADMIN_GENERAL_PAGINATION_INVALID', 502)
    }
  }

  const membershipPath = office => CORE + '/groups/' + encodeURIComponent(office.grupoOficina) + '/members'
  const personGroups = id => pageEntries(CORE + '/people/' + encodeURIComponent(id) + '/groups')
  const personSummary = person => ({
    id: person.id, name: [person.firstName, person.lastName].filter(Boolean).join(' ') || person.displayName || person.id,
    enabled: typeof person.enabled === 'boolean' ? person.enabled : null,
  })

  async function memberEntries(office) {
    const entries = await pageEntries(membershipPath(office))
    if (entries.some(entry => !['PERSON', 'GROUP'].includes(entry.memberType))) fail('ADMIN_GENERAL_DIRECTORY_RESPONSE_INVALID', 502)
    return entries
  }

  async function allOfficePeople(office, entries) {
    const people = new Map(entries.filter(entry => entry.memberType === 'PERSON').map(person => [person.id, person]))
    const pendingGroups = entries.filter(entry => entry.memberType === 'GROUP').map(group => group.id)
    const visitedGroups = new Set([office.grupoOficina])
    while (pendingGroups.length) {
      const groupId = pendingGroups.shift()
      if (visitedGroups.has(groupId)) continue
      visitedGroups.add(groupId)
      if (visitedGroups.size > 200) fail('ADMIN_GENERAL_GROUP_NESTING_LIMIT', 502)
      const members = await pageEntries(CORE + '/groups/' + encodeURIComponent(groupId) + '/members')
      for (const member of members) {
        if (member.memberType === 'PERSON') people.set(member.id, member)
        else if (member.memberType === 'GROUP') pendingGroups.push(member.id)
        else fail('ADMIN_GENERAL_DIRECTORY_RESPONSE_INVALID', 502)
      }
    }
    return [...people.values()]
  }

  async function managedGroup(office, entries) {
    if (cfg.documentRootId && office.id && office.oficinaActiva &&
        settings.legacyOfficeCodes?.includes(office.codigoOficina) && settings.officeGroupIds[office.codigoOficina] === office.grupoOficina) {
      await verifyConfiguredOfficeReadiness(office.codigoOficina)
      return true
    }
    if (!office.id || ['DSA', 'DTI'].includes(office.codigoOficina.toUpperCase()) ||
        entries.some(entry => entry.memberType === 'GROUP') ||
        Object.values(settings.groupMappings?.functions || {}).flat().includes(office.grupoOficina)) return false
    const group = (await request(CORE + '/groups/' + encodeURIComponent(office.grupoOficina) + '?include=zones,parentIds'))?.entry
    if (group?.id !== office.grupoOficina || !Array.isArray(group.zones) ||
        !group.zones.includes('AUTH.ALF') || !group.zones.includes('APP.DEFAULT') ||
        group.zones.some(zone => !['APP.DEFAULT', 'AUTH.ALF'].includes(zone)) ||
        !Array.isArray(group.parentIds) || group.parentIds.length) return false
    return (await listAudit()).some(({ properties: p }) => {
      if (p['gdo:accionAdministrativa'] !== 'CREAR_OFICINA:GRUPO_CREADO' ||
          p['gdo:oficinaAfectada'] !== office.codigoOficina ||
          p['gdo:resultadoOperacion'] !== 'GRUPO_CREADO') return false
      try {
        const recorded = JSON.parse(p['gdo:valorNuevo'])
        const { operationId, phase, detail } = JSON.parse(p['gdo:detalleOperacion'])
        const marker = createHash('sha256').update(JSON.stringify([operationId, p['gdo:usuarioResponsable'], group.id])).digest('hex')
        return phase === 'GRUPO_CREADO' && recorded.codigoOficina === office.codigoOficina &&
          recorded.grupoOficina === group.id && detail === group.displayName &&
          detail === group.id.slice('GROUP_'.length) + ' [UAC:' + marker + ']'
      } catch { return false }
    })
  }

  async function officeMembers(code, { summary = false } = {}) {
    const office = await resolveOffice(code)
    const entries = await memberEntries(office)
    const people = await allOfficePeople(office, entries)
    if (summary) return { count: people.length }
    const members = await Promise.all(people.map(async entry => {
      try {
        const person = (await request(CORE + '/people/' + encodeURIComponent(entry.id)))?.entry
        if (person?.id !== entry.id) fail('ADMIN_GENERAL_DIRECTORY_RESPONSE_INVALID', 502)
        return personSummary(person)
      } catch (error) {
        if (error.status !== 404) throw error
        return personSummary(entry)
      }
    }))
    return { members, canAdd: writesReady && await managedGroup(office, entries),
      nestedGroups: entries.some(entry => entry.memberType === 'GROUP') }
  }

  async function participantCandidates(code, search) {
    const term = text(search, 120, 'ADMIN_GENERAL_QUERY_INVALID')
    if (term.length < 2) fail('ADMIN_GENERAL_QUERY_INVALID', 400)
    const office = await resolveOffice(code)
    const entries = await memberEntries(office)
    if (!writesReady || !await managedGroup(office, entries)) fail('ADMIN_GENERAL_GROUP_OWNERSHIP_UNVERIFIED', 403)
    const ids = new Set(entries.map(entry => entry.id))
    const query = new URLSearchParams({ term, maxItems: '50' })
    const result = (await request(CORE + '/queries/people?' + query))?.list
    if (!Array.isArray(result?.entries)) fail('ADMIN_GENERAL_DIRECTORY_RESPONSE_INVALID', 502)
    return result.entries.map(row => row.entry).filter(person => person?.id && !ids.has(person.id) &&
      person.enabled !== false && person.capabilities?.isAdmin !== true).map(personSummary)
  }

  async function addParticipant(code, input, actorId) {
    assertWritable()
    const userId = text(input?.userId, 160, 'ADMIN_GENERAL_PARTICIPANT_INVALID')
    const key = userId.toLowerCase()
    if (pendingParticipantWrites.has(key)) fail('ADMIN_GENERAL_PARTICIPANT_WRITE_PENDING', 409)
    pendingParticipantWrites.add(key)
    try { return await applyParticipantAddition(code, input, actorId, userId) }
    finally { pendingParticipantWrites.delete(key) }
  }

  async function applyParticipantAddition(code, input, actorId, id) {
    const office = await resolveOffice(code)
    const entries = await memberEntries(office)
    if (!await managedGroup(office, entries)) fail('ADMIN_GENERAL_GROUP_OWNERSHIP_UNVERIFIED', 403)
    const person = (await request(CORE + '/people/' + encodeURIComponent(id)))?.entry
    if (person?.id !== id || person.enabled !== true || person.capabilities?.isAdmin !== false ||
        settings.technicalUserIds?.includes(id) ||
        [settings.distributionService?.username, settings.hierarchyService?.username, settings.responseTimes?.username].includes(id)) {
      fail('ADMIN_GENERAL_PARTICIPANT_INVALID', 409)
    }
    const offices = await listOffices()
    if (offices.filter(item => item.grupoOficina === office.grupoOficina).length !== 1) fail('ADMIN_GENERAL_GROUP_ALREADY_LINKED', 409)
    const otherGroups = new Set([...offices.map(item => item.grupoOficina),
      ...Object.values(settings.groupMappings?.dependencies || {}).flat(), ...Object.values(settings.officeGroupIds || {})])
    otherGroups.delete(office.grupoOficina)
    const groups = await personGroups(id)
    if (cfg.documentRootId && groups.some(group => [settings.groupMappings.functions?.direccion].flat().includes(group.id)) &&
        office.directorOficina !== id) fail('ADMIN_GENERAL_PARTICIPANT_RESPONSIBILITIES', 409)
    if (groups.some(group => otherGroups.has(group.id))) fail('ADMIN_GENERAL_PARTICIPANT_OTHER_OFFICE', 409)
    const role = input.functionalRole
    const target = role && settings.groupMappings?.functions?.[role]
    if (role !== undefined && (!['jefe-unidad', 'especialista'].includes(role) ||
        target !== (role === 'jefe-unidad' ? 'GROUP_GD_JEFE_UNIDAD' : 'GROUP_GD_ESPECIALISTA') ||
        office.directorOficina === id || groups.some(group => group.id !== target &&
          Object.values(settings.groupMappings.functions).flat().includes(group.id)))) fail('ADMIN_GENERAL_PARTICIPANT_RESPONSIBILITIES', 409)
    if (role && !groups.some(group => group.id === target)) {
      const assignments = await readAssignments?.()
      const records = await readDispatches?.()
      if (!Array.isArray(assignments) || !Array.isArray(records) ||
          assignments.some(a => a.userId === id && a.status !== 'INACTIVA') ||
          records.some(r => r.recipients?.some(a => a.userId === id && ['ASIGNADO', 'DESPACHADO'].includes(a.status)))) {
        fail('ADMIN_GENERAL_PARTICIPANT_RESPONSIBILITIES', 409)
      }
    }
    const operationId = operationKey(input?.operationId)
    const audit = { operationId, action: 'INCORPORAR_PARTICIPANTE', officeCode: office.codigoOficina, actorId,
      affectedUser: id, before: JSON.stringify({ group: office.grupoOficina, member: false }),
      after: JSON.stringify({ group: office.grupoOficina, member: true, functionalRole: role }) }
    const intent = { ...audit, phase: 'INICIADA', result: 'INICIADA' }
    const alreadyMember = entries.some(entry => entry.memberType === 'PERSON' && entry.id === id)
    if (alreadyMember && !role && !await appendAudit({ ...intent, existingOnly: true })) fail('ADMIN_GENERAL_PARTICIPANT_DUPLICATE', 409)
    if (!alreadyMember && groups.some(group => group.id === office.grupoOficina)) fail('ADMIN_GENERAL_PARTICIPANT_DUPLICATE', 409)
    if (!alreadyMember || role) await appendAudit(intent)
    try {
      if (!alreadyMember) await request(membershipPath(office), { method: 'POST', body: { id, memberType: 'PERSON' } })
      if (!(await memberEntries(office)).some(entry => entry.memberType === 'PERSON' && entry.id === id)) {
        fail('ADMIN_GENERAL_MEMBERSHIP_OUTCOME_UNKNOWN')
      }
      if (role) await ensureGroupMember(target, id)
      await appendAudit({ ...audit, phase: 'COMPLETADA', result: 'COMPLETADA' })
      return personSummary(person)
    } catch (error) {
      try { await appendAudit({ ...audit, phase: 'PARCIAL', result: 'REVISION_REQUERIDA', detail: error.code || 'ERROR' }) } catch { /* preserve the original error */ }
      throw error
    }
  }

  async function officeRemovalStatus(code, userId, readAssignmentsForParticipant) {
    if (userId !== undefined) userId = text(userId, 160, 'ADMIN_GENERAL_PARTICIPANT_INVALID')
    const office = await resolveOffice(code)
    const isLegacyOffice = candidate => (settings.legacyOfficeCodes || []).some(legacyCode =>
      String(legacyCode).toUpperCase() === String(candidate?.codigoOficina || '').toUpperCase())
    if (!userId && isLegacyOffice(office)) {
      return { allowed: false, office: removalOfficeSummary(office), checks: {}, blockers: ['ADMIN_GENERAL_PROTECTED_OFFICE'] }
    }
    const entries = await memberEntries(office)
    if (!await managedGroup(office, entries)) return { allowed: false, reason: 'ADMIN_GENERAL_GROUP_OWNERSHIP_UNVERIFIED' }
    if (userId) {
      if (!entries.some(entry => entry.memberType === 'PERSON' && entry.id === userId)) return { allowed: false, reason: 'ADMIN_GENERAL_PARTICIPANT_NOT_FOUND' }
      const functions = Object.values(settings.groupMappings?.functions || {}).flat()
      const assignments = readAssignmentsForParticipant ? await readAssignmentsForParticipant() : []
      if (office.directorOficina === userId || assignments.some(item => item.userId === userId) ||
          (await personGroups(userId)).some(group => functions.includes(group.id))) {
        return { allowed: false, reason: 'ADMIN_GENERAL_PARTICIPANT_RESPONSIBILITIES' }
      }
      return { allowed: false, reason: 'ADMIN_GENERAL_DOCUMENT_COVERAGE_REQUIRED' }
    }
    if (!office.id) fail('ADMIN_GENERAL_OFFICE_NOT_FOUND', 404)
    const blockers = []
    const checks = {}
    const check = (key, ok, count = null, reason = key) => {
      checks[key] = { status: ok ? 'VERIFIED' : 'BLOCKED', count }
      if (!ok) blockers.push(reason)
    }
    const offices = await listOffices()
    const resolved = offices.find(item => item.id === office.id)
    if (!resolved || isLegacyOffice(resolved)) {
      check('protectedOffice', false, null, 'ADMIN_GENERAL_PROTECTED_OFFICE')
      return { allowed: false, office: removalOfficeSummary(resolved || office), checks, blockers }
    }
    const node = await getNode(resolved.id)
    check('officeUpdatePermission', node.allowableOperations?.includes('update') === true, null, 'ADMIN_GENERAL_OFFICE_UPDATE_FORBIDDEN')
    const personMemberCount = entries.filter(entry => entry.memberType === 'PERSON').length
    check('retireableState', resolved.oficinaActiva === true || Boolean(resolved.directorOficina) || personMemberCount > 0,
      null, 'ADMIN_GENERAL_OFFICE_ALREADY_INACTIVE')
    check('uniqueOfficeGroup', offices.filter(item => item.grupoOficina === resolved.grupoOficina).length === 1, null, 'ADMIN_GENERAL_GROUP_ALREADY_LINKED')
    check('groupOwnership', await managedGroup(resolved, entries), null, 'ADMIN_GENERAL_GROUP_OWNERSHIP_UNVERIFIED')
    check('knownMemberships', !entries.some(entry => entry.memberType === 'GROUP') &&
      entries.filter(entry => entry.memberType === 'PERSON').every(entry => entry.id === resolved.directorOficina),
    entries.filter(entry => entry.memberType === 'PERSON').length, 'ADMIN_GENERAL_OFFICE_MEMBERS_MUST_BE_REASSIGNED')

    const readSafely = async (key, reader, failureCode) => {
      try {
        const value = await reader()
        if (!Array.isArray(value) && key !== 'audit') throw Object.assign(new Error(failureCode), { code: failureCode })
        return value
      } catch {
        check(key, false, null, failureCode)
        return null
      }
    }
    const [units, assignments, dispatches, auditAssessment] = await Promise.all([
      readSafely('hierarchyInventory', () => readUnits ? readUnits(resolved.codigoOficina) : null, 'ADMIN_GENERAL_RELATION_INVENTORY_REQUIRED'),
      readSafely('assignmentInventory', () => readAssignments ? readAssignments() : null, 'ADMIN_GENERAL_RELATION_INVENTORY_REQUIRED'),
      readSafely('dispatchInventory', () => readDispatches ? readDispatches() : null, 'ADMIN_GENERAL_DOCUMENT_COVERAGE_REQUIRED'),
      (async () => { try { return await assessLegacyLeaseRecovery() } catch {
        check('administrativeAudit', false, null, 'ADMIN_GENERAL_AUDIT_INVENTORY_REQUIRED')
        return null
      } })(),
    ])
    if (units) check('activeUnits', units.length === 0, units.length, 'ADMIN_GENERAL_ACTIVE_UNITS_EXIST')
    if (assignments) {
      const relevant = assignments.filter(item => String(item.dependency || '').toUpperCase() === resolved.codigoOficina.toUpperCase())
      check('activeAssignments', relevant.length === 0, relevant.length, 'ADMIN_GENERAL_ACTIVE_ASSIGNMENTS_EXIST')
    }
    if (dispatches) {
      const isTerminalStatus = status => ['CERRADO', 'CANCELADO', 'CANCELADA', 'COMPLETADO', 'COMPLETADA', 'RECHAZADO', 'RECHAZADA']
        .includes(String(status || '').toUpperCase())
      const relevant = dispatches.filter(record => {
        const hasActiveRecipient = record.recipients?.some(recipient =>
          String(recipient.dependency || '').toUpperCase() === resolved.codigoOficina.toUpperCase() && !isTerminalStatus(recipient.status))
        const hasOpenOutgoing = String(record.senderDependency || '').toUpperCase() === resolved.codigoOficina.toUpperCase() &&
          (!Array.isArray(record.recipients) || !record.recipients.length || record.recipients.some(recipient => !isTerminalStatus(recipient.status)))
        return hasActiveRecipient || hasOpenOutgoing
      })
      check('activeDispatches', relevant.length === 0, relevant.length, 'ADMIN_GENERAL_ACTIVE_DISPATCHES_EXIST')
    }
    if (auditAssessment) check('administrativeAudit', auditAssessment.safeToRecover === true, auditAssessment.pendingOperationCount + auditAssessment.ambiguousOperationCount,
      'ADMIN_GENERAL_PENDING_OPERATIONS_EXIST')

    const folderKeys = ['borradores', 'emitidos', 'porAtender', 'porConocimiento', 'cerrados']
    try {
      const folderIds = await resolveOfficeFolders(settings, resolved, distributionReader(settings, fetchImpl))
      if (folderKeys.some(key => !uuid.test(folderIds[key] || ''))) fail('ADMIN_GENERAL_DOCUMENT_COVERAGE_REQUIRED', 409)
      const folderEntries = await Promise.all(folderKeys.map(async key => {
          const folder = await getNode(folderIds[key])
          if (folder.nodeType !== 'cm:folder' || folder.isFolder !== true) fail('ADMIN_GENERAL_OFFICE_FOLDER_INVALID', 409)
          return [key, folder]
      }))
      const pendingFolder = folderEntries.find(([key]) => key === 'porAtender')?.[1]
      const pendingDocuments = await children(pendingFolder.id)
      check('pendingDocuments', pendingDocuments.length === 0, pendingDocuments.length, 'ADMIN_GENERAL_PENDING_DOCUMENTS_EXIST')
      check('documentFolderInventory', true, folderEntries.length)
      check('documentFoldersPreserved', true, folderEntries.length)
    } catch {
      check('documentFolderInventory', false, null, 'ADMIN_GENERAL_DOCUMENT_COVERAGE_REQUIRED')
    }
    // Retirement never deletes historical documents, audit entries, or number sequences.
    check('numberingPreserved', true, null)
    try {
      const auditContainer = await assertContainer(auditParentId, 'Auditoria_Administrativa')
      check('auditAppendPermission', auditContainer.allowableOperations?.includes('create') === true, null, 'ADMIN_GENERAL_AUDIT_CREATE_FORBIDDEN')
    } catch { check('auditAppendPermission', false, null, 'ADMIN_GENERAL_AUDIT_INVENTORY_REQUIRED') }

    const directorId = resolved.directorOficina || ''
    if (directorId) {
      const activeDirectorAssignments = assignments?.filter(item => item.userId === directorId && item.status !== 'INACTIVA' && item.active !== false)
      const activeDirectorDispatches = dispatches?.filter(record => record.senderUserId === directorId &&
        (!Array.isArray(record.recipients) || !record.recipients.length || record.recipients.some(recipient =>
          !['CERRADO', 'CANCELADO', 'CANCELADA', 'COMPLETADO', 'COMPLETADA', 'RECHAZADO', 'RECHAZADA'].includes(String(recipient.status || '').toUpperCase()))) ||
        record.recipients?.some(recipient => recipient.userId === directorId &&
          !['CERRADO', 'CANCELADO', 'CANCELADA', 'COMPLETADO', 'COMPLETADA', 'RECHAZADO', 'RECHAZADA'].includes(String(recipient.status || '').toUpperCase())))
      check('directorResponsibilities', Array.isArray(activeDirectorAssignments) && Array.isArray(activeDirectorDispatches) &&
        !activeDirectorAssignments.length && !activeDirectorDispatches.length,
      (activeDirectorAssignments?.length ?? 0) + (activeDirectorDispatches?.length ?? 0), 'ADMIN_GENERAL_DIRECTOR_RESPONSIBILITIES')
    } else check('directorResponsibilities', true, 0)

    return { allowed: blockers.length === 0, office: removalOfficeSummary(resolved), checks, blockers }

  }

  async function retireOffice(code, actorId, input = {}) {
    assertWritable()
    const operationId = operationKey(input.operationId)
    const assessment = await officeRemovalStatus(code)
    if (!assessment.allowed) fail(assessment.blockers[0] || 'ADMIN_GENERAL_OFFICE_RETIREMENT_BLOCKED', 409)
    const office = await resolveOffice(code)
    const operation = { operationId, action: 'RETIRAR_OFICINA', officeCode: office.codigoOficina, actorId,
      before: JSON.stringify({ oficinaActiva: office.oficinaActiva, directorOficina: office.directorOficina || null }),
      after: JSON.stringify({ oficinaActiva: false, directorOficina: null, groupPreserved: true, historyPreserved: true }) }
    await appendAudit({ ...operation, phase: 'INICIADA', result: 'INICIADA' })
    try {
      const directorId = office.directorOficina || ''
      if (directorId) {
        const directionGroup = getDirectionGroup()
        const directionMembers = await groupMembers(directionGroup)
        if (directionMembers.some(entry => entry.memberType === 'PERSON' && entry.id === directorId)) {
          const otherOffices = (await listOffices()).filter(item => item.id !== office.id)
          const groups = await personGroups(directorId)
          const groupIds = new Set(groups.map(item => item.id))
          const mappedDependencies = new Set(Object.values(settings.groupMappings?.dependencies || {}).flat())
          const retainsDirectorAuthority = otherOffices.some(item => item.directorOficina === directorId ||
            !item.directorOficina && mappedDependencies.has(item.grupoOficina) && groupIds.has(item.grupoOficina))
          if (!retainsDirectorAuthority) await removeGroupMember(directionGroup, directorId)
        }
        await removeGroupMember(office.grupoOficina, directorId)
      }
      await request(`${CORE}/nodes/${encodeURIComponent(office.id)}`, { method: 'PUT', body: { properties: {
        'gdo:oficinaActiva': false, 'gdo:directorOficina': null,
      } } })
      const verified = mapOffice(await getNode(office.id), officesParentId)
      if (verified.oficinaActiva !== false || verified.directorOficina) fail('ADMIN_GENERAL_OFFICE_OUTCOME_UNKNOWN', 502)
      await appendAudit({ ...operation, phase: 'COMPLETADA', result: 'COMPLETADA' })
      return verified
    } catch (error) {
      try { await appendAudit({ ...operation, phase: 'PARCIAL', result: 'REVISION_REQUERIDA', detail: error.code || 'ERROR' }) } catch { /* keep uncertainty recorded as an open operation */ }
      throw error
    }
  }

  async function getPerson(id) {
    return request(CORE + '/people/' + encodeURIComponent(id) + '?include=capabilities').then(body => {
      if (typeof body?.entry?.id !== 'string') fail('ADMIN_GENERAL_DIRECTORY_RESPONSE_INVALID', 502)
      return body.entry
    }).catch(error => {
      if (error.status === 404) return null
      throw error
    })
  }

  async function localUserOffices() {
    const offices = await listOffices()
    const eligible = await mapConcurrent(offices, 4, async office => ({
      code: office.codigoOficina, name: office.nombreOficina,
      eligible: writesReady && await managedGroup(office, await memberEntries(office)),
    }))
    return eligible.filter(office => office.eligible).map(({ code, name }) => ({ code, name }))
  }

  async function listUsers(query = {}, readHierarchy) {
    const search = query.search === undefined ? '' : text(query.search, 120, 'ADMIN_GENERAL_QUERY_INVALID')
    const skip = query.skip === undefined ? 0 : Number(query.skip)
    const limit = query.limit === undefined ? 25 : Number(query.limit)
    const originFilter = query.origin || ''
    const statusFilter = query.status || ''
    const officeFilter = query.office || ''
    if (!Number.isSafeInteger(skip) || skip < 0 || skip > 1000000 ||
        !Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
        !['', 'local', 'institutional', 'unknown'].includes(originFilter) ||
        !['', 'enabled', 'disabled', 'unknown'].includes(statusFilter) ||
        typeof officeFilter !== 'string' || officeFilter.length > 32) fail('ADMIN_GENERAL_QUERY_INVALID', 400)
    const [offices, auditEvents] = await Promise.all([listOffices(), listAudit()])
    const directory = new Map()
    for (const [code, ids] of Object.entries(settings.groupMappings?.dependencies || {})) {
      directory.set(code.toUpperCase(), { code: code.toUpperCase(), name: code, groups: [ids].flat() })
    }
    for (const office of offices) {
      const code = office.codigoOficina.toUpperCase()
      directory.set(code, { code, name: office.nombreOficina, groups: [...(directory.get(code)?.groups || []), office.grupoOficina] })
    }
    const localMarkers = new Map()
    for (const { properties } of auditEvents) {
      if (properties['gdo:accionAdministrativa'] !== localUserAction + ':CUENTA_CREADA' ||
          properties['gdo:resultadoOperacion'] !== 'CUENTA_CREADA') continue
      try {
        const { detail } = JSON.parse(properties['gdo:detalleOperacion'])
        if (typeof detail === 'string' && /^UAC-(PILOTO|LOCAL):/.test(detail)) localMarkers.set(properties['gdo:usuarioAfectado'], detail)
      } catch { /* An incomplete event cannot establish origin. */ }
    }
    const params = new URLSearchParams({ skipCount: String(skip), maxItems: String(limit), orderBy: 'id ASC' })
    if (search) params.set('term', search)
    // Read a complete pilot identifier directly, including accounts not yet visible to the search index.
    const login = institutionalMode(settings) ? /^(?:PILOTO_)?[a-z0-9][a-z0-9._-]*$/ : /^PILOTO_[a-z0-9][a-z0-9._-]*$/
    const exact = skip === 0 && login.test(search) ? await getPerson(search) : null
    const result = exact ? { entries: [{ entry: exact }], pagination: { hasMoreItems: false } }
      : (await request(CORE + (search ? '/queries/people?' : '/people?') + params))?.list
    if (!Array.isArray(result?.entries) || typeof result.pagination?.hasMoreItems !== 'boolean' ||
        result.pagination.hasMoreItems && result.entries.length === 0 ||
        result.entries.some(row => typeof row?.entry?.id !== 'string')) fail('ADMIN_GENERAL_DIRECTORY_RESPONSE_INVALID', 502)
    const ids = [...new Set(result.entries.map(row => row.entry.id))]
    const hierarchy = readHierarchy && ids.length ? await readHierarchy().catch(() => null) : null
    const units = new Map((hierarchy?.units || []).map(unit => [unit.id, unit]))
    const assignments = new Map()
    for (const item of hierarchy?.assignments || []) {
      if (!ids.includes(item.userId)) continue
      const list = assignments.get(item.userId) || []
      list.push(item)
      assignments.set(item.userId, list)
    }
    const users = await mapConcurrent(ids, 5, async id => {
      const [person, groups] = await Promise.all([getPerson(id), personGroups(id)])
      if (!person) return null
      const authorities = new Set(groups.map(group => group.id))
      const dependencies = [...directory.values()].filter(office => office.groups.some(group => authorities.has(group)))
      const functions = Object.entries(settings.groupMappings?.functions || {})
        .filter(([, groupsForRole]) => [groupsForRole].flat().some(group => authorities.has(group))).map(([role]) => role)
      const localMarker = localMarkers.get(person.id)
      const origin = localMarker && person.description === localMarker ? 'local' : 'unknown'
      const summary = personSummary(person)
      const status = summary.enabled === null ? 'unknown' : summary.enabled ? 'enabled' : 'disabled'
      if (originFilter && originFilter !== origin || statusFilter && statusFilter !== status ||
          officeFilter && (officeFilter === unassignedOffice ? dependencies.length !== 0 : !dependencies.some(office => office.code === officeFilter))) return null
      const role = dependencies.length === 1 && functions.length === 1 ? functions[0] : null
      const bindings = (assignments.get(id) || []).filter(item => role === item.role &&
        item.dependency?.toUpperCase() === dependencies[0]?.code && units.has(item.unitId))
      const unit = bindings.length === 1 ? units.get(bindings[0].unitId) : null
      return { ...summary, origin, status, offices: dependencies.map(({ code, name }) => ({ code, name })),
        role, unit: unit ? { id: unit.id, name: unit.name } : null }
    })
    return { users: users.filter(Boolean), offices: [...directory.values()].map(({ code, name }) => ({ code, name })),
      next: result.pagination.hasMoreItems ? skip + result.entries.length : null }
  }

  async function createLocalUser(input, actorId) {
    assertWritable()
    if (actorId !== cfg.pilotUserId || (institutionalMode(settings)
      ? !institutionalTargetApproved(settings) || cfg.expectedTarget !== settings.alfrescoTarget
      : settings.alfrescoTarget !== 'https://alfresco-dev.uandina.edu.pe')) {
      fail('ADMIN_GENERAL_FORBIDDEN', 403)
    }
    const username = text(input?.username, 56, 'ADMIN_GENERAL_USERNAME_INVALID').toLowerCase()
    const alias = institutionalMode(settings) ? username : username.replace(/^piloto_/, '')
    if (!/^[a-z0-9][a-z0-9._-]*$/.test(alias)) fail('ADMIN_GENERAL_USERNAME_INVALID', 400)
    const id = institutionalMode(settings) ? alias : 'PILOTO_' + alias
    if (institutionalMode(settings) && (id.startsWith('piloto_') ||
        ['admin', 'administrator', 'guest', 'system', actorId, settings.distributionService?.username,
          settings.hierarchyService?.username, settings.responseTimes?.username, ...(settings.technicalUserIds || [])]
          .some(value => value?.toLowerCase() === id))) fail('ADMIN_GENERAL_USERNAME_INVALID', 400)
    const email = text(input?.email, 254, 'ADMIN_GENERAL_EMAIL_INVALID').toLowerCase()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('ADMIN_GENERAL_EMAIL_INVALID', 400)
    if (pendingLocalUsers.has(id) || pendingLocalUsers.has(email)) fail('ADMIN_GENERAL_USER_CREATION_PENDING', 409)
    pendingLocalUsers.add(id)
    pendingLocalUsers.add(email)
    try { return await applyLocalUserCreation(input, actorId, id, alias, email) }
    finally { pendingLocalUsers.delete(id); pendingLocalUsers.delete(email) }
  }

  async function applyLocalUserCreation(input, actorId, id, alias, email) {
    const firstName = text(input?.firstName, 100, 'ADMIN_GENERAL_PERSON_NAME_INVALID')
    const lastName = text(input?.lastName, 100, 'ADMIN_GENERAL_PERSON_NAME_INVALID')
    if (![firstName, lastName].every(name => /\p{L}/u.test(name))) fail('ADMIN_GENERAL_PERSON_NAME_INVALID', 400)
    const operationId = operationKey(input?.operationId)
    const officeCode = input.officeCode ? text(input.officeCode, 32, 'ADMIN_GENERAL_OFFICE_CODE_INVALID').toUpperCase() : unassignedOffice
    const identity = { id, firstName, lastName, email }
    const marker = (institutionalMode(settings) ? 'UAC-LOCAL:' : 'UAC-PILOTO:') + createHash('sha256').update(JSON.stringify([operationId, actorId, identity])).digest('hex')
    const audit = { operationId, action: localUserAction, officeCode, actorId, affectedUser: id, after: JSON.stringify(identity) }
    const intent = { ...audit, phase: 'INICIADA', result: 'INICIADA', detail: marker }
    let person = await getPerson(id)
    if (person) {
      if (person.id !== id || person.description !== marker || !await appendAudit({ ...intent, existingOnly: true })) {
        fail('ADMIN_GENERAL_USER_DUPLICATE', 409)
      }
    } else {
      if (typeof input.password !== 'string' || input.password.length < 12 || input.password.length > 128 ||
          !input.password.trim() || /[\u0000-\u001f\u007f]/.test(input.password) ||
          [id.toLowerCase(), alias, email].includes(input.password.toLowerCase())) fail('ADMIN_GENERAL_PASSWORD_POLICY', 400)
      if (input.password !== input.passwordConfirmation) fail('ADMIN_GENERAL_PASSWORD_MISMATCH', 400)
      const [sameAlias, sameEmailId, history] = await Promise.all([getPerson(alias), getPerson(email), listAudit()])
      if (sameAlias || sameEmailId || history.some(({ properties: props }) => {
        if (props['gdo:accionAdministrativa'] !== localUserAction + ':CUENTA_CREADA') return false
        try { return JSON.parse(props['gdo:valorNuevo']).email === email }
        catch { return false }
      })) fail('ADMIN_GENERAL_USER_DUPLICATE', 409)
      if (officeCode !== unassignedOffice) {
        const office = await resolveOffice(officeCode)
        if (!await managedGroup(office, await memberEntries(office))) fail('ADMIN_GENERAL_GROUP_OWNERSHIP_UNVERIFIED', 403)
      }
      await appendAudit(intent)
      try {
        await request(CORE + '/people', { method: 'POST', body: { ...identity, password: input.password, enabled: true, description: marker } })
      } catch (error) {
        if ([400, 401, 403, 422].includes(error.status)) {
          const code = [401, 403].includes(error.status) ? 'ADMIN_GENERAL_ALFRESCO_FORBIDDEN' : 'ADMIN_GENERAL_ALFRESCO_ACCOUNT_REJECTED'
          await appendAudit({ ...audit, phase: 'RECHAZADA', result: 'RECHAZADA', detail: code })
          fail(code, [401, 403].includes(error.status) ? 403 : 400)
        }
        person = await getPerson(id)
        if (!person || person.id !== id || person.description !== marker) {
          try { await appendAudit({ ...audit, phase: 'ALTA_NO_CONFIRMADA', result: 'REVISION_REQUERIDA', detail: 'ADMIN_GENERAL_USER_OUTCOME_UNKNOWN' }) }
          catch { /* The original intent remains available for reconciliation. */ }
          fail('ADMIN_GENERAL_USER_OUTCOME_UNKNOWN', 503)
        }
      }
      person ??= await getPerson(id)
    }
    if (person?.id !== id || person.description !== marker || person.enabled !== true || person.capabilities?.isAdmin !== false) {
      fail('ADMIN_GENERAL_USER_OUTCOME_UNKNOWN', 503)
    }
    try {
      await appendAudit({ ...audit, phase: 'CUENTA_CREADA', result: 'CUENTA_CREADA', detail: marker })
    } catch { return { user: personSummary(person), result: 'AUDITORIA_PENDIENTE', office: null } }
    if (officeCode !== unassignedOffice) {
      try {
        const membershipOperation = createHash('sha256').update(operationId + ':membership').digest('hex')
        await addParticipant(officeCode, { userId: id, operationId: membershipOperation }, actorId)
      } catch (error) {
        try { await appendAudit({ ...audit, phase: 'PARCIAL', result: 'ASIGNACION_PENDIENTE', detail: error.code || 'ERROR' }) } catch { /* Keep the verified account and report the incomplete operation. */ }
        const membership = await resolveOffice(officeCode).then(memberEntries)
          .then(entries => entries.some(entry => entry.id === id && entry.memberType === 'PERSON') ? 'PRESENTE' : 'AUSENTE')
          .catch(() => 'NO_VERIFICADA')
        return { user: personSummary(person), result: 'ASIGNACION_PENDIENTE',
          office: membership === 'PRESENTE' ? officeCode : null, membership }
      }
    }
    try { await appendAudit({ ...audit, phase: 'COMPLETADA', result: 'COMPLETADA' }) }
    catch { return { user: personSummary(person), result: 'AUDITORIA_PENDIENTE', office: officeCode === unassignedOffice ? null : officeCode } }
    return { user: personSummary(person), result: 'COMPLETADA', office: officeCode === unassignedOffice ? null : officeCode }
  }

  return { capabilities, listOffices, planExistingOfficeLinks, linkExistingOffices, createOffice, provisionOffice, updateOffice, assignDirector,
    directorCandidates, listAudit, assessLegacyLeaseRecovery, getNode, officeMembers, participantCandidates, addParticipant,
    officeRemovalStatus, retireOffice, createLocalUser, listUsers, localUserOffices }
}

function removalOfficeSummary(office) {
  return { id: office?.id || null, code: office?.codigoOficina || '', name: office?.nombreOficina || '',
    acronym: office?.siglaOficina || '', directorId: office?.directorOficina || null,
    directorName: office?.directorDisplayName || office?.directorOficina || 'Sin Director asignado' }
}

function validateNewOffice(input) {
  const acronym = text(input?.siglaOficina, 16, 'ADMIN_GENERAL_OFFICE_ACRONYM_INVALID')
  if (!validAcronym(acronym.toUpperCase())) fail('ADMIN_GENERAL_OFFICE_ACRONYM_INVALID', 400)
  const siglaOficina = acronym.toUpperCase()
  return validateOffice({ ...input, siglaOficina, codigoOficina: siglaOficina, grupoOficina: 'GROUP_GD_' + siglaOficina })
}

export function validateOffice(input) {
  const office = {
    codigoOficina: text(input?.codigoOficina, 32, 'ADMIN_GENERAL_OFFICE_CODE_INVALID'),
    siglaOficina: text(input?.siglaOficina, 16, 'ADMIN_GENERAL_OFFICE_ACRONYM_INVALID'),
    nombreOficina: text(input?.nombreOficina, 160, 'ADMIN_GENERAL_OFFICE_NAME_INVALID'),
    grupoOficina: text(input?.grupoOficina, 160, 'ADMIN_GENERAL_OFFICE_GROUP_INVALID'),
    oficinaActiva: input?.oficinaActiva === true,
  }
  if (!/^[A-Za-z0-9_-]+$/.test(office.codigoOficina) || !/^[A-Za-z0-9_-]+$/.test(office.siglaOficina) ||
      !/^GROUP_[A-Za-z0-9_-]+$/.test(office.grupoOficina) || ['GROUP_ALFRESCO_ADMINISTRATORS', 'GROUP_EVERYONE'].includes(office.grupoOficina)) fail('ADMIN_GENERAL_OFFICE_INPUT_INVALID', 400)
  const descripcion = optional(input?.descripcionOficina, 2000, 'ADMIN_GENERAL_OFFICE_DESCRIPTION_INVALID')
  const director = optional(input?.directorOficina, 160, 'ADMIN_GENERAL_OFFICE_DIRECTOR_INVALID')
  if (descripcion !== undefined) office.descripcionOficina = descripcion
  if (director !== undefined) office.directorOficina = director
  return office
}
