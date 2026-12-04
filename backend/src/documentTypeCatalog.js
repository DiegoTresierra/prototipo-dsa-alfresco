const failure = (message) => Object.assign(new Error(message), { status: 503 })
const labels = new Map([
  ['OFICIO', 'Oficio'], ['MEMORANDO', 'Memorando'], ['INFORME', 'Informe'],
  ['CARTA', 'Carta'], ['PROVEIDO', 'Proveído'], ['RESOLUCION', 'Resolución'],
])

export function documentTypesForRole(aspect, identity) {
  const properties = Array.isArray(aspect?.properties) ? aspect.properties.filter(property => property?.name === 'tipoDocumental') : []
  const [property] = properties
  if (properties.length !== 1 || property.dataType !== 'd:text' || property.multiValued !== false || property.protected === true) {
    throw failure('DOCUMENT_TYPE_MODEL_REQUIRED')
  }
  const lists = Array.isArray(property.constraints) ? property.constraints.filter(constraint => constraint?.type === 'LIST') : []
  const parameters = lists[0]?.parameters
  const allowedValues = Array.isArray(parameters)
    ? parameters.find(param => param?.name === 'allowedValues')?.listValue
    : parameters?.allowedValues
  if (lists.length !== 1 || !Array.isArray(allowedValues)) throw failure('DOCUMENT_TYPE_CATALOG_REQUIRED')
  const catalog = allowedValues.map(item => {
    const value = typeof item === 'string' ? item : item?.value
    const label = typeof item === 'string' ? undefined : item?.label
    if (typeof value !== 'string' || !value.trim() || value !== value.trim() ||
        label !== undefined && (typeof label !== 'string' || !label.trim())) throw failure('DOCUMENT_TYPE_CATALOG_INVALID')
    return { value, label: label || labels.get(value) || value }
  })
  if (!catalog.length || new Set(catalog.map(item => item.value)).size !== catalog.length) throw failure('DOCUMENT_TYPE_CATALOG_INVALID')
  return identity.functionalRole === 'direccion' ? catalog : catalog.filter(item => item.value.toUpperCase() !== 'RESOLUCION')
}
