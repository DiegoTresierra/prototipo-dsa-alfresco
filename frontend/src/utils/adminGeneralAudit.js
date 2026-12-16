const operationNames = {
  RETIRAR_OFICINA: 'Retiro de oficina',
  CREAR_OFICINA: 'Creación de oficina',
  EDITAR_OFICINA: 'Edición de oficina',
  ACTIVAR_OFICINA: 'Activación de oficina',
  DESACTIVAR_OFICINA: 'Desactivación de oficina',
  VINCULAR_OFICINA_EXISTENTE: 'Vinculación de oficina existente',
  LINK_EXISTING_OFFICES: 'Vinculación de oficinas existentes',
  VINCULAR_OFICINAS_EXISTENTES: 'Vinculación de oficinas existentes',
  CREAR_USUARIO_LOCAL: 'Creación de usuario',
  DESIGNAR_DIRECTOR: 'Designación de Director',
  ASIGNAR_DIRECTOR: 'Asignación de Director',
  CAMBIAR_DIRECTOR: 'Cambio de Director',
  RETIRAR_FUNCION_DIRECCION: 'Retiro de designación de Dirección',
  INCORPORAR_PARTICIPANTE: 'Incorporación de integrante',
  RETIRAR_PARTICIPANTE: 'Retiro de integrante',
  ELIMINAR_GRUPO: 'Eliminación de grupo',
  CREAR_GRUPO: 'Creación de grupo institucional',
  ELIMINAR_OFICINA: 'Eliminación de oficina',
}

const phaseNames = {
  INICIADA: 'Operación iniciada',
  GRUPO_CREADO: 'Grupo institucional creado',
  MEMBRESIAS_VERIFICADAS: 'Membresías verificadas',
  CUENTA_CREADA: 'Cuenta de usuario creada',
  GRUPO_GENERAL_INICIADA: 'Incorporación al grupo iniciada',
  GRUPO_GENERAL_PARCIAL: 'Membresía pendiente de verificación',
  GRUPO_GENERAL_COMPLETADA: 'Membresía verificada',
  OFICINA_REGISTRADA: 'Oficina registrada',
  COMPLETADA: 'Operación completada',
  RECHAZADA: 'Operación rechazada',
  PARCIAL: 'Operación incompleta',
  ALTA_NO_CONFIRMADA: 'Alta de usuario sin confirmar',
  ASIGNACION_PENDIENTE: 'Asignación pendiente',
  FALLIDA: 'Operación fallida',
  FAILED: 'Operación fallida',
  ERROR: 'Etapa con error',
}

const observationPhases = new Set(['PARCIAL', 'ALTA_NO_CONFIRMADA', 'ASIGNACION_PENDIENTE'])
const finalPhases = new Set(['COMPLETADA', 'RECHAZADA', 'PARCIAL', 'ALTA_NO_CONFIRMADA', 'ASIGNACION_PENDIENTE'])
const comparableFields = [
  ['codigoOficina', 'Código institucional'], ['siglaOficina', 'Sigla'],
  ['nombreOficina', 'Nombre de oficina'], ['descripcionOficina', 'Descripción y funciones'],
  ['grupoOficina', 'Grupo institucional'], ['directorOficina', 'Director'],
  ['oficinaActiva', 'Estado de la oficina'], ['member', 'Integrante'],
  ['firstName', 'Nombres'], ['lastName', 'Apellidos'], ['enabled', 'Estado de la cuenta'],
]

function normalized(value) {
  return String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toUpperCase()
}

function parseObject(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value
  if (typeof value !== 'string' || !value.trim()) return null
  try {
    const parsed = JSON.parse(value)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch { return null }
}

function eventDetail(event) {
  return parseObject(event?.properties?.['gdo:detalleOperacion']) || {}
}

function actionAndPhase(event) {
  const properties = event?.properties || {}
  const encoded = String(properties['gdo:accionAdministrativa'] || '')
  const separator = encoded.lastIndexOf(':')
  const action = separator > 0 ? encoded.slice(0, separator) : encoded
  const detail = eventDetail(event)
  const phase = normalized(detail.phase || (separator > 0 ? encoded.slice(separator + 1) : '') || properties['gdo:resultadoOperacion'])
  return { action, phase, detail }
}

function timestamp(event) {
  const raw = event?.properties?.['gdo:fechaOperacion'] || event?.createdAt
  if (typeof raw !== 'string') return null
  const normalizedOffset = raw.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')
  const value = Date.parse(normalizedOffset)
  return Number.isFinite(value) ? value : null
}

function namesById(rows = []) {
  return new Map(rows.filter(row => row?.id).map(row => [normalized(row.id),
    row.displayName || row.name || [row.firstName, row.lastName].filter(Boolean).join(' ') || row.id]))
}

function officeNamesByCode(rows = []) {
  return new Map(rows.filter(row => row?.codigoOficina).map(row => [normalized(row.codigoOficina),
    row.nombreOficina || row.siglaOficina || row.codigoOficina]))
}

function labelOperation(action) {
  return operationNames[action] || 'Operación administrativa'
}

function compatibleActionSet(actions) {
  if (actions.size <= 1) return true
  if (actions.size === 2 && actions.has('CREAR_USUARIO_LOCAL') && actions.has('INCORPORAR_GRUPO_GENERAL')) return true
  return [...actions].every(action => ['EDITAR_OFICINA', 'ACTIVAR_OFICINA', 'DESACTIVAR_OFICINA'].includes(action))
}

function issueForPhase(phase) {
  if (phase === 'GRUPO_GENERAL_PARCIAL') return 'La membresía no se pudo confirmar en este intento.'
  if (phase === 'RECHAZADA') return 'La solicitud fue rechazada. Revisa el motivo y los datos antes de volver a intentarlo.'
  if (phase === 'ALTA_NO_CONFIRMADA') return 'Alfresco no confirmó si la cuenta quedó creada. Verifica su estado antes de reintentar.'
  if (phase === 'ASIGNACION_PENDIENTE') return 'La cuenta se creó, pero su incorporación a la oficina quedó pendiente de revisión.'
  if (phase === 'PARCIAL') return 'La operación quedó incompleta. Revisa el estado actual en Alfresco antes de reintentar.'
  if (phase === 'FALLIDA' || phase === 'FAILED' || phase === 'ERROR') return 'La operación registró un error y no debe considerarse completada.'
  if (phase === 'REVISION_REQUERIDA') return 'La operación requiere revisión antes de volver a intentarlo.'
  return ''
}

function resultFor(events, operationId, activeIds, inconsistent) {
  const phases = events.map(event => actionAndPhase(event).phase)
  const results = events.map(event => normalized(event?.properties?.['gdo:resultadoOperacion']))
  if (phases.includes('RECHAZADA') || results.includes('RECHAZADA')) return 'rejected'
  if (phases.some(phase => ['FALLIDA', 'FAILED', 'ERROR'].includes(phase)) || results.some(result => ['FALLIDA', 'FAILED', 'ERROR'].includes(result))) return 'failed'
  if (phases.some(phase => observationPhases.has(phase)) || results.some(result =>
    ['REVISION_REQUERIDA', 'ASIGNACION_PENDIENTE', 'ALTA_NO_CONFIRMADA', 'PARCIAL'].includes(result)) || inconsistent) {
    return 'observations'
  }
  if (operationId && activeIds.has(operationId)) return 'in-progress'
  if (phases.some(phase => phase.startsWith('GRUPO_GENERAL_'))) {
    if (phases.includes('COMPLETADA') && phases.includes('GRUPO_GENERAL_COMPLETADA') && phases.includes('CUENTA_CREADA')) return 'completed'
    return phases.includes('GRUPO_GENERAL_PARCIAL') ? 'observations' : 'verify'
  }
  if (phases.includes('COMPLETADA') || results.includes('COMPLETADA')) return 'completed'
  return 'verify'
}

function compareValues(events, usersMap) {
  let before = null
  let after = null
  for (const event of events) {
    const properties = event.properties || {}
    const oldValue = parseObject(properties['gdo:valorAnterior'])
    const newValue = parseObject(properties['gdo:valorNuevo'])
    if (!before && oldValue) before = oldValue
    if (newValue) after = newValue
  }
  if (!before || !after) return []
  return comparableFields.flatMap(([key, label]) => {
    if (before[key] === undefined && after[key] === undefined) return []
    const oldText = displayValue(before[key], key, usersMap)
    const newText = displayValue(after[key], key, usersMap)
    return oldText === newText ? [] : [{ label, before: oldText, after: newText }]
  })
}

function displayValue(value, key, usersMap) {
  if (value === undefined || value === null || value === '') return 'Sin dato'
  if (typeof value === 'boolean') return value ? 'Sí' : 'No'
  if (typeof value === 'string' && ['directorOficina', 'userId'].includes(key)) {
    return usersMap.get(normalized(value)) || 'Usuario no disponible'
  }
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  return 'Dato registrado'
}

function buildOperation(events, key, operationId, activeIds, usersMap, officesMap) {
  const ordered = [...events].sort((left, right) => (timestamp(left) ?? Number.MAX_SAFE_INTEGER) - (timestamp(right) ?? Number.MAX_SAFE_INTEGER))
  const metadata = ordered.map(event => ({ event, ...actionAndPhase(event), timestamp: timestamp(event) }))
  const actions = new Set(metadata.map(item => item.action).filter(Boolean))
  const officeCodes = new Set(ordered.map(event => String(event?.properties?.['gdo:oficinaAfectada'] || '').trim()).filter(Boolean))
  const actorIds = new Set(ordered.map(event => String(event?.properties?.['gdo:usuarioResponsable'] || '').trim()).filter(Boolean))
  const userConflict = actions.has('INCORPORAR_GRUPO_GENERAL') &&
    new Set(ordered.map(event => event.properties?.['gdo:usuarioAfectado'])).size > 1
  const inconsistent = userConflict || !compatibleActionSet(actions) || officeCodes.size > 1 || actorIds.size > 1
  const first = metadata.find(item => item.phase === 'INICIADA') || metadata[0]
  const finals = metadata.filter(item => finalPhases.has(item.phase) || !item.phase.startsWith('GRUPO_GENERAL_') && ['COMPLETADA', 'RECHAZADA', 'PARCIAL', 'REVISION_REQUERIDA', 'FALLIDA', 'ERROR'].includes(normalized(item.event?.properties?.['gdo:resultadoOperacion'])))
  const lastFinal = finals.at(-1)
  const officeCode = [...officeCodes][0] || ''
  const actorId = [...actorIds][0] || ''
  const affectedIds = [...new Set(ordered.map(event => String(event?.properties?.['gdo:usuarioAfectado'] || '').trim()).filter(Boolean))]
  const batch = key.startsWith('members:')
  const pending = new Set(metadata.filter(item => item.phase === 'INICIADA').map(item => item.detail.operationId))
  for (const item of finals) if (item.phase === 'COMPLETADA') pending.delete(item.detail.operationId)
  const result = batch && pending.size && !inconsistent
    ? ([...pending].some(id => activeIds.has(id)) ? 'in-progress' : 'observations')
    : resultFor(ordered, operationId, activeIds, inconsistent)
  const issues = metadata.flatMap(item => {
    const issue = issueForPhase(item.phase) || issueForPhase(normalized(item.event?.properties?.['gdo:resultadoOperacion']))
    return issue ? [{ event: item.event, phase: item.phase, message: issue }] : []
  })
  if (inconsistent) issues.unshift({ event: first?.event, phase: '', message: 'Los eventos asociados al identificador presentan datos de oficina, responsable u operación diferentes. Requiere revisión.' })
  if (result === 'verify' && !issues.length) issues.push({ event: first?.event, phase: first?.phase || '', message: 'No hay evidencia de cierre ni de ejecución activa. Verifica el resultado antes de considerarla completada.' })
  return {
    id: key,
    operationId,
    action: actions.values().next().value || '',
    operation: batch ? 'Incorporación de integrantes' : labelOperation(actions.values().next().value || ''),
    actorId,
    actor: usersMap.get(normalized(actorId)) || 'Usuario no identificado',
    officeCode,
    office: normalized(officeCode) === 'SIN_DEPENDENCIA' || !officeCode ? 'Sin dependencia' : officesMap.get(normalized(officeCode)) || officeCode,
    affectedUsers: affectedIds.map(id => ({ id, name: usersMap.get(normalized(id)) || 'Usuario no disponible' })),
    result,
    startAt: first?.timestamp ?? timestamp(ordered[0]) ?? null,
    endAt: lastFinal?.timestamp ?? null,
    stages: metadata.map(item => ({
      id: item.event?.id || `${key}-stage-${item.timestamp ?? 'unknown'}`,
      name: (phaseNames[item.phase] || 'Etapa registrada') + (batch ? ' · ' + item.event.properties['gdo:usuarioAfectado'] : ''),
      phase: item.phase,
      timestamp: item.timestamp,
      observation: issueForPhase(item.phase) || issueForPhase(normalized(item.event?.properties?.['gdo:resultadoOperacion'])),
      eventResult: normalized(item.event?.properties?.['gdo:resultadoOperacion']),
    })),
    observations: issues,
    changes: compareValues(ordered, usersMap),
    searchText: normalized([labelOperation(actions.values().next().value || ''), actorId, usersMap.get(normalized(actorId)), officeCode,
      officesMap.get(normalized(officeCode)), ...affectedIds, ...affectedIds.map(id => usersMap.get(normalized(id)))].join(' ')),
  }
}

export function groupAdminAuditOperations(events = [], { activeOperations = [], users = [], offices = [] } = {}) {
  const usersMap = namesById(users)
  const officesMap = officeNamesByCode(offices)
  const activeIds = new Set(activeOperations.map(item => typeof item === 'string' ? item : item?.operationId).filter(Boolean))
  const groups = new Map()
  events.forEach((event, index) => {
    const detail = eventDetail(event)
    const operationId = typeof detail.operationId === 'string' && detail.operationId.trim() ? detail.operationId.trim() : null
    const batch = actionAndPhase(event).action === 'INCORPORAR_PARTICIPANTE' && typeof detail.batchId === 'string' && detail.batchId
    const key = batch ? 'members:' + JSON.stringify([event.properties['gdo:usuarioResponsable'], event.properties['gdo:oficinaAfectada'], batch])
      : operationId || `legacy:${event?.id || index}`
    if (!groups.has(key)) groups.set(key, { operationId: batch || operationId, events: [] })
    groups.get(key).events.push(event)
  })
  return [...groups].map(([key, group]) => buildOperation(group.events, key, group.operationId, activeIds, usersMap, officesMap))
    .sort((left, right) => (right.startAt ?? -1) - (left.startAt ?? -1))
}

export function filterAdminAuditOperations(operations = [], query = '') {
  const term = normalized(query)
  return term ? operations.filter(operation => operation.searchText.includes(term)) : operations
}

export function formatAdminAuditDateTime(value) {
  if (!Number.isFinite(value)) return { date: 'No disponible', time: 'No disponible' }
  const date = new Date(value)
  return {
    date: new Intl.DateTimeFormat('es-PE', { timeZone: 'America/Lima', day: '2-digit', month: '2-digit', year: 'numeric' }).format(date),
    time: new Intl.DateTimeFormat('es-PE', { timeZone: 'America/Lima', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(date),
  }
}

export const adminAuditResultLabels = {
  completed: 'Completada', 'in-progress': 'En proceso', observations: 'Con observaciones',
  failed: 'Fallida', rejected: 'Rechazada', verify: 'Por verificar',
}
