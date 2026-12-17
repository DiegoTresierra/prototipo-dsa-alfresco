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
  if (office.directorOficina == null || office.directorOficina === '') office.directorOficina = undefined
  if (requiredOfficeFields.some(key => office[key] === undefined) || typeof office.oficinaActiva !== 'boolean') fail('ADMIN_GENERAL_OFFICE_PROPERTIES_INVALID', 502)
  return { id: entry.id, name: entry.name, registeredAt: entry.createdAt || null, ...office, allowableOperations: entry.allowableOperations || [] }
}

export function createAdminGeneralService({ settings, authorization, fetchImpl = globalThis.fetch, writesReady = false,
  readAssignments, readUnits, readDispatches, beforeWrite, provisioningReady = false, writeBlockReason = 'ADMIN_GENERAL_PILOT_NOT_READY' }) {
  const cfg = settings.adminGeneral || {}
  const officesParentId = cfg.officesContainerNodeId
  const auditParentId = cfg.auditContainerNodeId
  if (!uuid.test(officesParentId || '') || !uuid.test(auditParentId || '') || officesParentId.toLowerCase() === auditParentId.toLowerCase()) fail('ADMIN_GENERAL_CONTAINERS_REQUIRED', 503)
  if (typeof authorization !== 'string' || !/^(Basic|Bearer)\s+\S+/.test(authorization)) fail('ADMIN_GENERAL_FORBIDDEN', 403)
  const localPasswordMinLength = settings.dispatchPilot?.environment === 'dev' &&
    settings.alfrescoTarget === 'https://alfresco-dev.uandina.edu.pe' && cfg.expectedTarget === settings.alfrescoTarget &&
    cfg.localPasswordMinLength === 6 ? 6 : 12

  function assertWritable() {
    if (writesReady !== true) fail('ADMIN_GENERAL_WRITES_NOT_READY', 503)
  }

  async function request(path, { method = 'GET', body, requestAuthorization = authorization } = {}) {
    if (method !== 'GET') await beforeWrite?.()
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
    // A failed dependency only closes operations that actually require it.
    const [offices, audit] = await Promise.all([
      assertContainer(officesParentId, 'Oficinas_Institucionales').catch(() => null),
      assertContainer(auditParentId, 'Auditoria_Administrativa').catch(() => null),
    ])
    const [officeModel, auditModel] = await Promise.all(['gdo_oficina', 'gdo_eventoAdministrativo'].map(
      name => verifyModels(name).then(() => true, () => false)))
    const ready = writesReady === true
    const auditAppendAllowed = auditModel && audit?.allowableOperations?.includes('create') === true
    const officesRead = Boolean(offices && officeModel && audit && auditModel)
    const writableOffice = ready && officesRead && auditAppendAllowed
    const officeContainerCreateAllowed = offices?.allowableOperations?.includes('create') === true
    const directionGroups = [cfg.groupMappings?.functions?.direccion ?? settings.groupMappings?.functions?.direccion].flat().filter(Boolean)
    let generalUserCount = null
    let groupWritable = false
    try {
      const { users, group } = await generalUsersMembership()
      generalUserCount = users.size
      groupWritable = group.allowableOperations === undefined || group.allowableOperations?.includes('update') === true
    } catch { /* Unavailable is not an empty group. */ }
    let directorGroupReady = directionGroups.length === 1 && /^GROUP_[A-Za-z0-9_-]+$/.test(directionGroups[0])
    if (directorGroupReady) {
      try {
        await assertWritableDirectionGroup(directionGroups[0])
        await groupUserMembership(directionGroups[0], directorMembers)
      } catch { directorGroupReady = false }
    }
    const registryReadable = (directorGroupReady || provisioningReady) && await officeDirectorRegistryReadable()
    const directorRegistryReady = directorGroupReady && registryReadable
    const generalUsersGroupReady = generalUserCount !== null
    return {
      generalUserCount,
      officesRead, usersRead: generalUsersGroupReady, auditRead: Boolean(audit),
      officeContainerCreateAllowed, auditAppendAllowed, generalUsersGroupReady, groupWritable,
      userCreate: ready && generalUsersGroupReady && groupWritable && auditAppendAllowed,
      pilotLeaseReady: ready,
      localPasswordMinLength,
      institutionalAccounts: institutionalMode(settings),
      officeCreate: writableOffice && officeContainerCreateAllowed,
      linkExistingOffices: writableOffice && officeContainerCreateAllowed,
      officeEdit: writableOffice,
      officeActivate: writableOffice && provisioningReady && registryReadable,
      membershipManage: writableOffice && generalUsersGroupReady,
      officeRetire: writableOffice,
      directorAssign: writableOffice && generalUsersGroupReady && directorRegistryReady,
      auditAppend: ready && auditAppendAllowed,
      writeBlockReason: ready ? null : writeBlockReason,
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
  async function verifyModels(only) {
    for (const [name, required] of [['gdo_oficina', officeFields], ['gdo_eventoAdministrativo', [
      'accionAdministrativa', 'usuarioResponsable', 'oficinaAfectada', 'usuarioAfectado',
      'fechaOperacion', 'valorAnterior', 'valorNuevo', 'resultadoOperacion', 'detalleOperacion',
    ]]]) {
      if (only && only !== name) continue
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
  // The record and its group remain reserved, even after retirement.
  async function operationalOffices() {
    return (await administrativeCatalog()).offices
  }

  async function administrativeCatalog() {
    const [offices, events] = await Promise.all([listOffices(), listAudit()])
    return excludeRetired(offices, events)
  }

  function excludeRetired(offices, events) {
    const retired = new Set(events.filter(({ properties: p }) =>
      p['gdo:accionAdministrativa'] === 'RETIRAR_OFICINA:COMPLETADA' &&
      p['gdo:resultadoOperacion'] === 'COMPLETADA').map(({ properties: p }) => p['gdo:oficinaAfectada']))
    return { offices: offices.filter(office => !retired.has(office.codigoOficina)), retired }
  }

  async function appendAudit({ operationId, batchId, phase, action, officeCode, actorId, affectedUser = '', before = '', after = '', result, detail = '', existingOnly = false }) {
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
        'gdo:detalleOperacion': JSON.stringify({ operationId, phase, detail, ...(batchId ? { batchId } : {}) }),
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
    return registerOffice(input, actorId)
  }

  async function registerOffice(input, actorId, { existingOfficeLink = false } = {}) {
    assertWritable()
    const office = existingOfficeLink ? validateOffice(input) : validateNewOffice(input)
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
      if (sameCode.directorOficina) await verifyRegisteredDirector(sameCode)
      await appendAudit({ ...audit, phase: 'COMPLETADA', result: 'COMPLETADA' })
      if (sameCode.directorOficina) await appendAudit({ operationId: directorOperationKey(operationId), phase: 'COMPLETADA', action: 'DESIGNAR_DIRECTOR',
        officeCode: code, actorId, affectedUser: sameCode.directorOficina, after: JSON.stringify({ officeCode: code, directorId: sameCode.directorOficina }), result: 'COMPLETADA' })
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
        const expectedDirectorOnly = Boolean(office.directorOficina) && existingPeople?.length === 1 && existingPeople[0].memberType === 'PERSON' &&
          existingPeople[0].id === office.directorOficina && members.pagination?.hasMoreItems === false
        if (!existingPeople || members.pagination?.hasMoreItems !== false && !expectedDirectorOnly ||
            existingPeople.length && !expectedDirectorOnly) fail('ADMIN_GENERAL_GROUP_NOT_EMPTY', 409)
        await appendAudit({ ...audit, phase: 'GRUPO_CREADO', result: 'GRUPO_CREADO', detail: displayName })
      }
      if (!existingOfficeLink && office.directorOficina) {
        const director = await validateDirectorCandidate(office.directorOficina, code, { creating: true })
        if (!director) fail('ADMIN_GENERAL_DIRECTOR_INVALID', 409)
        const directionGroup = getDirectionGroup()
        await assertWritableDirectionGroup(directionGroup)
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
      if (officeFields.some(key => verified[key] !== office[key])) fail('ADMIN_GENERAL_OFFICE_OUTCOME_UNKNOWN', 502)
      if (!existingOfficeLink && verified.directorOficina) await verifyRegisteredDirector(verified)
      await appendAudit({ operationId, phase: 'COMPLETADA', action, officeCode: office.codigoOficina, actorId, after: JSON.stringify(office), result: 'COMPLETADA' })
      if (!existingOfficeLink && verified.directorOficina) await appendAudit({ operationId: directorOperationKey(operationId), phase: 'COMPLETADA', action: 'DESIGNAR_DIRECTOR',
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
    if (!(await operationalOffices()).some(item => item.id === id)) fail('ADMIN_GENERAL_OFFICE_NOT_FOUND', 404)
    const others = (await listOffices()).filter(item => item.id !== id)
    if (others.some(item => item.codigoOficina.toUpperCase() === updated.codigoOficina.toUpperCase() || item.siglaOficina.toUpperCase() === updated.siglaOficina.toUpperCase())) fail('ADMIN_GENERAL_OFFICE_DUPLICATE', 409)
    const operationId = operationKey(input.operationId || randomUUID())
    await appendAudit({ operationId, phase: 'INICIADA', action: updated.oficinaActiva === current.oficinaActiva ? 'EDITAR_OFICINA' : updated.oficinaActiva ? 'ACTIVAR_OFICINA' : 'DESACTIVAR_OFICINA', officeCode: updated.codigoOficina, actorId, before: JSON.stringify(current), after: JSON.stringify(updated), result: 'INICIADA' })
    try {
      await request(`${CORE}/nodes/${encodeURIComponent(id)}`, { method: 'PUT', body: { properties: {
        'gdo:nombreOficina': updated.nombreOficina, 'gdo:descripcionOficina': updated.descripcionOficina ?? null,
      } } })
      const verified = mapOffice(await getNode(id), officesParentId)
      if (verified.nombreOficina !== updated.nombreOficina || (verified.descripcionOficina || '') !== (updated.descripcionOficina || '')) {
        fail('ADMIN_GENERAL_OFFICE_OUTCOME_UNKNOWN', 502)
      }
      await appendAudit({ operationId, phase: 'COMPLETADA', action: 'EDITAR_OFICINA', officeCode: updated.codigoOficina, actorId, before: JSON.stringify(current), after: JSON.stringify(updated), result: 'COMPLETADA' })
      return verified
    } catch (error) {
      try { await appendAudit({ operationId, phase: 'PARCIAL', action: 'EDITAR_OFICINA', officeCode: updated.codigoOficina, actorId, before: JSON.stringify(current), after: JSON.stringify(updated), result: 'REVISIÓN_REQUERIDA', detail: error.code || 'ERROR' }) } catch { /* preserve uncertainty */ }
      throw error
    }
  }

  async function verifyRegisteredDirector(office) {
    const groups = await Promise.all([office.grupoOficina, getDirectionGroup()].map(groupMembers))
    if (groups.some(members => !members.some(member => member.memberType === 'PERSON' && member.id === office.directorOficina))) {
      fail('ADMIN_GENERAL_DIRECTOR_MEMBERSHIP_OUTCOME_UNKNOWN', 502)
    }
  }

  function getDirectionGroup() {
    const groups = [settings.groupMappings?.functions?.direccion].flat().filter(Boolean)
    if (groups.length !== 1 || !/^GROUP_[A-Za-z0-9_-]+$/.test(groups[0])) fail('ADMIN_GENERAL_DIRECTOR_GROUP_UNAVAILABLE', 503)
    return groups[0]
  }

  async function assertWritableDirectionGroup(groupId) {
    const group = (await request(CORE + '/groups/' + encodeURIComponent(groupId) + '?include=zones,parentIds'))?.entry
    if (group?.id !== groupId || !Array.isArray(group.zones) || !group.zones.includes('AUTH.ALF') ||
        group.zones.some(zone => !['AUTH.ALF', 'APP.DEFAULT'].includes(zone))) {
      fail('ADMIN_GENERAL_DIRECTOR_GROUP_UPDATE_FORBIDDEN', 403)
    }
  }

  async function groupMembers(groupId) {
    try {
      const entries = await pageEntries(`${CORE}/groups/${encodeURIComponent(groupId)}/members`)
      if (entries.some(entry => !['PERSON', 'GROUP'].includes(entry.memberType))) fail('ADMIN_GENERAL_DIRECTORY_RESPONSE_INVALID', 502)
      return entries
    } catch (error) {
      if (error.status !== 403) throw error
      return classicMembers(groupId)
    }
  }

  async function classicMembers(groupId) {
    const users = new Map()
    let skipCount = 0
    let expectedTotal
    do {
      const query = new URLSearchParams({ maxItems: '100', skipCount: String(skipCount) })
      const payload = await request(`/alfresco/service/api/groups/${encodeURIComponent(groupId.slice(6))}/children?${query}`)
      const { data, paging } = payload || {}
      if (!Array.isArray(data) || !Number.isSafeInteger(paging?.totalItems) || paging.totalItems < 0 ||
          paging.skipCount !== skipCount || data.length > 100 ||
          expectedTotal !== undefined && expectedTotal !== paging.totalItems) fail('ADMIN_GENERAL_DIRECTORY_RESPONSE_INVALID', 502)
      expectedTotal = paging.totalItems
      for (const member of data) {
        if (!member || !['USER', 'GROUP'].includes(member.authorityType) ||
            typeof member.shortName !== 'string' || !member.shortName) fail('ADMIN_GENERAL_DIRECTORY_RESPONSE_INVALID', 502)
        const id = member.authorityType === 'GROUP' && !member.shortName.startsWith('GROUP_')
          ? 'GROUP_' + member.shortName : member.shortName
        const memberType = member.authorityType === 'USER' ? 'PERSON' : 'GROUP'
        const key = `${memberType}:${id}`
        if (users.has(key)) fail('ADMIN_GENERAL_DIRECTORY_RESPONSE_INVALID', 502)
        users.set(key, { id, memberType, displayName: member.displayName?.trim() || id })
      }
      skipCount += data.length
      if (skipCount > expectedTotal || !data.length && skipCount < expectedTotal || skipCount > 10000) {
        fail('ADMIN_GENERAL_DIRECTORY_RESPONSE_INVALID', 502)
      }
    } while (skipCount < expectedTotal)
    return [...users.values()]
  }

  function generalUsersGroupId() {
    const id = cfg.generalUsersGroupId
    if (id !== 'GROUP_GD_UAC_USUARIOS') fail('ADMIN_GENERAL_USERS_GROUP_REQUIRED', 503)
    return id
  }

  async function generalUsersGroupDetails() {
    const id = generalUsersGroupId()
    let group
    try { group = (await request(`${CORE}/groups/${encodeURIComponent(id)}?include=zones,parentIds`))?.entry }
    catch (error) {
      if (error.status === 404) fail('ADMIN_GENERAL_USERS_GROUP_NOT_FOUND', 503)
      throw error
    }
    if (group?.id !== id || group.displayName !== 'Usuarios de Gestión Documental UAC') {
      fail('ADMIN_GENERAL_USERS_GROUP_INVALID', 503)
    }
    return group
  }

  async function groupUserMembership(rootGroupId, readMembers = groupMembers) {
    const users = new Map()
    const visited = new Set()
    const active = new Set()
    async function visit(groupId, depth) {
      if (active.has(groupId)) fail('ADMIN_GENERAL_GROUP_CYCLE', 503)
      if (visited.has(groupId)) return
      if (visited.size >= 500 || depth > 20) fail('ADMIN_GENERAL_GROUP_TREE_LIMIT', 503)
      active.add(groupId)
      const entries = await readMembers(groupId)
      for (const member of entries) {
        if (member.memberType === 'PERSON') {
          const membership = users.get(member.id) || { id: member.id, direct: false, viaGroups: [] }
          membership.direct ||= groupId === rootGroupId
          if (!membership.viaGroups.includes(groupId)) membership.viaGroups.push(groupId)
          users.set(member.id, membership)
        } else if (member.memberType === 'GROUP') {
          if (!/^GROUP_[A-Za-z0-9_-]+$/.test(member.id)) fail('ADMIN_GENERAL_DIRECTORY_RESPONSE_INVALID', 502)
          await visit(member.id, depth + 1)
        } else fail('ADMIN_GENERAL_DIRECTORY_RESPONSE_INVALID', 502)
      }
      active.delete(groupId)
      visited.add(groupId)
    }
    await visit(rootGroupId, 0)
    return users
  }

  async function generalUsersMembership() {
    const group = await generalUsersGroupDetails()
    return { group, users: await groupUserMembership(group.id, directorMembers) }
  }

  async function requireGeneralUsersMember(userId, membershipSnapshot) {
    const membership = membershipSnapshot || await generalUsersMembership()
    if (!membership.users.has(userId)) fail('ADMIN_GENERAL_USER_NOT_IN_GENERAL_GROUP', 403)
    return membership.users.get(userId)
  }

  async function ensureDirectGeneralUsersMember(userId) {
    const { group, users } = await generalUsersMembership()
    if (!users.get(userId)?.direct) {
      // A lost response may follow a committed membership. Never repeat the POST here.
      try {
        await request(`${CORE}/groups/${encodeURIComponent(group.id)}/members`, {
          method: 'POST', body: { id: userId, memberType: 'PERSON' },
        })
      } catch { /* Only an independent read can establish the result. */ }
      if (!(await generalUsersMembership()).users.get(userId)?.direct) {
        fail('ADMIN_GENERAL_GENERAL_GROUP_MEMBERSHIP_PENDING', 503)
      }
    }
    return { id: group.id, direct: true }
  }

  async function ensureGroupMember(groupId, userId) {
    const group = (await request(`${CORE}/groups/${encodeURIComponent(groupId)}?include=zones,parentIds`))?.entry
    if (group?.id !== groupId) fail('ADMIN_GENERAL_DIRECTOR_GROUP_UNAVAILABLE', 503)
    const path = `${CORE}/groups/${encodeURIComponent(groupId)}/members`
    const current = await directorMembers(groupId)
    if (!current.some(entry => entry.memberType === 'PERSON' && entry.id === userId)) {
      await request(path, { method: 'POST', body: { id: userId, memberType: 'PERSON' } })
    }
    if (!(await directorMembers(groupId)).some(entry => entry.memberType === 'PERSON' && entry.id === userId)) {
      fail('ADMIN_GENERAL_DIRECTOR_MEMBERSHIP_OUTCOME_UNKNOWN', 502)
    }
  }

  async function removeGroupMember(groupId, userId, readMembers = groupMembers) {
    const group = (await request(`${CORE}/groups/${encodeURIComponent(groupId)}?include=zones,parentIds`))?.entry
    if (group?.id !== groupId) fail('ADMIN_GENERAL_DIRECTOR_GROUP_UNAVAILABLE', 503)
    const members = await readMembers(groupId)
    if (!members.some(entry => entry.memberType === 'PERSON' && entry.id === userId)) return
    await request(`${CORE}/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(userId)}`, { method: 'DELETE' })
    if ((await readMembers(groupId)).some(entry => entry.memberType === 'PERSON' && entry.id === userId)) {
      fail('ADMIN_GENERAL_DIRECTOR_MEMBERSHIP_OUTCOME_UNKNOWN', 502)
    }
  }

  // Some Alfresco v1 responses report an empty page even for populated groups.
  // Use the paginated authority tree for the entire assignment, including revalidation.
  const directorMembers = settings.distributionService?.username ? classicMembers : groupMembers

  async function directorDirectory(offices) {
    const byGroup = new Map()
    const add = (id, type, value) => {
      if (!id) return
      if (!byGroup.has(id)) byGroup.set(id, { offices: [], roles: [] })
      byGroup.get(id)[type].push(value)
    }
    for (const office of offices) add(office.grupoOficina, 'offices', office.codigoOficina)
    for (const mapping of [settings.officeGroupIds, settings.groupMappings?.dependencies]) {
      for (const [code, ids] of Object.entries(mapping || {})) {
        for (const id of [ids].flat()) add(id, 'offices', code.toUpperCase())
      }
    }
    for (const [role, ids] of Object.entries(settings.groupMappings?.functions || {})) {
      for (const id of [ids].flat()) add(id, 'roles', role)
    }
    if (directorMembers === classicMembers) {
      for (const id of ['GROUP_ALFRESCO_ADMINISTRATORS', cfg.administratorsGroupId].filter(Boolean)) {
        if (!byGroup.has(id)) byGroup.set(id, { offices: [], roles: [] })
      }
    }
    if (cfg.generalUsersGroupId !== 'GROUP_GD_UAC_USUARIOS') fail('ADMIN_GENERAL_USERS_GROUP_INVALID', 503)
    const general = await generalUsersMembership()
    if (general.users.size) await mapConcurrent([...byGroup.keys()], 4, async id => {
      byGroup.get(id).members = await groupUserMembership(id, directorMembers)
    })
    return { general, byGroup }
  }

  async function directorGroups(id, directory) {
    // The classic tree already covers every office, function and reserved group.
    // The public per-person endpoint can deny access even for readable groups.
    const ids = new Set(directorMembers === classicMembers ? [] : (await personGroups(id)).map(group => group.id))
    for (const [group, info] of directory.byGroup) if (info.members?.has(id)) ids.add(group)
    return [...ids].map(id => ({ id }))
  }

  async function validateDirectorCandidate(userId, officeCode, { creating = false, offices: knownOffices,
    assignments: knownAssignments, dispatches: knownDispatches, groups: knownGroups,
    generalUsers: knownGeneralUsers, person: knownPerson } = {}) {
    const id = text(userId, 160, 'ADMIN_GENERAL_OFFICE_DIRECTOR_REQUIRED')
    await requireGeneralUsersMember(id, knownGeneralUsers)
    const person = knownPerson || await getPerson(id)
    if (person && person.id !== id) fail('ADMIN_GENERAL_DIRECTORY_RESPONSE_INVALID', 502)
    const serviceIds = [settings.distributionService?.username, settings.hierarchyService?.username,
      settings.responseTimes?.username, cfg.pilotUserId, 'Admin_ALF', ...(settings.technicalUserIds || [])].filter(Boolean).map(value => value.toLowerCase())
    if (!person || person.enabled !== true || person.capabilities?.isAdmin === true || serviceIds.includes(id.toLowerCase())) {
      fail('ADMIN_GENERAL_DIRECTOR_INVALID', 409)
    }
    const offices = knownOffices || await listOffices()
    if (offices.some(office => office.codigoOficina.toUpperCase() !== officeCode.toUpperCase() && office.directorOficina === id)) {
      fail('ADMIN_GENERAL_DIRECTOR_ALREADY_ASSIGNED', 409)
    }
    const groups = knownGroups || await personGroups(id)
    if (groups.some(group => group.id === 'GROUP_ALFRESCO_ADMINISTRATORS' || group.id === cfg.administratorsGroupId)) {
      fail('ADMIN_GENERAL_DIRECTOR_INVALID', 409)
    }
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

  const directorCandidates = (search, officeCode) => officeCandidates(search, officeCode)
  const participantCandidates = (code, search) => officeCandidates(search, code, { participant: true })

  function participantRestriction({ id, groups, roles, memberships, dispatches, assignments, offices }) {
    if (memberships.size || offices.some(o => o.directorOficina === id)) return 'ADMIN_GENERAL_PARTICIPANT_OTHER_OFFICE'
    if (groups.some(group => group.id === cfg.administratorsGroupId || group.id === 'GROUP_ALFRESCO_ADMINISTRATORS')) {
      return 'ADMIN_GENERAL_RESERVED_ADMIN_ACCOUNT'
    }
    if (roles.size || assignments.some(item => item.userId === id && item.active !== false && item.status !== 'INACTIVA') ||
        pendingDocuments(dispatches, id)) return 'ADMIN_GENERAL_PARTICIPANT_RESPONSIBILITIES'
    return null
  }

  function pendingDocuments(records, id) {
    const outstanding = recipients => !Array.isArray(recipients) || !recipients.length ||
      recipients.some(item => !['ATENDIDO', 'ANULADO', 'CERRADO'].includes(item.status))
    return records.some(record => record.senderUserId === id && outstanding(record.recipients) ||
      record.recipients?.some(item => item.userId === id && outstanding([item])))
  }

  async function officeCandidates(search = '', officeCode = '', { participant = false, onlyId } = {}) {
    const normalize = value => value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('es')
    const term = search === '' ? '' : normalize(text(search, 120, 'ADMIN_GENERAL_QUERY_INVALID'))
    const { offices: visible, retired } = await administrativeCatalog()
    const code = officeCode.toUpperCase()
    if (retired.has(code)) fail('ADMIN_GENERAL_OFFICE_NOT_FOUND', 404)
    const offices = retired.size ? await listOffices() : visible
    const target = offices.find(office => office.codigoOficina.toUpperCase() === code)
    if (code && !target) fail('ADMIN_GENERAL_OFFICE_NOT_FOUND', 404)
    const directory = await directorDirectory(offices).catch(() => fail('ADMIN_GENERAL_MEMBERSHIP_UNAVAILABLE', 503))
    const generalUsers = directory.general
    if (onlyId) await requireGeneralUsersMember(onlyId, generalUsers)
    if (!generalUsers.users.size) return []
    const [assignments, dispatches] = await Promise.all([readAssignments?.(), readDispatches?.()])
      .catch(() => fail('ADMIN_GENERAL_DIRECTOR_RESPONSIBILITIES_UNAVAILABLE', 503))
    if (!Array.isArray(assignments) || !Array.isArray(dispatches)) fail('ADMIN_GENERAL_DIRECTOR_RESPONSIBILITIES_UNAVAILABLE', 503)
    const reserved = [settings.distributionService?.username, settings.hierarchyService?.username,
      settings.responseTimes?.username, ...(settings.technicalUserIds || [])].filter(Boolean).map(value => value.toLowerCase())
    const candidates = await mapConcurrent(onlyId ? [onlyId] : [...generalUsers.users.keys()], 5, async id => {
      const person = await getPerson(id)
      if (person && person.id !== id) fail('ADMIN_GENERAL_DIRECTORY_RESPONSE_INVALID', 502)
      const groups = person ? await directorGroups(id, directory).catch(() => fail('ADMIN_GENERAL_MEMBERSHIP_UNAVAILABLE', 503)) : []
      const memberships = new Set()
      const roles = new Set()
      for (const group of groups) {
        const info = directory.byGroup.get(group.id)
        info?.offices.forEach(value => memberships.add(value))
        info?.roles.forEach(value => roles.add(value))
      }
      for (const office of offices) if (office.directorOficina === id) {
        memberships.add(office.codigoOficina)
        roles.add('direccion')
      }
      for (const item of assignments) if (item.userId === id && item.active !== false && item.status !== 'INACTIVA') {
        if (item.role) roles.add(item.role)
        if (item.dependency) memberships.add(item.dependency.toUpperCase())
      }
      const memberOffices = [...memberships].map(value => {
        const office = offices.find(o => o.codigoOficina.toUpperCase() === value)
        return { code: value, name: office?.nombreOficina || value }
      })
      const summary = person ? personSummary(person) : { id, name: id, enabled: null }
      const searchableRoles = participant ? [...roles].map(role => ({
        'jefe-unidad': 'Jefe de unidad Jefatura', direccion: 'Director Dirección', especialista: 'Especialista',
      })[role] || role) : []
      if (term && !normalize([summary.name, id, ...memberOffices.flatMap(o => [o.code, o.name]), ...searchableRoles].join(' ')).includes(term)) return null
      const otherOffice = memberOffices.some(o => o.code !== code)
      let reason = null
      if (participant && memberships.has(code)) reason = 'ADMIN_GENERAL_PARTICIPANT_DUPLICATE'
      else if (id === target?.directorOficina) reason = 'ADMIN_GENERAL_DIRECTOR_UNCHANGED'
      else if (!person) reason = 'ADMIN_GENERAL_ACCOUNT_NOT_FOUND'
      else if (person.enabled !== true) reason = person.enabled === false ? 'ADMIN_GENERAL_ACCOUNT_DISABLED' : 'ADMIN_GENERAL_ACCOUNT_STATUS_UNVERIFIED'
      else if (reserved.includes(id.toLowerCase())) reason = 'ADMIN_GENERAL_TECHNICAL_ACCOUNT'
      else if (person.capabilities?.isAdmin || id.toLowerCase() === 'admin_alf' || id === cfg.pilotUserId) reason = 'ADMIN_GENERAL_RESERVED_ADMIN_ACCOUNT'
      else if (participant) reason = participantRestriction({ id, groups, roles, memberships, dispatches, assignments, offices })
      else {
        try {
          await validateDirectorCandidate(id, code || '__NEW__', {
            creating: !code, offices, assignments, dispatches, groups, generalUsers, person,
          })
        } catch (error) {
          if (error.status !== 409) throw error
          reason = error.code
          if (reason === 'ADMIN_GENERAL_DIRECTOR_ALREADY_ASSIGNED' && !roles.has('direccion')) reason = 'ADMIN_GENERAL_OTHER_OFFICE'
        }
      }
      return { ...summary, status: summary.enabled ? 'enabled' : 'disabled', eligible: !reason,
        preferred: memberships.has(code), offices: memberOffices, roles: [...roles], otherOffice, ineligibilityReason: reason }
    })
    const rank = p => p.eligible ? (!p.offices.length ? 0 : p.preferred ? 1 : 2) : p.otherOffice ? 3 : 4
    return candidates.filter(Boolean).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, 'es') || a.id.localeCompare(b.id))
  }

  async function assignDirector(code, input, actorId) {
    assertWritable()
    const key = text(code, 32, 'ADMIN_GENERAL_OFFICE_CODE_INVALID').toUpperCase()
    const userId = text(input?.directorOficina, 160, 'ADMIN_GENERAL_OFFICE_DIRECTOR_REQUIRED')
    const operationId = operationKey(input?.operationId || randomUUID())
    if (pendingDirectorWrites.size) fail('ADMIN_GENERAL_DIRECTOR_WRITE_PENDING', 409)
    pendingDirectorWrites.add(key)
    try {
      const office = await resolveOffice(key)
      if (!office.id) fail('ADMIN_GENERAL_OFFICE_NOT_FOUND', 404)
      const offices = await listOffices()
      const currentNode = await getNode(office.id)
      if (!currentNode.allowableOperations?.includes('update')) fail('ADMIN_GENERAL_OFFICE_UPDATE_FORBIDDEN', 403)
      if (cfg.documentRootId && !await managedGroup(office, await directorMembers(office.grupoOficina))) {
        fail('ADMIN_GENERAL_GROUP_OWNERSHIP_UNVERIFIED', 403)
      }
      const events = (await listAudit()).filter(({ properties }) =>
        properties['gdo:oficinaAfectada'] === key &&
        /^(CAMBIAR_DIRECTOR|ASIGNAR_DIRECTOR):/.test(properties['gdo:accionAdministrativa'] || ''))
      const actionFor = properties => properties['gdo:accionAdministrativa'].split(':')[0]
      const details = properties => JSON.parse(properties['gdo:detalleOperacion'])
      const completed = new Set(events.filter(({ properties }) =>
        properties['gdo:accionAdministrativa'].endsWith(':COMPLETADA')).map(({ properties }) => details(properties).operationId))
      const intents = events.filter(({ properties }) => properties['gdo:accionAdministrativa'].endsWith(':INICIADA'))
      if (intents.some(({ properties }) => {
        const id = details(properties).operationId
        return id !== operationId && !completed.has(id)
      })) fail('ADMIN_GENERAL_DIRECTOR_WRITE_PENDING', 409)
      const previousIntent = intents.find(({ properties }) => details(properties).operationId === operationId)?.properties
      const storedId = office.directorOficina || ''
      const currentId = previousIntent ? JSON.parse(previousIntent['gdo:valorAnterior']).directorOficina : storedId
      if (previousIntent && (previousIntent['gdo:usuarioResponsable'] !== actorId ||
          previousIntent['gdo:usuarioAfectado'] !== userId ||
          actionFor(previousIntent) !== (currentId ? 'CAMBIAR_DIRECTOR' : 'ASIGNAR_DIRECTOR') ||
          storedId !== currentId && storedId !== userId)) fail('ADMIN_GENERAL_AUDIT_OPERATION_CONFLICT', 409)
      if (previousIntent && completed.has(operationId)) {
        if (storedId !== userId) fail('ADMIN_GENERAL_AUDIT_OPERATION_CONFLICT', 409)
        return office
      }
      if (currentId === userId) fail('ADMIN_GENERAL_DIRECTOR_UNCHANGED', 409)
      if (!previousIntent && input.expectedDirector !== undefined && input.expectedDirector !== storedId) {
        fail('ADMIN_GENERAL_DIRECTOR_CHANGED', 409)
      }
      const directory = await directorDirectory(offices)
      await requireGeneralUsersMember(userId, directory.general)
      const person = await validateDirectorCandidate(userId, key, {
        offices, generalUsers: directory.general, groups: await directorGroups(userId, directory),
      })
      const directionGroup = getDirectionGroup()
      await assertWritableDirectionGroup(directionGroup)
      if (currentId) {
        const assignments = readAssignments ? await readAssignments() : null
        const dispatches = readDispatches ? await readDispatches() : null
        if (!Array.isArray(assignments) || !Array.isArray(dispatches)) fail('ADMIN_GENERAL_DIRECTOR_RESPONSIBILITIES_UNAVAILABLE', 503)
        if (assignments.some(item => item.userId === currentId && item.status !== 'INACTIVA' && item.active !== false) ||
            dispatches.some(record => record.recipients?.some(item => item.userId === currentId && ['ASIGNADO', 'DESPACHADO'].includes(item.status)))) {
          fail('ADMIN_GENERAL_DIRECTOR_RESPONSIBILITIES', 409)
        }
      }
      if (currentId) {
        const previous = directory.byGroup.get(directionGroup)?.members.get(currentId)
        const currentGroups = new Set((await directorGroups(currentId, directory)).map(group => group.id))
        const otherDependencies = Object.entries(settings.groupMappings?.dependencies || {})
          .some(([dependency, groups]) => dependency.toUpperCase() !== key && [groups].flat().some(group => currentGroups.has(group)))
        if (otherDependencies || offices.some(item => item.codigoOficina.toUpperCase() !== key && item.directorOficina === currentId)) {
          fail('ADMIN_GENERAL_DIRECTOR_SHARED_AUTHORITY', 409)
        }
        if (previous?.viaGroups.some(group => group !== directionGroup)) fail('ADMIN_GENERAL_DIRECTOR_INHERITED', 409)
      }
      const before = JSON.stringify({ directorOficina: currentId })
      const after = JSON.stringify({ directorOficina: userId })
      const audit = { operationId, action: currentId ? 'CAMBIAR_DIRECTOR' : 'ASIGNAR_DIRECTOR', officeCode: key,
        actorId, affectedUser: userId, before, after }
      await appendAudit({ ...audit, phase: 'INICIADA', result: 'INICIADA' })
      try {
        await ensureGroupMember(office.grupoOficina, person.id)
        if (currentId) {
          await removeGroupMember(directionGroup, currentId, directorMembers)
          if ((await groupUserMembership(directionGroup, directorMembers)).has(currentId)) {
            fail('ADMIN_GENERAL_DIRECTOR_MEMBERSHIP_OUTCOME_UNKNOWN', 502)
          }
        }
        await ensureGroupMember(directionGroup, person.id)
        if (storedId !== person.id) await request(`${CORE}/nodes/${encodeURIComponent(office.id)}`, { method: 'PUT', body: {
          properties: { 'gdo:directorOficina': person.id },
        } })
        const verified = mapOffice(await getNode(office.id), officesParentId)
        if (verified.directorOficina !== person.id) fail('ADMIN_GENERAL_DIRECTOR_OUTCOME_UNKNOWN', 502)
        if (currentId) await appendAudit({ ...audit, operationId: directorOperationKey(operationId) + '_RET', action: 'RETIRAR_FUNCION_DIRECCION', affectedUser: currentId,
          before: JSON.stringify({ directorOficina: currentId }), after: JSON.stringify({ directorOficina: null }), phase: 'COMPLETADA', result: 'COMPLETADA' })
        await appendAudit({ ...audit, phase: 'COMPLETADA', result: 'COMPLETADA' })
        return verified
      } catch (error) {
        try { await appendAudit({ ...audit, phase: 'PARCIAL', result: 'REVISION_REQUERIDA', detail: error.code || 'ERROR' }) } catch { /* preserve uncertainty */ }
        throw error
      }
    } finally { pendingDirectorWrites.delete(key) }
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
      const groupPhase = action === 'INCORPORAR_GRUPO_GENERAL' &&
        ['GRUPO_GENERAL_INICIADA', 'GRUPO_GENERAL_PARCIAL', 'GRUPO_GENERAL_COMPLETADA'].includes(phase)
      if (action === localUserAction) operation.action = localUserAction
      if ((groupPhase || operation.action === localUserAction) &&
          (operation.affectedUser !== String(properties['gdo:usuarioAfectado'] || '') ||
           operation.officeCode !== String(properties['gdo:oficinaAfectada'] || '') ||
           ![localUserAction, 'INCORPORAR_GRUPO_GENERAL'].includes(action))) operation.invalid = true
      if (!groupPhase && (!phase || !['INICIADA', 'GRUPO_CREADO', 'RECURSOS_VERIFICADOS', 'MEMBRESIAS_VERIFICADAS', 'CUENTA_CREADA', 'COMPLETADA', 'RECHAZADA', 'PARCIAL', 'ALTA_NO_CONFIRMADA'].includes(phase))) operation.invalid = true
      operation.phases.add(phase)
      if (properties['gdo:valorNuevo']) {
        try { operation.expectedAfter = JSON.parse(properties['gdo:valorNuevo']) } catch { operation.invalid = true }
      }
      operations.set(operationId, operation)
    }
    for (const op of operations.values()) {
      if ([...op.phases].some(phase => phase.startsWith('GRUPO_GENERAL_')) &&
          (op.action !== localUserAction || !op.phases.has('CUENTA_CREADA') || !op.phases.has('GRUPO_GENERAL_INICIADA') ||
            op.phases.has('COMPLETADA') && !op.phases.has('GRUPO_GENERAL_COMPLETADA'))) op.invalid = true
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
          if (operation.action === localUserAction) {
            const member = (await generalUsersMembership()).users.get(userId)
            membershipState = member?.direct ? 'MEMBERSHIP_PRESENT' : 'MEMBERSHIP_NOT_DIRECT'
          }
          if (operation.action.includes('PARTICIPANTE') && groupId) {
            const members = await directorMembers(groupId)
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
    const { offices, retired } = await administrativeCatalog()
    if (retired.has(key)) fail('ADMIN_GENERAL_OFFICE_NOT_FOUND', 404)
    const persisted = offices.find(office => office.codigoOficina.toUpperCase() === key)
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
  const personGroups = async id => {
    try { return await pageEntries(CORE + '/people/' + encodeURIComponent(id) + '/groups') }
    catch (error) {
      if (error.status !== 403 || typeof settings.institutionalGroupReader !== 'function') throw error
      const groups = await settings.institutionalGroupReader(id)
      if (!Array.isArray(groups) || groups.some(groupId => typeof groupId !== 'string' || !/^GROUP_[A-Za-z0-9_-]+$/.test(groupId))) {
        fail('ADMIN_GENERAL_DIRECTORY_RESPONSE_INVALID', 502)
      }
      return [...new Set(groups)].map(groupId => ({ id: groupId }))
    }
  }
  const personSummary = person => ({
    id: person.id, name: [person.firstName, person.lastName].filter(Boolean).join(' ') || person.displayName || person.id,
    enabled: typeof person.enabled === 'boolean' ? person.enabled : null,
  })

  async function memberEntries(office) {
    if (directorMembers === classicMembers) return directorMembers(office.grupoOficina)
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
      const members = await directorMembers(groupId)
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

  // Only the current Director's provisioned office may expose an unassigned roster.
  // These people are not document recipients and do not acquire a functional role.
  async function unassignedOfficeMembers(code, directorId) {
    const offices = await listOffices()
    const office = offices.find(item => item.codigoOficina === code)
    if (!office?.oficinaActiva || !directorId || (office.directorOficina !== directorId &&
          !(settings.legacyOfficeCodes?.includes(code) && !office.directorOficina)) ||
        office.grupoOficina !== settings.officeGroupIds?.[code] ||
        ![settings.groupMappings?.dependencies?.[code]].flat().includes(office.grupoOficina)) return []
    const directory = await directorDirectory(offices)
    if (!office.directorOficina && !(await directorGroups(directorId, directory)).some(group =>
      directory.byGroup.get(group.id)?.roles.includes('direccion') &&
      directory.byGroup.get(office.grupoOficina)?.members.has(directorId))) return []
    const members = directory.byGroup.get(office.grupoOficina)?.members
    const ids = [...directory.general.users.keys()].filter(id => id !== directorId && members?.has(id))
    const people = await mapConcurrent(ids, 4, async id => {
      if (offices.some(o => o.directorOficina === id) || [cfg.pilotUserId, 'Admin_ALF', settings.hierarchyService?.username,
        settings.distributionService?.username, settings.responseTimes?.username, ...(settings.technicalUserIds || [])]
        .some(value => value && value.toLowerCase() === id.toLowerCase())) return null
      const groups = await directorGroups(id, directory)
      if (groups.some(group => group.id !== office.grupoOficina && directory.byGroup.has(group.id))) return null
      const person = await getPerson(id)
      if (person?.id !== id || person.enabled !== true || person.capabilities?.isAdmin === true) return null
      return { id, displayName: personSummary(person).name, functionalRole: null }
    })
    return people.filter(Boolean).sort((a, b) => a.displayName.localeCompare(b.displayName, 'es'))
  }

  async function canManageOfficeMembers(office, entries) {
    if (!await managedGroup(office, entries)) return false
    const group = (await request(CORE + '/groups/' + encodeURIComponent(office.grupoOficina) + '?include=zones,parentIds'))?.entry
    // Some Alfresco versions omit allowableOperations on groups. Explicit denial always wins.
    return group?.id === office.grupoOficina && group.zones?.includes('AUTH.ALF') &&
      (group.allowableOperations === undefined || group.allowableOperations?.includes('update') === true)
  }

  async function officeMembers(code, { summary = false } = {}) {
    const office = await resolveOffice(code)
    const entries = await directorMembers(office.grupoOficina)
    const people = await allOfficePeople(office, entries)
    if (office.directorOficina && !people.some(person => person.id === office.directorOficina)) {
      people.push({ id: office.directorOficina, displayName: office.directorDisplayName })
    }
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
    const functionalRoles = Object.create(null)
    if (members.length) {
      for (const [role, groups] of Object.entries(settings.groupMappings?.functions || {})) {
        for (const group of [groups].flat().filter(Boolean)) {
          const assigned = await groupUserMembership(group, directorMembers)
          for (const member of members) if (assigned.has(member.id)) {
            const roles = functionalRoles[member.id] ??= []
            if (!roles.includes(role)) roles.push(role)
          }
        }
      }
    }
    const managed = writesReady && cfg.generalUsersGroupId === 'GROUP_GD_UAC_USUARIOS' && await canManageOfficeMembers(office, entries)
    return { members, functionalRoles, canAdd: managed, canRemove: Boolean(managed && office.oficinaActiva &&
      cfg.documentRootId && settings.officeInboxNodeIds?.[office.codigoOficina]?.porAtender),
      nestedGroups: entries.some(entry => entry.memberType === 'GROUP') }
  }

  async function addParticipant(code, input, actorId) {
    assertWritable()
    if (Object.keys(input || {}).some(key => !['userId', 'operationId', 'batchId'].includes(key))) {
      fail('ADMIN_GENERAL_PARTICIPANT_RESPONSIBILITIES', 403)
    }
    if (cfg.pilotUserId && cfg.pilotUserId !== actorId) fail('ADMIN_GENERAL_FORBIDDEN', 403)
    const userId = text(input?.userId, 160, 'ADMIN_GENERAL_PARTICIPANT_INVALID')
    const key = userId.toLowerCase()
    if (pendingParticipantWrites.has(key)) fail('ADMIN_GENERAL_PARTICIPANT_WRITE_PENDING', 409)
    pendingParticipantWrites.add(key)
    try { return await applyParticipantAddition(code, input, actorId, userId) }
    finally { pendingParticipantWrites.delete(key) }
  }

  async function applyParticipantAddition(code, input, actorId, id) {
    const office = await resolveOffice(code)
    const entries = await directorMembers(office.grupoOficina)
    if (!await canManageOfficeMembers(office, entries)) fail('ADMIN_GENERAL_GROUP_OWNERSHIP_UNVERIFIED', 403)
    if ((await listOffices()).filter(item => item.grupoOficina === office.grupoOficina).length !== 1) {
      fail('ADMIN_GENERAL_GROUP_ALREADY_LINKED', 409)
    }
    const [person] = await officeCandidates('', office.codigoOficina, { participant: true, onlyId: id })
    const alreadyMember = entries.some(entry => entry.memberType === 'PERSON' && entry.id === id)
    if (!person?.eligible && !(alreadyMember && person?.ineligibilityReason === 'ADMIN_GENERAL_PARTICIPANT_DUPLICATE')) {
      fail(person?.ineligibilityReason || 'ADMIN_GENERAL_PARTICIPANT_INVALID', 409)
    }
    const operationId = operationKey(input?.operationId)
    const batchId = input.batchId ? operationKey(input.batchId) : undefined
    const audit = { operationId, batchId, action: 'INCORPORAR_PARTICIPANTE', officeCode: office.codigoOficina, actorId,
      affectedUser: id, before: JSON.stringify({ group: office.grupoOficina, member: false }),
      after: JSON.stringify({ group: office.grupoOficina, member: true }) }
    const intent = { ...audit, phase: 'INICIADA', result: 'INICIADA' }
    if (alreadyMember && !await appendAudit({ ...intent, existingOnly: true })) fail('ADMIN_GENERAL_PARTICIPANT_DUPLICATE', 409)
    if (!alreadyMember) {
      if (await appendAudit({ ...audit, phase: 'COMPLETADA', result: 'COMPLETADA', existingOnly: true })) {
        fail('ADMIN_GENERAL_AUDIT_OPERATION_CONFLICT', 409)
      }
      await appendAudit(intent)
    }
    try {
      if (!alreadyMember) await request(membershipPath(office), { method: 'POST', body: { id, memberType: 'PERSON' } })
      if (!(await directorMembers(office.grupoOficina)).some(entry => entry.memberType === 'PERSON' && entry.id === id)) {
        fail('ADMIN_GENERAL_MEMBERSHIP_OUTCOME_UNKNOWN')
      }
      await appendAudit({ ...audit, phase: 'COMPLETADA', result: 'COMPLETADA' })
      return { id, name: person.name, enabled: person.enabled }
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
    if (userId && office.directorOficina === userId) return { allowed: false, reason: 'ADMIN_GENERAL_PARTICIPANT_RESPONSIBILITIES' }
    const entries = await directorMembers(office.grupoOficina)
    if (!await (userId ? canManageOfficeMembers(office, entries) : managedGroup(office, entries))) {
      return { allowed: false, reason: 'ADMIN_GENERAL_GROUP_OWNERSHIP_UNVERIFIED' }
    }
    if (userId) {
      if (!entries.some(entry => entry.memberType === 'PERSON' && entry.id === userId)) return { allowed: false, reason: 'ADMIN_GENERAL_PARTICIPANT_NOT_FOUND' }
      const functions = Object.values(settings.groupMappings?.functions || {}).flat()
      const directory = await directorDirectory(await listOffices())
      await requireGeneralUsersMember(userId, directory.general)
      const assignments = readAssignmentsForParticipant ? await readAssignmentsForParticipant() : null
      if (!Array.isArray(assignments)) return { allowed: false, reason: 'ADMIN_GENERAL_RELATION_INVENTORY_REQUIRED' }
      if (office.directorOficina === userId || assignments.some(item => item.userId === userId) ||
          (await directorGroups(userId, directory)).some(group => functions.includes(group.id))) {
        return { allowed: false, reason: 'ADMIN_GENERAL_PARTICIPANT_RESPONSIBILITIES' }
      }
      if (!writesReady || !cfg.documentRootId || !office.oficinaActiva ||
          !settings.officeInboxNodeIds?.[office.codigoOficina]?.porAtender || entries.some(entry => entry.memberType === 'GROUP')) {
        return { allowed: false, reason: 'ADMIN_GENERAL_DOCUMENT_COVERAGE_REQUIRED' }
      }
      const records = await readDispatches?.()
      if (!Array.isArray(records)) return { allowed: false, reason: 'ADMIN_GENERAL_DOCUMENT_COVERAGE_REQUIRED' }
      if (pendingDocuments(records, userId)) {
        return { allowed: false, reason: 'ADMIN_GENERAL_PARTICIPANT_RESPONSIBILITIES' }
      }
      return { allowed: true }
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
    const history = (await listAudit()).filter(({ properties: p }) => p['gdo:oficinaAfectada'] === resolved.codigoOficina)
    const neverProvisioned = !resolved.oficinaActiva && uuid.test(cfg.documentRootId || '') &&
      !settings.officeInboxNodeIds?.[resolved.codigoOficina] &&
      history.some(({ properties: p }) => p['gdo:accionAdministrativa'] === 'CREAR_OFICINA:COMPLETADA' &&
        p['gdo:resultadoOperacion'] === 'COMPLETADA') &&
      !history.some(({ properties: p }) => /^(ACTIVAR_OFICINA|VINCULAR_OFICINA_EXISTENTE|RETIRAR_OFICINA):/.test(p['gdo:accionAdministrativa']))
    check('retireableState', resolved.oficinaActiva || neverProvisioned || Boolean(resolved.directorOficina) || personMemberCount > 0,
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
      const isTerminalStatus = status => ['CERRADO', 'ATENDIDO', 'ANULADO', 'CANCELADO', 'CANCELADA', 'COMPLETADO', 'COMPLETADA', 'RECHAZADO', 'RECHAZADA']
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
      let absent = false
      if (neverProvisioned) {
        const root = await getNode(cfg.documentRootId)
        if (!root.isFolder || root.nodeType !== 'cm:folder') fail('ADMIN_GENERAL_DOCUMENT_COVERAGE_REQUIRED', 409)
        const rootChildren = await children(root.id)
        absent = !rootChildren.some(item => !item.name ||
          item.name.toUpperCase() === resolved.codigoOficina.toUpperCase() ||
          item.properties?.['cm:description'] === 'gdo:oficina/' + resolved.id)
      }
      if (absent) {
        check('documentFolderInventory', true, 0)
        check('pendingDocuments', true, 0)
        check('documentFoldersPreserved', true, 0)
      } else {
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
      }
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
      try {
        const directionGroup = getDirectionGroup()
        await assertWritableDirectionGroup(directionGroup)
        const membership = (await groupUserMembership(directionGroup, directorMembers)).get(directorId)
        const groups = await directorGroups(directorId, await directorDirectory(offices))
        const dependencies = new Set([...Object.values(settings.groupMappings?.dependencies || {}).flat(),
          ...offices.map(item => item.grupoOficina)])
        check('directorExclusive', !groups.some(group => dependencies.has(group.id) && group.id !== resolved.grupoOficina) &&
          !offices.some(item => item.id !== resolved.id && item.directorOficina === directorId),
        null, 'ADMIN_GENERAL_DIRECTOR_SHARED_AUTHORITY')
        check('directorMembership', membership?.direct === true && membership.viaGroups.length === 1 &&
          entries.some(entry => entry.memberType === 'PERSON' && entry.id === directorId), null, 'ADMIN_GENERAL_DIRECTOR_MEMBERSHIP_UNVERIFIED')
      } catch { check('directorMembership', false, null, 'ADMIN_GENERAL_DIRECTOR_MEMBERSHIP_UNVERIFIED') }
      const activeDirectorAssignments = assignments?.filter(item => item.userId === directorId && item.status !== 'INACTIVA' && item.active !== false)
      const activeDirectorDispatches = dispatches?.filter(record => record.senderUserId === directorId &&
        (!Array.isArray(record.recipients) || !record.recipients.length || record.recipients.some(recipient =>
          !['CERRADO', 'ATENDIDO', 'ANULADO', 'CANCELADO', 'CANCELADA', 'COMPLETADO', 'COMPLETADA', 'RECHAZADO', 'RECHAZADA'].includes(String(recipient.status || '').toUpperCase()))) ||
        record.recipients?.some(recipient => recipient.userId === directorId &&
          !['CERRADO', 'ATENDIDO', 'ANULADO', 'CANCELADO', 'CANCELADA', 'COMPLETADO', 'COMPLETADA', 'RECHAZADO', 'RECHAZADA'].includes(String(recipient.status || '').toUpperCase())))
      check('directorResponsibilities', Array.isArray(activeDirectorAssignments) && Array.isArray(activeDirectorDispatches) &&
        !activeDirectorAssignments.length && !activeDirectorDispatches.length,
      (activeDirectorAssignments?.length ?? 0) + (activeDirectorDispatches?.length ?? 0), 'ADMIN_GENERAL_DIRECTOR_RESPONSIBILITIES')
    } else check('directorResponsibilities', true, 0)

    return { allowed: blockers.length === 0, office: removalOfficeSummary(resolved), checks, blockers }

  }

  async function removeParticipant(code, input, actorId) {
    assertWritable()
    if (cfg.pilotUserId && cfg.pilotUserId !== actorId) fail('ADMIN_GENERAL_FORBIDDEN', 403)
    const id = text(input?.userId, 160, 'ADMIN_GENERAL_PARTICIPANT_INVALID')
    const operationId = operationKey(input?.operationId)
    const office = await resolveOffice(code)
    const audit = { operationId, action: 'RETIRAR_PARTICIPANTE', officeCode: office.codigoOficina, actorId, affectedUser: id,
      before: JSON.stringify({ group: office.grupoOficina, member: true }),
      after: JSON.stringify({ group: office.grupoOficina, member: false }) }
    const intent = { ...audit, phase: 'INICIADA', result: 'INICIADA' }
    const assessment = await officeRemovalStatus(code, id, readAssignments)
    const stillMember = async () => (await groupUserMembership(office.grupoOficina, directorMembers)).has(id)
    if (!assessment.allowed) {
      if (assessment.reason !== 'ADMIN_GENERAL_PARTICIPANT_NOT_FOUND' ||
          !await appendAudit({ ...intent, existingOnly: true }) ||
          await stillMember()) fail(assessment.reason, 409)
    } else {
      if (await appendAudit({ ...audit, phase: 'COMPLETADA', result: 'COMPLETADA', existingOnly: true })) {
        fail('ADMIN_GENERAL_AUDIT_OPERATION_CONFLICT', 409)
      }
      await appendAudit(intent)
    }
    try {
      if (assessment.allowed) await removeGroupMember(office.grupoOficina, id, directorMembers)
      if (await stillMember()) fail('ADMIN_GENERAL_MEMBERSHIP_OUTCOME_UNKNOWN')
      await appendAudit({ ...audit, phase: 'COMPLETADA', result: 'COMPLETADA' })
      return { removed: true }
    } catch (error) {
      try { await appendAudit({ ...audit, phase: 'PARCIAL', result: 'REVISION_REQUERIDA', detail: error.code || 'ERROR' }) } catch { /* preserve uncertainty */ }
      throw error
    }
  }

  async function retireOffice(code, actorId, input = {}) {
    assertWritable()
    const operationId = operationKey(input.operationId)
    const assessment = await officeRemovalStatus(code)
    if (!assessment.allowed) fail(assessment.blockers?.[0] || assessment.reason || 'ADMIN_GENERAL_OFFICE_RETIREMENT_BLOCKED', 409)
    if (typeof input.validateAssessment !== 'function' || input.validateAssessment(assessment) !== true) fail('ADMIN_GENERAL_REAUTH_REQUIRED', 409)
    const office = await resolveOffice(code)
    if (office.id !== assessment.office.id || (office.directorOficina || null) !== assessment.office.directorId ||
        office.oficinaActiva !== assessment.office.active) fail('ADMIN_GENERAL_REAUTH_REQUIRED', 409)
    const operation = { operationId, action: 'RETIRAR_OFICINA', officeCode: office.codigoOficina, actorId,
      before: JSON.stringify({ oficinaActiva: office.oficinaActiva, directorOficina: office.directorOficina || null }),
      after: JSON.stringify({ oficinaActiva: false, directorOficina: null, groupPreserved: true, historyPreserved: true }) }
    await appendAudit({ ...operation, phase: 'INICIADA', result: 'INICIADA', detail: JSON.stringify(assessment.checks) })
    try {
      const directorId = office.directorOficina || ''
      if (directorId) {
        const directionGroup = getDirectionGroup()
        const directory = await directorDirectory(await listOffices())
        const groups = await directorGroups(directorId, directory)
        const dependencies = Object.values(settings.groupMappings?.dependencies || {}).flat()
        if (groups.some(group => dependencies.includes(group.id) && group.id !== office.grupoOficina)) {
          fail('ADMIN_GENERAL_DIRECTOR_SHARED_AUTHORITY', 409)
        }
        await removeGroupMember(directionGroup, directorId, directorMembers)
        await removeGroupMember(office.grupoOficina, directorId, directorMembers)
      }
      if ((await directorMembers(office.grupoOficina)).length) fail('ADMIN_GENERAL_OFFICE_OUTCOME_UNKNOWN', 502)
      await request(`${CORE}/nodes/${encodeURIComponent(office.id)}`, { method: 'PUT', body: { properties: {
        'gdo:oficinaActiva': false, 'gdo:directorOficina': null,
      } } })
      const verified = mapOffice(await getNode(office.id), officesParentId)
      if (verified.oficinaActiva !== false || verified.directorOficina) fail('ADMIN_GENERAL_OFFICE_OUTCOME_UNKNOWN', 502)
      await appendAudit({ ...operation, phase: 'COMPLETADA', result: 'COMPLETADA' })
      if ((await operationalOffices()).some(item => item.id === office.id)) fail('ADMIN_GENERAL_OFFICE_OUTCOME_UNKNOWN', 502)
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
    const offices = await operationalOffices()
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
    const [registry, auditEvents, generalUsers] = await Promise.all([
      listOffices().catch(() => null), listAudit().catch(() => null), generalUsersMembership(),
    ])
    let organizationAvailable = Boolean(registry && auditEvents)
    const { offices, retired } = excludeRetired(registry || [], auditEvents || [])
    const directory = new Map()
    for (const source of [settings.officeGroupIds, settings.groupMappings?.dependencies]) {
      for (const [key, ids] of Object.entries(source || {})) {
        const code = key.toUpperCase()
        if (retired.has(code)) continue
        directory.set(code, { code, name: code, groups: [...(directory.get(code)?.groups || []), ...[ids].flat()] })
      }
    }
    for (const office of offices) {
      const code = office.codigoOficina.toUpperCase()
      directory.set(code, { code, name: office.nombreOficina, groups: [...(directory.get(code)?.groups || []), office.grupoOficina] })
    }
    const registrationDates = new Map()
    const localMarkers = new Map()
    for (const { properties } of auditEvents || []) {
      if (properties['gdo:accionAdministrativa'] !== localUserAction + ':CUENTA_CREADA' ||
          properties['gdo:resultadoOperacion'] !== 'CUENTA_CREADA') continue
      try {
        const { detail } = JSON.parse(properties['gdo:detalleOperacion'])
        registrationDates.set(properties['gdo:usuarioAfectado'], properties['gdo:fechaOperacion'])
        if (typeof detail === 'string' && /^UAC-(PILOTO|LOCAL):/.test(detail)) localMarkers.set(properties['gdo:usuarioAfectado'], detail)
      } catch { /* An incomplete event cannot establish origin. */ }
    }
    const normalizedSearch = search.toLocaleLowerCase('es').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    const groupIndex = new Map()
    if (organizationAvailable && directorMembers === classicMembers && generalUsers.users.size) {
      const ids = [...new Set([...directory.values()].flatMap(o => o.groups)
        .concat(Object.values(settings.groupMappings?.functions || {}).flat()))]
      await mapConcurrent(ids, 4, async group => {
        const members = await groupUserMembership(group, directorMembers).catch(() => null)
        if (!members) { organizationAvailable = false; return }
        for (const id of members.keys()) {
          if (!groupIndex.has(id)) groupIndex.set(id, [])
          groupIndex.get(id).push({ id: group })
        }
      })
    }
    if (!organizationAvailable) {
      directory.clear()
      if (officeFilter) fail('ADMIN_GENERAL_RELATION_INVENTORY_REQUIRED', 503)
    }
    let assigned = 0
    const allMembers = await mapConcurrent([...generalUsers.users.values()], 5, async membership => {
      const [person, groups] = await Promise.all([getPerson(membership.id), directorMembers === classicMembers ? groupIndex.get(membership.id) || [] : personGroups(membership.id)])
      if (!person || person.id !== membership.id) fail('ADMIN_GENERAL_DIRECTORY_RESPONSE_INVALID', 502)
      const authorities = new Set(groups.map(group => group.id))
      const dependencies = [...directory.values()].filter(office => office.groups.some(group => authorities.has(group)) ||
        offices.some(item => item.codigoOficina === office.code && item.directorOficina === person.id))
      const functions = Object.entries(settings.groupMappings?.functions || {})
        .filter(([, groupsForRole]) => [groupsForRole].flat().some(group => authorities.has(group))).map(([role]) => role)
      if (dependencies.length) assigned++
      const localMarker = localMarkers.get(person.id)
      const origin = !auditEvents ? 'unknown' : localMarker ? person.description === localMarker ? 'local' : 'unknown' : 'institutional'
      const summary = personSummary(person)
      const status = summary.enabled === null ? 'unknown' : summary.enabled ? 'enabled' : 'disabled'
      const normalizedFields = [person.id, summary.name, person.email].filter(Boolean).join(' ')
        .toLocaleLowerCase('es').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      if (normalizedSearch && !normalizedFields.includes(normalizedSearch) || originFilter && originFilter !== origin ||
          statusFilter && statusFilter !== status ||
          officeFilter && (officeFilter === unassignedOffice ? dependencies.length !== 0 : !dependencies.some(office => office.code === officeFilter))) return null
      const role = dependencies.length === 1 && functions.length === 1 ? functions[0] : null
      return { ...summary, origin, status, email: person.email || null,
        registeredAt: person.createdAt || (origin === 'local' ? registrationDates.get(person.id) : null),
        offices: dependencies.map(({ code, name }) => ({ code, name })), role,
        groupMembership: membership.direct ? 'direct' : 'indirect' }
    })
    const filteredUsers = allMembers.filter(Boolean).sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }) || a.id.localeCompare(b.id))
    const usersPage = filteredUsers.slice(skip, skip + limit)
    const ids = usersPage.map(user => user.id)
    const hierarchy = readHierarchy && ids.length ? await readHierarchy().catch(() => null) : null
    const units = new Map((hierarchy?.units || []).map(unit => [unit.id, unit]))
    const assignments = new Map()
    for (const item of hierarchy?.assignments || []) {
      if (!ids.includes(item.userId)) continue
      const list = assignments.get(item.userId) || []
      list.push(item)
      assignments.set(item.userId, list)
    }
    const users = usersPage.map(user => {
      const relations = user.offices.flatMap(office => {
        const active = (assignments.get(user.id) || []).filter(item => item.status !== 'INACTIVA' && item.active !== false &&
          item.dependency?.toUpperCase() === office.code)
        const persisted = offices.find(item => item.codigoOficina === office.code)
        const rows = active.map(item => ({
          ...office, role: item.role || (item.laneId === 'jefes' ? 'jefe-unidad' : item.laneId === 'especialistas' ? 'especialista' : null),
          unit: units.get(item.unitId)?.name || item.unitName || null, status: item.status || 'ACTIVA',
        }))
        if (persisted?.directorOficina === user.id) rows.unshift({ ...office, role: 'direccion', status: 'ACTIVA' })
        const fallback = !persisted && user.role === 'direccion' || !['direccion', 'jefe-unidad', 'especialista'].includes(user.role)
        return rows.length ? rows : [{ ...office, role: fallback ? user.role : null }]
      })
      return { ...user, organizationAvailable, relations, role: relations.length === 1 ? relations[0].role : null,
        unit: relations.length === 1 && relations[0].unit ? { name: relations[0].unit } : null,
        hierarchyAvailable: Boolean(hierarchy) }
    })
    const memberCount = generalUsers.users.size
    const directMemberCount = [...generalUsers.users.values()].filter(member => member.direct).length
    return { users, organizationAvailable, counts: { total: memberCount, assigned: organizationAvailable ? assigned : null,
      unassigned: organizationAvailable ? memberCount - assigned : null }, offices: [...directory.values()].map(({ code, name }) => ({ code, name })),
      group: { id: generalUsers.group.id, name: generalUsers.group.displayName, memberCount, directMemberCount,
        indirectMemberCount: memberCount - directMemberCount },
      next: skip + usersPage.length < filteredUsers.length ? skip + usersPage.length : null }
  }

  async function generalUsersGroupStatus() {
    const groupId = generalUsersGroupId()
    const [offices, auditEvents] = await Promise.all([listOffices(), listAudit()])
    const general = await generalUsersMembership()
    const sourceGroupIds = [...new Set([
      ...Object.values(settings.groupMappings?.dependencies || {}).flat(),
      ...Object.values(settings.groupMappings?.functions || {}).flat(),
      ...Object.values(settings.officeGroupIds || {}).flat(),
      ...offices.map(office => office.grupoOficina),
    ].filter(group => typeof group === 'string' && group && group !== groupId))]
    const knownIds = new Set()
    for (const sourceGroupId of sourceGroupIds) {
      for (const id of (await groupUserMembership(sourceGroupId, directorMembers)).keys()) knownIds.add(id)
    }
    const localUserIds = new Set()
    for (const office of offices) if (office.directorOficina) knownIds.add(office.directorOficina)
    let hierarchySourcesComplete = false
    try {
      if (readAssignments) {
        const assignments = await readAssignments()
        if (!Array.isArray(assignments)) fail('ADMIN_GENERAL_DIRECTORY_RESPONSE_INVALID', 502)
        for (const assignment of assignments) {
          if (assignment?.userId && assignment.status !== 'INACTIVA' && assignment.active !== false) knownIds.add(assignment.userId)
        }
        hierarchySourcesComplete = true
      }
    } catch { hierarchySourcesComplete = false }
    for (const event of auditEvents) {
      const properties = event.properties || {}
      if ((properties['gdo:accionAdministrativa'] || '').startsWith(localUserAction + ':') && properties['gdo:usuarioAfectado']) {
        localUserIds.add(properties['gdo:usuarioAfectado'])
        knownIds.add(properties['gdo:usuarioAfectado'])
      }
    }
    for (const id of general.users.keys()) knownIds.add(id)
    const pendingRegularization = await mapConcurrent([...knownIds].filter(id => !general.users.has(id)), 5, async id => {
      const person = await getPerson(id)
      return person ? { ...personSummary(person), origin: localUserIds.has(id) ? 'local' : 'institutional' }
        : { id, name: id, enabled: null, origin: localUserIds.has(id) ? 'local' : 'institutional', missingAccount: true }
    })
    const memberCount = general.users.size
    const directMemberCount = [...general.users.values()].filter(member => member.direct).length
    return { exists: Boolean(general.group), group: { id: groupId,
      name: general.group?.displayName || 'Usuarios de Gestión Documental UAC', memberCount, directMemberCount,
      indirectMemberCount: memberCount - directMemberCount,
      manageAllowed: Array.isArray(general.group?.allowableOperations) && general.group.allowableOperations.includes('update') },
      regularizationSourcesComplete: hierarchySourcesComplete,
      pendingRegularization: pendingRegularization.sort((a, b) => a.name.localeCompare(b.name, 'es')) }
  }

  // Reconcile only a proven, already applied registration. No account or group mutations.
  async function reconcileGeneralMembership(operationId, actorId, ownsRecovery) {
    const deny = () => fail('ADMIN_GENERAL_LEGACY_RECOVERY_REQUIRES_REVIEW', 409)
    if (actorId !== cfg.pilotUserId || !operationId || typeof ownsRecovery !== 'function' || !ownsRecovery()) deny()
    const records = (await listAudit()).map(event => event.properties).filter(p => {
      try { return JSON.parse(p['gdo:detalleOperacion']).operationId === operationId } catch { return false }
    })
    const find = phase => records.find(p => p['gdo:accionAdministrativa'] === phase)
    const created = find(localUserAction + ':CUENTA_CREADA')
    const started = find(localUserAction + ':INICIADA')
    const membership = find('INCORPORAR_GRUPO_GENERAL:GRUPO_GENERAL_INICIADA')
    if (!created || !started || !membership || created['gdo:resultadoOperacion'] !== 'CUENTA_CREADA') deny()
    const identity = JSON.parse(created['gdo:valorNuevo'])
    const id = identity.id
    if (!id || records.some(p => p['gdo:usuarioResponsable'] !== actorId || p['gdo:usuarioAfectado'] !== id ||
        p['gdo:oficinaAfectada'] !== unassignedOffice ||
        ![localUserAction + ':INICIADA', localUserAction + ':CUENTA_CREADA', localUserAction + ':COMPLETADA',
          'INCORPORAR_GRUPO_GENERAL:GRUPO_GENERAL_INICIADA', 'INCORPORAR_GRUPO_GENERAL:GRUPO_GENERAL_PARCIAL',
          'INCORPORAR_GRUPO_GENERAL:GRUPO_GENERAL_COMPLETADA'].includes(p['gdo:accionAdministrativa']))) deny()
    const marker = (institutionalMode(settings) ? 'UAC-LOCAL:' : 'UAC-PILOTO:') +
      createHash('sha256').update(JSON.stringify([operationId, actorId, identity])).digest('hex')
    const person = await getPerson(id)
    const { group, users } = await generalUsersMembership()
    if (!users.get(id)?.direct || person?.enabled !== true || person.capabilities?.isAdmin !== false ||
        person.id !== id || person.description !== marker ||
        JSON.parse(created['gdo:detalleOperacion']).detail !== marker) deny()
    const audit = { operationId, action: localUserAction, actorId, affectedUser: id, officeCode: unassignedOffice,
      after: JSON.stringify(identity) }
    const general = { ...audit, action: 'INCORPORAR_GRUPO_GENERAL',
      after: JSON.stringify({ group: group.id, member: true, direct: true }) }
    for (const event of [
      { ...audit, phase: 'INICIADA', result: 'INICIADA', detail: marker },
      { ...audit, phase: 'CUENTA_CREADA', result: 'CUENTA_CREADA', detail: marker },
      { ...general, phase: 'GRUPO_GENERAL_INICIADA', result: 'INICIADA', before: JSON.stringify({ group: group.id, member: false }) },
    ]) if (!await appendAudit({ ...event, existingOnly: true })) deny()
    if (!ownsRecovery()) deny()
    await appendAudit({ ...general, phase: 'GRUPO_GENERAL_COMPLETADA', result: 'COMPLETADA' })
    if (!ownsRecovery()) deny()
    await appendAudit({ ...audit, phase: 'COMPLETADA', result: 'COMPLETADA' })
  }

  async function createLocalUser(input, actorId) {
    assertWritable()
    if (actorId !== cfg.pilotUserId || (institutionalMode(settings)
      ? !institutionalTargetApproved(settings) || cfg.expectedTarget !== settings.alfrescoTarget
      : settings.alfrescoTarget !== 'https://alfresco-dev.uandina.edu.pe')) {
      fail('ADMIN_GENERAL_FORBIDDEN', 403)
    }
    await generalUsersMembership()
    const id = text(input?.username, 56, 'ADMIN_GENERAL_USERNAME_INVALID')
    const normalizedId = id.toLowerCase()
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(id) || (institutionalMode(settings) && normalizedId.startsWith('piloto_')) ||
        ['admin', 'administrator', 'guest', 'system', actorId, settings.distributionService?.username,
          settings.hierarchyService?.username, settings.responseTimes?.username, ...(settings.technicalUserIds || [])]
          .some(value => value?.toLowerCase() === normalizedId)) fail('ADMIN_GENERAL_USERNAME_INVALID', 400)
    const email = text(input?.email, 254, 'ADMIN_GENERAL_EMAIL_INVALID').toLowerCase()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('ADMIN_GENERAL_EMAIL_INVALID', 400)
    if (pendingLocalUsers.has(normalizedId) || pendingLocalUsers.has(email)) fail('ADMIN_GENERAL_USER_CREATION_PENDING', 409)
    pendingLocalUsers.add(normalizedId)
    pendingLocalUsers.add(email)
    try { return await applyLocalUserCreation(input, actorId, id, email) }
    finally { pendingLocalUsers.delete(normalizedId); pendingLocalUsers.delete(email) }
  }

  async function applyLocalUserCreation(input, actorId, id, email) {
    const firstName = text(input?.firstName, 100, 'ADMIN_GENERAL_PERSON_NAME_INVALID')
    const lastName = text(input?.lastName, 100, 'ADMIN_GENERAL_PERSON_NAME_INVALID')
    if (![firstName, lastName].every(name => /\p{L}/u.test(name))) fail('ADMIN_GENERAL_PERSON_NAME_INVALID', 400)
    const operationId = operationKey(input?.operationId)
    const officeCode = input.officeCode ? text(input.officeCode, 32, 'ADMIN_GENERAL_OFFICE_CODE_INVALID').toUpperCase() : unassignedOffice
    const markerFor = identity => (institutionalMode(settings) ? 'UAC-LOCAL:' : 'UAC-PILOTO:') + createHash('sha256').update(JSON.stringify([operationId, actorId, identity])).digest('hex')
    let person = await getPerson(id)
    if (!person && !institutionalMode(settings)) {
      const legacyId = 'PILOTO_' + id.toLowerCase().replace(/^piloto_/, '')
      const legacy = await getPerson(legacyId)
      // Resume an existing, journaled DEV registration with its original account ID.
      if (legacy?.id === legacyId && legacy.description === markerFor({ id: legacyId, firstName, lastName, email })) {
        id = legacyId
        person = legacy
      }
    }
    const identity = { id, firstName, lastName, email }
    const marker = markerFor(identity)
    const audit = { operationId, action: localUserAction, officeCode, actorId, affectedUser: id, after: JSON.stringify(identity) }
    const intent = { ...audit, phase: 'INICIADA', result: 'INICIADA', detail: marker }
    if (person) {
      if (person.id !== id || person.description !== marker || !await appendAudit({ ...intent, existingOnly: true })) {
        fail('ADMIN_GENERAL_USER_DUPLICATE', 409)
      }
    } else {
      if (typeof input.password !== 'string' || input.password.length < localPasswordMinLength || input.password.length > 128 ||
          !input.password.trim() || /[\u0000-\u001f\u007f]/.test(input.password) ||
          [id.toLowerCase(), email].includes(input.password.toLowerCase())) fail('ADMIN_GENERAL_PASSWORD_POLICY', 400)
      if (input.password !== input.passwordConfirmation) fail('ADMIN_GENERAL_PASSWORD_MISMATCH', 400)
      const [sameEmailId, history] = await Promise.all([getPerson(email), listAudit()])
      if (sameEmailId || history.some(({ properties: props }) => {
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
    try {
      await appendAudit({ ...audit, action: 'INCORPORAR_GRUPO_GENERAL', phase: 'GRUPO_GENERAL_INICIADA',
        before: JSON.stringify({ group: cfg.generalUsersGroupId, member: false }),
        after: JSON.stringify({ group: cfg.generalUsersGroupId, member: true, direct: true }), result: 'INICIADA' })
      await ensureDirectGeneralUsersMember(id)
      await appendAudit({ ...audit, action: 'INCORPORAR_GRUPO_GENERAL', phase: 'GRUPO_GENERAL_COMPLETADA',
        after: JSON.stringify({ group: cfg.generalUsersGroupId, member: true, direct: true }),
        result: 'COMPLETADA' })
    } catch (error) {
      try { await appendAudit({ ...audit, action: 'INCORPORAR_GRUPO_GENERAL', phase: 'GRUPO_GENERAL_PARCIAL',
        after: JSON.stringify({ group: cfg.generalUsersGroupId, member: true, direct: true }),
        result: 'MEMBRESIA_GENERAL_PENDIENTE', detail: error.code || 'ERROR' }) }
      catch { /* Keep the account-creation intent available for safe retry. */ }
      fail('ADMIN_GENERAL_GENERAL_GROUP_MEMBERSHIP_PENDING', 503)
    }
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

  return { capabilities, generalUsersMembership, reconcileGeneralMembership, listOffices, operationalOffices, administrativeCatalog, planExistingOfficeLinks, linkExistingOffices, createOffice, provisionOffice, updateOffice, assignDirector,
    directorCandidates, listAudit, assessLegacyLeaseRecovery, getNode, officeMembers, unassignedOfficeMembers, participantCandidates, addParticipant,
    officeRemovalStatus, removeParticipant, retireOffice, createLocalUser, listUsers, localUserOffices, generalUsersGroupStatus }
}

function removalOfficeSummary(office) {
  return { id: office?.id || null, code: office?.codigoOficina || '', name: office?.nombreOficina || '',
    active: office?.oficinaActiva, group: office?.grupoOficina, acronym: office?.siglaOficina || '', directorId: office?.directorOficina || null,
    directorName: office?.directorDisplayName || office?.directorOficina || 'Sin Director asignado' }
}

function validateNewOffice(input) {
  if (input?.directorOficina) fail('ADMIN_GENERAL_DIRECTOR_AUTHORITY_TRANSITION_REQUIRED', 409)
  if (input?.oficinaActiva === true) fail('ADMIN_GENERAL_OPERATIONAL_READINESS_REQUIRED', 409)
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
