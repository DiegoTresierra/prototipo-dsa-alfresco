import { createHash, randomUUID } from 'node:crypto'
import { mapConcurrent } from './mapConcurrent.js'

const CORE = '/alfresco/api/-default-/public/alfresco/versions/1'
const OFFICE_TYPE = 'gdo:oficina'
const AUDIT_TYPE = 'gdo:eventoAdministrativo'
const officeFields = ['codigoOficina', 'siglaOficina', 'nombreOficina', 'descripcionOficina', 'grupoOficina', 'directorOficina', 'oficinaActiva']
const pendingParticipantWrites = new Set()
const pendingLocalUsers = new Set()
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
  return { id: entry.id, name: entry.name, ...office, allowableOperations: entry.allowableOperations || [] }
}

export function createAdminGeneralService({ settings, authorization, fetchImpl = globalThis.fetch, writesReady = false }) {
  const cfg = settings.adminGeneral || {}
  const officesParentId = cfg.officesContainerNodeId
  const auditParentId = cfg.auditContainerNodeId
  if (!uuid.test(officesParentId || '') || !uuid.test(auditParentId || '') || officesParentId.toLowerCase() === auditParentId.toLowerCase()) fail('ADMIN_GENERAL_CONTAINERS_REQUIRED', 503)
  if (typeof authorization !== 'string' || !/^(Basic|Bearer)\s+\S+/.test(authorization)) fail('ADMIN_GENERAL_FORBIDDEN', 403)
  function assertWritable() {
    if (writesReady !== true) fail('ADMIN_GENERAL_WRITES_NOT_READY', 503)
  }

  async function request(path, { method = 'GET', body } = {}) {
    let response
    try {
      response = await fetchImpl(`${settings.alfrescoTarget}${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(15_000),
        headers: { Accept: 'application/json', Authorization: authorization, ...(body ? { 'Content-Type': 'application/json' } : {}) },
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
  async function children(parentId) {
    const result = []
    let skipCount = 0
    for (;;) {
      const query = new URLSearchParams({ include: 'properties,allowableOperations', maxItems: '100', skipCount: String(skipCount) })
      const list = (await request(`${CORE}/nodes/${encodeURIComponent(parentId)}/children?${query}`))?.list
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
    return {
      officesRead: true, usersRead: true, auditRead: true,
      officeContainerCreateAllowed: offices.allowableOperations?.includes('create') === true,
      auditAppendAllowed: audit.allowableOperations?.includes('create') === true,
      pilotLeaseReady: ready,
      officeCreate: ready && offices.allowableOperations?.includes('create') === true && audit.allowableOperations?.includes('create') === true,
      linkExistingOffices: ready && offices.allowableOperations?.includes('create') === true && audit.allowableOperations?.includes('create') === true,
      officeEdit: ready && audit.allowableOperations?.includes('create') === true,
      officeActivate: false,
      membershipManage: false,
      directorAssign: false,
      auditAppend: ready && audit.allowableOperations?.includes('create') === true,
      writeBlockReason: ready ? null : 'ADMIN_GENERAL_PILOT_NOT_READY',
    }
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
    for (const office of offices) {
      const code = office.codigoOficina.toUpperCase()
      const acronym = office.siglaOficina.toUpperCase()
      if (codes.has(code) || acronyms.has(acronym)) fail('ADMIN_GENERAL_OFFICE_DUPLICATE', 409)
      codes.add(code); acronyms.add(acronym)
    }
    return offices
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
  async function createOffice(input, actorId, { existingOfficeLink = false } = {}) {
    assertWritable()
    if (input?.directorOficina && !existingOfficeLink) fail('ADMIN_GENERAL_DIRECTOR_AUTHORITY_TRANSITION_REQUIRED', 409)
    const office = existingOfficeLink ? validateOffice(input) : validateNewOffice(input)
    const code = office.codigoOficina.toUpperCase()
    if (existingOfficeLink) {
      if (!['DSA', 'DTI'].includes(code) || office.oficinaActiva !== true || !settings.officeInboxNodeIds?.[code]) fail('ADMIN_GENERAL_EXISTING_OFFICE_LINK_NOT_ALLOWED', 403)
      await verifyConfiguredOfficeReadiness(code)
    } else {
      if (office.oficinaActiva) fail('ADMIN_GENERAL_OPERATIONAL_READINESS_REQUIRED', 409)
      if (['DSA', 'DTI'].includes(code) || settings.officeInboxNodeIds?.[code]) fail('ADMIN_GENERAL_EXISTING_OFFICE_LINK_REQUIRED', 409)
    }
    const operationId = operationKey(input.operationId || randomUUID())
    const action = existingOfficeLink ? 'VINCULAR_OFICINA_EXISTENTE' : 'CREAR_OFICINA'
    const audit = { operationId, action, officeCode: code, actorId, after: JSON.stringify(office) }
    const intent = { ...audit, phase: 'INICIADA', result: 'INICIADA' }
    const offices = await listOffices()
    const sameCode = offices.find(item => item.codigoOficina.toUpperCase() === code)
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
        if (!Array.isArray(members?.entries) || members.entries.length !== 0 ||
            members.pagination?.hasMoreItems !== false) fail('ADMIN_GENERAL_GROUP_NOT_EMPTY', 409)
        await appendAudit({ ...audit, phase: 'GRUPO_CREADO', result: 'GRUPO_CREADO', detail: displayName })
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
  async function listAudit() {
    await assertContainer(auditParentId, 'Auditoria_Administrativa')
    return (await children(auditParentId)).filter(entry => entry.nodeType === AUDIT_TYPE).map(entry => ({
      id: entry.id, name: entry.name, properties: entry.properties || {}, createdAt: entry.createdAt || null,
    })).sort((a, b) => String(b.properties['gdo:fechaOperacion']).localeCompare(String(a.properties['gdo:fechaOperacion'])))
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

  async function managedGroup(office, entries) {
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
    const people = entries.filter(entry => entry.memberType === 'PERSON')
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
    if (groups.some(group => otherGroups.has(group.id))) fail('ADMIN_GENERAL_PARTICIPANT_OTHER_OFFICE', 409)
    const operationId = operationKey(input?.operationId)
    const audit = { operationId, action: 'INCORPORAR_PARTICIPANTE', officeCode: office.codigoOficina, actorId,
      affectedUser: id, before: JSON.stringify({ group: office.grupoOficina, member: false }),
      after: JSON.stringify({ group: office.grupoOficina, member: true }) }
    const intent = { ...audit, phase: 'INICIADA', result: 'INICIADA' }
    const alreadyMember = entries.some(entry => entry.memberType === 'PERSON' && entry.id === id)
    if (alreadyMember && !await appendAudit({ ...intent, existingOnly: true })) fail('ADMIN_GENERAL_PARTICIPANT_DUPLICATE', 409)
    if (!alreadyMember && groups.some(group => group.id === office.grupoOficina)) fail('ADMIN_GENERAL_PARTICIPANT_DUPLICATE', 409)
    if (!alreadyMember) await appendAudit(intent)
    try {
      if (!alreadyMember) await request(membershipPath(office), { method: 'POST', body: { id, memberType: 'PERSON' } })
      if (!(await memberEntries(office)).some(entry => entry.memberType === 'PERSON' && entry.id === id)) {
        fail('ADMIN_GENERAL_MEMBERSHIP_OUTCOME_UNKNOWN')
      }
      await appendAudit({ ...audit, phase: 'COMPLETADA', result: 'COMPLETADA' })
      return personSummary(person)
    } catch (error) {
      try { await appendAudit({ ...audit, phase: 'PARCIAL', result: 'REVISION_REQUERIDA', detail: error.code || 'ERROR' }) } catch { /* preserve the original error */ }
      throw error
    }
  }

  async function officeRemovalStatus(code, userId, readAssignments) {
    if (userId !== undefined) userId = text(userId, 160, 'ADMIN_GENERAL_PARTICIPANT_INVALID')
    const office = await resolveOffice(code)
    const entries = await memberEntries(office)
    if (!await managedGroup(office, entries)) return { allowed: false, reason: 'ADMIN_GENERAL_GROUP_OWNERSHIP_UNVERIFIED' }
    if (userId) {
      if (!entries.some(entry => entry.memberType === 'PERSON' && entry.id === userId)) return { allowed: false, reason: 'ADMIN_GENERAL_PARTICIPANT_NOT_FOUND' }
      const functions = Object.values(settings.groupMappings?.functions || {}).flat()
      const assignments = readAssignments ? await readAssignments() : []
      if (office.directorOficina === userId || assignments.some(item => item.userId === userId) ||
          (await personGroups(userId)).some(group => functions.includes(group.id))) {
        return { allowed: false, reason: 'ADMIN_GENERAL_PARTICIPANT_RESPONSIBILITIES' }
      }
    }
    return { allowed: false, reason: userId ? 'ADMIN_GENERAL_DOCUMENT_COVERAGE_REQUIRED' : 'ADMIN_GENERAL_RELATION_INVENTORY_REQUIRED' }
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
    const originFilter = query.origin || ''
    const statusFilter = query.status || ''
    const officeFilter = query.office || ''
    if (!Number.isSafeInteger(skip) || skip < 0 || skip > 1000000 ||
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
        if (typeof detail === 'string' && detail.startsWith('UAC-PILOTO:')) localMarkers.set(properties['gdo:usuarioAfectado'], detail)
      } catch { /* An incomplete event cannot establish origin. */ }
    }
    const params = new URLSearchParams({ skipCount: String(skip), maxItems: '25', orderBy: 'id ASC' })
    if (search) params.set('term', search)
    // Read a complete pilot identifier directly, including accounts not yet visible to the search index.
    const exact = skip === 0 && /^PILOTO_[a-z0-9][a-z0-9._-]*$/.test(search) ? await getPerson(search) : null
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
    if (actorId !== cfg.pilotUserId || settings.alfrescoTarget !== 'https://alfresco-dev.uandina.edu.pe') {
      fail('ADMIN_GENERAL_FORBIDDEN', 403)
    }
    const alias = text(input?.username, 56, 'ADMIN_GENERAL_USERNAME_INVALID').toLowerCase().replace(/^piloto_/, '')
    if (!/^[a-z0-9][a-z0-9._-]*$/.test(alias)) fail('ADMIN_GENERAL_USERNAME_INVALID', 400)
    const id = 'PILOTO_' + alias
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
    const marker = 'UAC-PILOTO:' + createHash('sha256').update(JSON.stringify([operationId, actorId, identity])).digest('hex')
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

  return { capabilities, listOffices, planExistingOfficeLinks, linkExistingOffices, createOffice, updateOffice, listAudit, getNode, officeMembers, participantCandidates, addParticipant, officeRemovalStatus, createLocalUser, listUsers, localUserOffices }
}

function validateNewOffice(input) {
  const acronym = text(input?.siglaOficina, 16, 'ADMIN_GENERAL_OFFICE_ACRONYM_INVALID')
  if (!/^[A-Za-z0-9_-]+$/.test(acronym)) fail('ADMIN_GENERAL_OFFICE_ACRONYM_INVALID', 400)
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
