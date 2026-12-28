const normalized = value => String(value || '').trim().toLowerCase()

export function verifiedUnitRecipientOptions(units, principals, dependencyId) {
  if (!Array.isArray(units) || !Array.isArray(principals) || !dependencyId) return []
  const dependency = normalized(dependencyId)
  return units.flatMap(unit => {
    if ((unit?.dependency != null && normalized(unit.dependency) !== dependency) ||
        (unit?.status != null && unit.status !== 'ACTIVA') ||
        typeof unit.name !== 'string' || !unit.name.trim()) return []
    const principal = principals.find(person => normalized(person.dependency) === dependency &&
      (person.functionalRole || person.role) === 'jefe-unidad' && person.deliveryAvailable === true && person.unit?.id === unit.id)
    return principal ? [{ id: principal.id, label: unit.name.trim(), recipient: principal }] : []
  })
}

export function recipientAccountLabel(recipient, hierarchyRecipients) {
  const related = hierarchyRecipients.find(person => person.id === recipient.id)
  return related?.unit?.name ? `${related.unit.name} · ${recipient.displayName}` : recipient.displayName
}
