const actionLabels = {
  RETIRAR_OFICINA: 'Retiro de oficina',
  CREAR_OFICINA: 'Creó una oficina',
  EDITAR_OFICINA: 'Actualizó una oficina',
  ACTIVAR_OFICINA: 'Activó una oficina',
  DESACTIVAR_OFICINA: 'Desactivó una oficina',
  VINCULAR_OFICINA_EXISTENTE: 'Vinculó una oficina existente',
  LINK_EXISTING_OFFICES: 'Vinculó oficinas existentes',
  VINCULAR_OFICINAS_EXISTENTES: 'Vinculó oficinas existentes',
  CREAR_USUARIO_LOCAL: 'Creó un usuario',
  DESIGNAR_DIRECTOR: 'Designó un Director',
  ASIGNAR_DIRECTOR: 'Asignó un Director',
  CAMBIAR_DIRECTOR: 'Cambió el Director',
  RETIRAR_FUNCION_DIRECCION: 'Retiró una designación de Dirección',
  INCORPORAR_PARTICIPANTE: 'Incorporó un integrante',
  RETIRAR_PARTICIPANTE: 'Retiró un integrante',
  ELIMINAR_GRUPO: 'Eliminó un grupo autorizado',
  CREAR_GRUPO: 'Creó un grupo institucional',
}

const resultLabels = {
  COMPLETADA: 'Completada',
  RECHAZADA: 'Rechazada',
  INICIADA: 'En curso',
  PARCIAL: 'Requiere revisión',
  REVISION_REQUERIDA: 'Requiere revisión',
  'REVISIÓN_REQUERIDA': 'Requiere revisión',
  GRUPO_CREADO: 'En curso',
  MEMBRESIAS_VERIFICADAS: 'En curso',
  CUENTA_CREADA: 'En curso',
  ALTA_NO_CONFIRMADA: 'No confirmada',
  ASIGNACION_PENDIENTE: 'Pendiente de asignación',
}

const normalized = value => String(value || '').trim().toLocaleLowerCase('es')

function operationDetail(event) {
  try {
    const detail = event?.properties?.['gdo:detalleOperacion']
    return typeof detail === 'string' ? JSON.parse(detail) : detail || {}
  } catch { return {} }
}

function actionOf(event) {
  const encoded = String(event?.properties?.['gdo:accionAdministrativa'] || '')
  const separator = encoded.lastIndexOf(':')
  const action = separator > 0 ? encoded.slice(0, separator) : encoded
  return actionLabels[action] || 'Registró una operación administrativa'
}

function eventTimestamp(event) {
  const raw = event?.properties?.['gdo:fechaOperacion'] || event?.createdAt
  const timestamp = Date.parse(raw || '')
  return Number.isFinite(timestamp) ? timestamp : null
}

export function adminGeneralOverviewCounts({ offices, officesAvailable, directory, directoryAvailable }) {
  const registered = officesAvailable && Array.isArray(offices) ? offices : null
  const directoryOfficeRows = directoryAvailable && directory?.source === 'alfresco' && Array.isArray(directory.offices)
    ? directory.offices : null
  const users = directoryAvailable && directory?.source === 'alfresco' && Array.isArray(directory.users)
    ? new Set(directory.users.map(user => normalized(user.id)).filter(Boolean)).size : null

  const officeMap = directoryOfficeRows && new Map(directoryOfficeRows.map(office => [normalized(office.id), office]))
  const completeCoverage = registered !== null && officeMap !== null && registered.every(office => {
    const directoryOffice = officeMap.get(normalized(office.codigoOficina))
    return directoryOffice?.source === 'PERSISTED_ALFRESCO_OFFICE' && directoryOffice.persistentId === office.id
  })
  const hasCurrentDirector = office => {
    if (!office.directorOficina) return false
    const row = officeMap?.get(normalized(office.codigoOficina))
    return row?.source === 'PERSISTED_ALFRESCO_OFFICE' && row.directorResolution === 'UNIQUE' &&
      row.directors?.length === 1 && row.directors[0].id === office.directorOficina
  }

  return {
    registeredOffices: registered?.length ?? null,
    registeredUsers: users,
    activeOffices: completeCoverage ? registered.filter(office => office.oficinaActiva === true && hasCurrentDirector(office)).length : null,
    officesWithoutDirector: completeCoverage ? registered.filter(office => !hasCurrentDirector(office)).length : null,
  }
}

export function recentAdminActivity(events = [], offices = [], directoryUsers = [], limit = 5) {
  const officesByCode = new Map(offices.map(office => [normalized(office.codigoOficina), office]))
  const usersById = new Map(directoryUsers.map(user => [normalized(user.id), user]))
  const latestByOperation = new Map()
  for (const event of events) {
    const detail = operationDetail(event)
    const key = detail.operationId || event.id
    if (!key) continue
    const current = latestByOperation.get(key)
    if (!current || (eventTimestamp(event) ?? -1) > (eventTimestamp(current) ?? -1)) latestByOperation.set(key, event)
  }

  return [...latestByOperation.values()].sort((a, b) => (eventTimestamp(b) ?? -1) - (eventTimestamp(a) ?? -1))
    .slice(0, limit).map(event => {
      const properties = event.properties || {}
      const officeCode = normalized(properties['gdo:oficinaAfectada'])
      const affectedUserId = normalized(properties['gdo:usuarioAfectado'])
      const office = officesByCode.get(officeCode)
      const person = usersById.get(affectedUserId)
      const rawResult = String(properties['gdo:resultadoOperacion'] || operationDetail(event).phase || '').toUpperCase()
      return {
        id: event.id,
        operation: actionOf(event),
        related: office ? office.nombreOficina || office.siglaOficina
          : person ? person.displayName || person.name || 'Usuario relacionado'
            : officeCode ? 'Oficina relacionada' : affectedUserId ? 'Usuario relacionado' : '',
        timestamp: eventTimestamp(event),
        result: resultLabels[rawResult] || 'Registrada',
      }
    })
}

export function formatAdminActivityDate(timestamp) {
  if (!Number.isFinite(timestamp)) return 'Fecha no disponible'
  return new Intl.DateTimeFormat('es-PE', { timeZone: 'America/Lima', dateStyle: 'short', timeStyle: 'short' }).format(timestamp)
}
