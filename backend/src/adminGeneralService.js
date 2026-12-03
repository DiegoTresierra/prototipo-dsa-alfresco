import { createHash, randomUUID } from 'node:crypto'

const CORE = '/alfresco/api/-default-/public/alfresco/versions/1'
const OFFICE_TYPE = 'gdo:oficina'
const AUDIT_TYPE = 'gdo:eventoAdministrativo'
const officeFields = ['codigoOficina', 'siglaOficina', 'nombreOficina', 'descripcionOficina', 'grupoOficina', 'directorOficina', 'oficinaActiva']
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
  async function appendAudit({ operationId, phase, action, officeCode, actorId, affectedUser = '', before = '', after = '', result, detail = '' }) {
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
    const response = await request(`${CORE}/nodes/${encodeURIComponent(auditParentId)}/children?autoRename=false`, { method: 'POST', body: payload })
    if (!response?.entry?.id || response.entry.nodeType !== AUDIT_TYPE || response.entry.parentId !== auditParentId) fail('ADMIN_GENERAL_AUDIT_OUTCOME_UNKNOWN', 502)
    return response.entry
  }
  async function createOffice(input, actorId, { existingOfficeLink = false } = {}) {
    assertWritable()
    if (input?.directorOficina && !existingOfficeLink) fail('ADMIN_GENERAL_DIRECTOR_AUTHORITY_TRANSITION_REQUIRED', 409)
    const office = validateOffice(input)
    const code = office.codigoOficina.toUpperCase()
    if (existingOfficeLink) {
      if (!['DSA', 'DTI'].includes(code) || office.oficinaActiva !== true || !settings.officeInboxNodeIds?.[code]) fail('ADMIN_GENERAL_EXISTING_OFFICE_LINK_NOT_ALLOWED', 403)
      await verifyConfiguredOfficeReadiness(code)
    } else {
      if (office.oficinaActiva) fail('ADMIN_GENERAL_OPERATIONAL_READINESS_REQUIRED', 409)
      if (settings.officeInboxNodeIds?.[code]) fail('ADMIN_GENERAL_EXISTING_OFFICE_LINK_REQUIRED', 409)
    }
    const dependencyMappings = settings.groupMappings?.dependencies || {}
    const groupOwner = Object.entries(dependencyMappings).find(([, value]) => (Array.isArray(value) ? value : [value]).includes(office.grupoOficina))?.[0]
    if (!groupOwner || groupOwner.toUpperCase() !== office.codigoOficina.toUpperCase()) fail('ADMIN_GENERAL_GROUP_NOT_APPROVED_FOR_LINKING', 403)
    const group = (await request(`${CORE}/groups/${encodeURIComponent(office.grupoOficina)}`))?.entry
    if (group?.id !== office.grupoOficina) fail('ADMIN_GENERAL_GROUP_INVALID', 400)
    const offices = await listOffices()
    const sameCode = offices.find(item => item.codigoOficina.toUpperCase() === code)
    if (sameCode) {
      const sameRecord = sameCode.siglaOficina === office.siglaOficina && sameCode.nombreOficina === office.nombreOficina &&
        sameCode.grupoOficina === office.grupoOficina && sameCode.oficinaActiva === office.oficinaActiva
      if (existingOfficeLink && sameRecord) return sameCode
      fail('ADMIN_GENERAL_OFFICE_DUPLICATE', 409)
    }
    if (offices.some(item => item.siglaOficina.toUpperCase() === office.siglaOficina.toUpperCase())) fail('ADMIN_GENERAL_OFFICE_DUPLICATE', 409)
    if (offices.some(item => item.grupoOficina === office.grupoOficina)) fail('ADMIN_GENERAL_GROUP_ALREADY_LINKED', 409)
    const container = await assertContainer(officesParentId, 'Oficinas_Institucionales')
    if (!container.allowableOperations?.includes('create')) fail('ADMIN_GENERAL_OFFICE_CREATE_FORBIDDEN', 403)
    const operationId = operationKey(input.operationId || randomUUID())
    const action = existingOfficeLink ? 'VINCULAR_OFICINA_EXISTENTE' : 'CREAR_OFICINA'
    await appendAudit({ operationId, phase: 'INICIADA', action, officeCode: office.codigoOficina, actorId, after: JSON.stringify(office), result: 'INICIADA' })
    try {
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
  return { capabilities, listOffices, planExistingOfficeLinks, linkExistingOffices, createOffice, updateOffice, listAudit, getNode }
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
