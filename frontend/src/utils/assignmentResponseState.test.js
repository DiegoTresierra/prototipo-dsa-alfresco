import test from 'node:test'
import assert from 'node:assert/strict'
import { responseControls, responseReceipt, responseStatus } from './assignmentResponseState.js'

const controls = (outcome, options = {}) => responseControls({ status: { outcome, writesEnabled: true },
  csrfToken: 'fixture', text: 'Texto editado', ...options })
const saved = { description: 'Texto original', file: new Blob(['%PDF-1.7']) }

test('availability and prior attempts never replace or lock the editable text', () => {
  for (const outcome of ['CHECKING', 'UNAVAILABLE', 'PENDING', 'RECOVERABLE', 'AVAILABLE']) {
    assert.equal(controls(outcome, { attempt: saved }).editable, true)
    assert.equal(controls(outcome, { attempt: saved }).canSend, false)
  }
  assert.equal(controls('AVAILABLE').canSend, true)
  assert.equal(controls('AVAILABLE', { text: ' ' }).canSend, false)
  assert.equal(controls('AVAILABLE', { busy: true }).editable, false)
  assert.equal(controls('INACTIVE').editable, false)
  assert.equal(controls('IN_PROPOSALS').editable, false)
})

test('recovery uses the same pending intent or a verified Alfresco draft and still requires write authorization', () => {
  assert.equal(controls('PENDING', { attempt: saved }).canResume, true)
  assert.equal(controls('PENDING').canResume, false)
  assert.equal(controls('RECOVERABLE').canResume, true)
  assert.equal(controls('RECOVERABLE', { csrfToken: null }).canResume, false)
  assert.equal(controls('RECOVERABLE', { status: { outcome: 'RECOVERABLE', writesEnabled: false } }).canResume, false)
  assert.equal(controls('AVAILABLE', { validating: true }).canSend, false)
})

test('only a verified submission receipt marks the response as sent', () => {
  const body = { outcome: 'SUBMITTED', persistence: 'alfresco', writesEnabled: false,
    process: { processId: 'fixture', state: 'EN_REVISION_DIRECCION' }, recipient: { userId: 'director', functionalRole: 'direccion' } }
  assert.ok(responseReceipt(body, 'direccion'))
  assert.ok(responseStatus(body, 'direccion').receipt)
  assert.equal(controls('SUBMITTED', { receipt: body }).editable, false)
  assert.throws(() => responseStatus(body, 'jefe-unidad'), /INVALID_SUBMISSION_STATUS/)
  assert.throws(() => responseStatus({ ...body, process: { ...body.process, state: 'BORRADOR' } }, 'direccion'), /INVALID_SUBMISSION_STATUS/)
  assert.throws(() => responseStatus({ ...body, persistence: 'local' }, 'direccion'), /INVALID_SUBMISSION_STATUS/)
})
