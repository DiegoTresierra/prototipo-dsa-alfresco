export function isDirectorRole(roleId) {
  return roleId === 'director' || String(roleId || '').startsWith('director-')
}

export function directorReceiptOptions(dependencies, allowedCodes) {
  const codes = new Set(allowedCodes.map(code => code.toUpperCase()))
  return dependencies.filter(dependency => codes.has(dependency.id.toUpperCase())).map(dependency => ({
    ...dependency,
    id: dependency.id.toLowerCase(),
    available: dependency.available === true && dependency.officeReceiptAvailable === true,
  }))
}

export function getDocumentSubmissionError({ fields, issuer, dependency, recipient, counter, counterError, counterPending = false, mainDocument, officialEmission = false }) {
  const labels = { documentType: 'tipo documental', documentPeriod: 'periodo', priority: 'prioridad', subject: 'asunto', description: 'descripción' }
  const missing = Object.entries(labels).filter(([name]) =>
    (officialEmission || !['documentPeriod', 'priority'].includes(name)) && !String(fields[name] || '').trim()).map(([, label]) => label)
  if (missing.length) return `Completa: ${missing.join(', ')}.`
  if (dependency && (!dependency.available || dependency.currentEmissionFlowSupportsReception === false)) return 'La oficina seleccionada no tiene una recepción configurada para este piloto.'
  if (!dependency && !officialEmission) return 'Selecciona una dependencia destinataria disponible en la lista.'
  if (dependency && officialEmission && !recipient && dependency.officeReceiptAvailable !== true) return 'Selecciona un destinatario principal de la estructura vigente.'
  if (dependency && recipient && recipient.deliveryAvailable === false) return 'El destinatario no tiene una bandeja personal configurada para recibir documentos.'
  if (dependency && !officialEmission && !recipient?.inboxNodeId) return 'El puesto seleccionado no tiene una cuenta destinataria con bandeja configurada en el servidor.'
  if (officialEmission && isDirectorRole(issuer.roleId) && !issuer.issuerCode) return 'La sesión no tiene un código de emisor configurado. Revisa la dependencia y unidad asignadas a tu cuenta.'
  if (counterError) return counterError
  if (!counter.next && !counterPending) return 'No se pudo obtener el correlativo del documento para el emisor actual.'
  if (!mainDocument) return 'Selecciona el PDF principal y espera a que termine su validación.'
  return ''
}
