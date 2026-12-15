import assert from 'node:assert/strict'
import test from 'node:test'
import { handleAdminAuditDialogCancel, syncAdminAuditDialog } from './adminGeneralAuditDialog.js'

test('opens the native detail dialog and moves focus to its close control', () => {
  const calls = []
  const dialog = { open: false, showModal() { this.open = true; calls.push('open') }, close() { this.open = false; calls.push('close') } }
  syncAdminAuditDialog(dialog, true, () => calls.push('focus'))
  assert.deepEqual(calls, ['open', 'focus'])
  assert.equal(dialog.open, true)
})

test('closes the detail dialog when selection clears and handles Escape without losing state elsewhere', () => {
  const calls = []
  const dialog = { open: true, showModal() { this.open = true; calls.push('open') }, close() { this.open = false; calls.push('close') } }
  syncAdminAuditDialog(dialog, false)
  assert.equal(dialog.open, false)
  let prevented = false
  handleAdminAuditDialogCancel({ preventDefault() { prevented = true } }, () => calls.push('escape-close'))
  assert.equal(prevented, true)
  assert.deepEqual(calls, ['close', 'escape-close'])
})
