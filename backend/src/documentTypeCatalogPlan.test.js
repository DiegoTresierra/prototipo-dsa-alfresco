import test from 'node:test'
import assert from 'node:assert/strict'
import { planDocumentTypeCatalog } from './documentTypeCatalogPlan.js'

const model = { name: 'gd_uac', namespacePrefix: 'gd', namespaceUri: 'https://uandina.edu.pe/model/gd/1.0', status: 'ACTIVE' }
const values = [{ value: 'OFICIO', label: 'Oficio' }, { value: 'RESOLUCION', label: 'Resolución' }]
const aspect = properties => ({ name: 'clasificacion', properties })
const property = { name: 'tipoDocumental', prefixedName: 'gd:tipoDocumental', title: 'Tipo documental',
  dataType: 'd:text', multiValued: false, mandatory: false, mandatoryEnforced: false, indexed: false }

test('adds only the type LIST constraint while preserving its property definition', () => {
  const original = { ...property }
  const plan = planDocumentTypeCatalog(model, aspect([original, { name: 'other', dataType: 'd:text' }]), values)
  assert.equal(plan.changed, true)
  assert.deepEqual(plan.properties[0], { ...original, constraints: [{ type: 'LIST', parameters: { allowedValues: values.map(item => item.value), caseSensitive: true } }] })
  assert.deepEqual(plan.properties[1], { name: 'other', dataType: 'd:text' })
  assert.deepEqual(original, property)
})

test('rejects duplicate types, incompatible properties, and replacement of a different existing catalog', () => {
  assert.throws(() => planDocumentTypeCatalog(model, aspect([property]), [values[0], values[0]]), /CATALOG_INVALID/)
  assert.throws(() => planDocumentTypeCatalog(model, aspect([{ ...property, multiValued: true }]), values), /PROPERTY_CONFLICT/)
  assert.throws(() => planDocumentTypeCatalog(model, aspect([{ ...property, constraints: [
    { type: 'LIST', parameters: { allowedValues: ['OFICIO'] } },
  ] }]), values), /CATALOG_CONFLICT/)
})
