import assert from 'node:assert/strict'
import test from 'node:test'
import { recipientAccountLabel, verifiedUnitRecipientOptions } from './documentRecipientOptions.js'

test('recipient unit selector exposes only same-dependency units with an available verified head', () => {
  const units = [
    { id: 'unit-a', name: 'Oficina de Planeamiento', dependency: 'dti', status: 'ACTIVA' },
    { id: 'unit-b', name: 'Unidad sin destinatario', dependency: 'dti', status: 'ACTIVA' },
    { id: 'unit-c', name: 'Oficina ajena', dependency: 'dsa', status: 'ACTIVA' },
    { id: 'unit-d', name: 'Unidad inactiva', dependency: 'dti', status: 'INACTIVA' },
  ]
  const principals = [
    { id: 'head-a', role: 'jefe-unidad', dependency: 'dti', deliveryAvailable: true, unit: { id: 'unit-a' } },
    { id: 'head-c', role: 'jefe-unidad', dependency: 'dsa', deliveryAvailable: true, unit: { id: 'unit-c' } },
    { id: 'head-disabled', role: 'jefe-unidad', dependency: 'dti', deliveryAvailable: false, unit: { id: 'unit-b' } },
    { id: 'head-d', role: 'jefe-unidad', dependency: 'dti', deliveryAvailable: true, unit: { id: 'unit-d' } },
  ]
  assert.deepEqual(verifiedUnitRecipientOptions(units, principals, 'DTI'), [
    { id: 'head-a', label: 'Oficina de Planeamiento', recipient: principals[0] },
  ])
})

test('generic account labels use a verified unit relation when present and preserve account identity', () => {
  const recipient = { id: 'person-a', displayName: 'Persona destinataria' }
  assert.equal(recipientAccountLabel(recipient, [{ id: 'person-a', unit: { name: 'Unidad de Atención' } }]),
    'Unidad de Atención · Persona destinataria')
  assert.equal(recipientAccountLabel(recipient, []), 'Persona destinataria')
})
