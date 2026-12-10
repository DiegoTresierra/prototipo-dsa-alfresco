
const failure = (message, status = 503) => { throw Object.assign(new Error(message), { status }) }
const documentTypeLabels = new Map([
  ['OFICIO', 'Oficio'],
  ['MEMORANDO', 'Memorando'],
  ['INFORME', 'Informe'],
  ['CARTA', 'Carta'],
  ['PROVEIDO', 'Proveído'],
  ['RESOLUCION', 'Resolución'],
])

export function documentTypeCatalog(model) {
  const property = model?.properties?.['gd:tipoDocumental']
  if (!property || property.dataType !== 'd:text' || property.multiValued !== false || property.protected === true) {
    failure('DOCUMENT_TYPE_MODEL_REQUIRED')
  }
  const lists = (property.constraints || []).filter(constraint => constraint?.type === 'LIST')
  // Compatible con los parámetros de Alfresco CMM y el formato anterior.
  const parameters = lists[0]?.parameters
  const allowedValues = Array.isArray(parameters)
    ? parameters.find(param => param?.name === 'allowedValues')?.listValue
    : parameters?.allowedValues

  if (lists.length !== 1 || !Array.isArray(allowedValues)) failure('DOCUMENT_TYPE_CATALOG_REQUIRED')

  const values = allowedValues.map(item => {
    const value = typeof item === 'string' ? item : item?.value
    const label = typeof item === 'string' ? undefined : item?.label
    if (typeof value !== 'string' || !value.trim() || value !== value.trim() ||
        label !== undefined && (typeof label !== 'string' || !label.trim())) failure('DOCUMENT_TYPE_CATALOG_INVALID')
    return { value, label: label || documentTypeLabels.get(value) || value }
  })
  if (!values.length || new Set(values.map(item => item.value)).size !== values.length) failure('DOCUMENT_TYPE_CATALOG_INVALID')
  return values
}

export function assertDocumentType(model, value) {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim()) failure('DOCUMENT_TYPE_REQUIRED', 422)
  const catalog = documentTypeCatalog(model)
  if (!catalog.some(item => item.value === value)) failure('DOCUMENT_TYPE_NOT_ALLOWED', 422)
  return value
}

export function documentTypesForRole(model, identity) {
  const catalog = documentTypeCatalog(model)
  return identity?.functionalRole === 'direccion'
    ? catalog
    : catalog.filter(item => item.value !== 'RESOLUCION')
}
