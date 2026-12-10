import test from 'node:test'
import assert from 'node:assert/strict'
import { assertDocumentType, documentTypeCatalog, documentTypesForRole } from './documentTypeCatalog.js'

const model = values => ({ properties: { 'gd:tipoDocumental': {
  dataType: 'd:text', multiValued: false, constraints: [{ type: 'LIST', parameters: { allowedValues: values } }],
} } })

test('reads canonical types and labels only from Alfresco list constraints', () => {
  const catalog = model([
    { value: 'OFICIO', label: 'Oficio' },
    { value: 'MEMORANDO', label: 'Memorando' },
  ])
  assert.deepEqual(documentTypeCatalog(catalog), [
    { value: 'OFICIO', label: 'Oficio' },
    { value: 'MEMORANDO', label: 'Memorando' },
  ])
  assert.equal(assertDocumentType(catalog, 'OFICIO'), 'OFICIO')
  assert.throws(() => assertDocumentType(catalog, 'Oficio'), /DOCUMENT_TYPE_NOT_ALLOWED/)
})

test('uses approved display labels when Alfresco LIST stores canonical string values', () => {
  const catalog = model(['OFICIO', 'PROVEIDO', 'RESOLUCION'])
  assert.deepEqual(documentTypeCatalog(catalog), [
    { value: 'OFICIO', label: 'Oficio' },
    { value: 'PROVEIDO', label: 'Proveído' },
    { value: 'RESOLUCION', label: 'Resolución' },
  ])
})

test('missing, ambiguous, or duplicate catalog constraints fail closed', () => {
  assert.throws(() => documentTypeCatalog({ properties: { 'gd:tipoDocumental': { dataType: 'd:text', multiValued: false } } }),
    /DOCUMENT_TYPE_CATALOG_REQUIRED/)
  assert.throws(() => documentTypeCatalog(model(['OFICIO', 'OFICIO'])), /DOCUMENT_TYPE_CATALOG_INVALID/)
  assert.throws(() => documentTypeCatalog(model([])), /DOCUMENT_TYPE_CATALOG_INVALID/)
})

test('only Direction receives RESOLUCION as an available type', () => {
  const catalog = model(['OFICIO', 'RESOLUCION'])
  assert.deepEqual(documentTypesForRole(catalog, { functionalRole: 'direccion' }), [
    { value: 'OFICIO', label: 'Oficio' }, { value: 'RESOLUCION', label: 'Resolución' },
  ])
  assert.deepEqual(documentTypesForRole(catalog, { functionalRole: 'especialista' }), [
    { value: 'OFICIO', label: 'Oficio' },
  ])
})
