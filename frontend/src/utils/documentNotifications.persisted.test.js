import assert from 'node:assert/strict'
import { test } from 'node:test'
import { persistedDocumentNotifications } from './documentNotifications.js'

test('notices require a current authorized Alfresco inbox document and a matching persisted assignment', () => {
  const document = { id: 'pdf-1', subject: 'Prueba institucional', createdAt: '2026-11-25T10:00:00Z' }
  const dispatch = { documentId: 'pdf-1', priority: 'Alta', recipients: [
    { id: 'assignment-1', userId: 'user-1', status: 'ASIGNADO', createdAt: '2026-11-25T11:00:00Z' },
    { id: 'assignment-2', userId: 'user-2', status: 'ASIGNADO' },
  ] }
  const notices = persistedDocumentNotifications([document], [dispatch, dispatch], 'user-1')
  assert.equal(notices.length, 2)
  assert.equal(notices.filter(item => item.type === 'assignment-created').length, 1)
  assert.equal(notices.find(item => item.type === 'assignment-created').detectedAt, '2026-11-25T11:00:00Z')
  assert.equal(persistedDocumentNotifications([], [dispatch], 'user-1').length, 0)
  assert.equal(persistedDocumentNotifications([document], [dispatch], 'user-3').length, 1)
  const read = persistedDocumentNotifications([document], [dispatch], 'user-1', [{ id: notices[1].id, isRead: true }])
  assert.equal(read.filter(item => item.isRead).length, 1)
})

test('derives near, overdue and attended notices from backend deadline projections and deduplicates by assignment event', () => {
  const document = { id: 'pdf-2', subject: 'Encargo DSA' }
  const dispatch = { documentId: 'pdf-2', priority: 'Normal', recipients: [
    { id: 'assignment-near', userId: 'user-1', status: 'ASIGNADO', deadline: { status: 'ULTIMO_DIA', dueDate: '2026-12-02' } },
    { id: 'assignment-overdue', userId: 'user-1', status: 'DESPACHADO', deadline: { status: 'VENCIDO', dueAt: '2026-11-30T15:00:00Z' } },
    { id: 'assignment-done', userId: 'user-1', status: 'ATENDIDO', attendedAt: '2026-12-01T10:00:00Z', deadline: { status: 'ATENDIDO', dueDate: '2026-12-03' } },
    { id: 'assignment-no-deadline', userId: 'user-1', status: 'ASIGNADO', deadline: { status: 'SIN_PLAZO_REGISTRADO' } },
  ] }
  const notifications = persistedDocumentNotifications([document], [dispatch, dispatch], 'user-1')
  assert.equal(notifications.filter(item => item.type === 'deadline-near').length, 1)
  assert.equal(notifications.filter(item => item.type === 'deadline-overdue').length, 1)
  assert.equal(notifications.filter(item => item.type === 'assignment-attended').length, 1)
  assert.equal(notifications.find(item => item.type === 'deadline-near').deadline.dueDate, '2026-12-02')
  assert.equal(notifications.some(item => item.type === 'deadline-near' && item.assignmentId === 'assignment-no-deadline'), false)
  const readState = notifications.map(item => ({ id: item.id, isRead: true }))
  assert.ok(persistedDocumentNotifications([document], [dispatch], 'user-1', readState).every(item => item.isRead))
})
