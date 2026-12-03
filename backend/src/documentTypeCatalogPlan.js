
function normalizedValues(values) {
  if (!Array.isArray(values) || !values.length) throw new Error('DOCUMENT_TYPE_CATALOG_INVALID')
  const seen = new Set()
  return values.map(item => {
    if (!item || typeof item.value !== 'string' || !item.value.trim() ||
        typeof item.label !== 'string' || !item.label.trim() || seen.has(item.value)) {
      throw new Error('DOCUMENT_TYPE_CATALOG_INVALID')
    }
    seen.add(item.value)
    return { value: item.value, label: item.label }
  })
}

export function planDocumentTypeCatalog(model, aspect, values) {
  if (model?.name !== 'gd_uac' || model.namespacePrefix !== 'gd' ||
      model.namespaceUri !== 'https://uandina.edu.pe/model/gd/1.0' || model.status !== 'ACTIVE' ||
      aspect?.name !== 'clasificacion' || !Array.isArray(aspect.properties)) {
    throw new Error('DOCUMENT_TYPE_MODEL_IDENTITY_MISMATCH')
  }
  const desired = normalizedValues(values)
  const matches = aspect.properties.filter(property => property.name === 'tipoDocumental')
  if (matches.length !== 1) throw new Error('DOCUMENT_TYPE_MODEL_PROPERTY_REQUIRED')
  const current = matches[0]
  if (current.dataType !== 'd:text' || current.multiValued !== false ||
      current.mandatory !== false || current.mandatoryEnforced !== false ||
      current.defaultValue !== undefined && current.defaultValue !== null) {
    throw new Error('DOCUMENT_TYPE_MODEL_PROPERTY_CONFLICT')
  }
  const constraints = current.constraints || []
  const lists = constraints.filter(constraint => constraint?.type === 'LIST')
  if (lists.length > 1) throw new Error('DOCUMENT_TYPE_MODEL_CONSTRAINT_CONFLICT')

  // Compatible con la respuesta real de Alfresco CMM.
  const parameters = lists[0]?.parameters
  const existingValues = Array.isArray(parameters)
    ? parameters.find(param => param.name === 'allowedValues')?.listValue
    : parameters?.allowedValues

  if (lists.length && (!Array.isArray(existingValues) ||
      existingValues.some(item => typeof item === 'string' ? !desired.some(value => value.value === item) :
        !desired.some(value => value.value === item?.value)) ||
      desired.some(value => !existingValues.some(item => (typeof item === 'string' ? item : item?.value) === value.value)))) {
    throw new Error('DOCUMENT_TYPE_MODEL_CATALOG_CONFLICT')
  }

  // Si la LIST ya coincide, conservarla sin modificaciones.
  if (lists.length) {
    return { name: 'clasificacion', properties: aspect.properties, changed: false, values: desired }
  }

  const listConstraint = { type: 'LIST', parameters: { allowedValues: desired.map(item => item.value), caseSensitive: true } }
  const nextProperty = { ...current, constraints: [...constraints.filter(constraint => constraint?.type !== 'LIST'), listConstraint] }
  const properties = aspect.properties.map(property => property.name === 'tipoDocumental' ? nextProperty : property)
  const changed = JSON.stringify(current) !== JSON.stringify(nextProperty)
  return { name: 'clasificacion', properties, changed, values: desired }
}
