import test from 'node:test'
import assert from 'node:assert/strict'
import { directorReceiptOptions, getDocumentSubmissionError } from './documentValidation.js'

function complete(roleId = 'director-dti') {
  return {
    fields: { documentType: 'Oficio', documentPeriod: '2026 - II', priority: 'Alta', subject: 'Prueba', description: 'Documento de prueba' },
    issuer: { roleId, dependencyId: 'DTI', issuerCode: 'DTI' },
    dependency: { id: 'DSA', available: true, currentEmissionFlowSupportsReception: true }, unit: { id: 'dsa-direccion' },
    position: { id: 'dsa-puesto-direccion', available: true }, recipient: { id: 'director-dsa', role: 'direccion', deliveryAvailable: true }, officialEmission: true,
    counter: { next: '0001' }, counterError: '', mainDocument: { name: 'oficio.pdf' },
  }
}

test('complete director submissions pass for both dependency roles and the generic director role', () => {
  for (const roleId of ['director-dti', 'director-dsa', 'director']) assert.equal(getDocumentSubmissionError(complete(roleId)), '')
})

test('an internal issuer configuration error is not reported as empty fields', () => {
  const input = complete()
  input.issuer.issuerCode = ''
  assert.match(getDocumentSubmissionError(input), /código de emisor/)
})

test('same-dependency formal delivery is permitted for internal office communications', () => {
  const input = complete()
  input.dependency.id = 'DTI'
  assert.equal(getDocumentSubmissionError(input), '')
})

test('an individually addressed submission requires the configured recipient inbox', () => {
  const input = complete('jefe-unidad-dti')
  input.recipient.deliveryAvailable = false
  assert.match(getDocumentSubmissionError(input), /bandeja personal configurada/)
  input.recipient.deliveryAvailable = true
  assert.equal(getDocumentSubmissionError(input), '')
})

test('a non-official generic submission requires its legacy recipient but never forces unsupported period or priority', () => {
  const input = complete('jefe-unidad-dsa')
  input.officialEmission = false
  input.recipient = { inboxNodeId: 'recipient-folder' }
  input.fields.documentPeriod = ''; input.fields.priority = ''; input.issuer.issuerCode = ''
  assert.equal(getDocumentSubmissionError(input), '')
  input.fields.documentType = ''
  assert.match(getDocumentSubmissionError(input), /tipo documental/)
})

test('missing content identifies the exact field or the pending PDF', () => {
  const input = complete()
  input.fields.description = '  '
  assert.equal(getDocumentSubmissionError(input), 'Completa: descripción.')
  input.fields.description = 'Contenido'
  input.mainDocument = null
  assert.match(getDocumentSubmissionError(input), /PDF principal/)
})
for (const role of ['director-dti', 'jefe-unidad-dti', 'especialista-dti']) test(`${role} can submit an own numbered emission without recipient`, () => {
  const i = complete(role); i.officialEmission = true; delete i.dependency; delete i.recipient
  assert.equal(getDocumentSubmissionError(i), '')
})
test('a selected office requires an explicit primary addressee', () => {
  const i = complete('especialista-dti')
  i.recipient = null
  assert.match(getDocumentSubmissionError(i), /destinatario principal/)
})


test('each direction can choose the verified receiving office without choosing a personal account', () => {
  const offices = ['DSA', 'DTI', 'OTHER'].map(id => ({ id, available: true, officeReceiptAvailable: id !== 'OTHER' }))
  for (const [source, receiver] of [['DTI', 'DSA'], ['DSA', 'DTI']]) {
    const [dependency] = directorReceiptOptions(offices, [receiver])
    assert.equal(dependency.id, receiver.toLowerCase())
    assert.equal(dependency.available, true)
    const input = complete('director-' + source.toLowerCase())
    assert.equal(getDocumentSubmissionError({ ...input, dependency, recipient: null }), '')
  }
  const [denied] = directorReceiptOptions(offices, ['OTHER'])
  assert.equal(denied.available, false)
  assert.match(getDocumentSubmissionError({ ...complete('director-dti'), dependency: denied, recipient: null }), /recepci.n configurada/)
})
