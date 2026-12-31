import { formatOfficialDocumentName } from './officialNumberPreview.js'

const priorities = {
  normal: { label: 'Normal', className: 'normal' },
  alta: { label: 'Alta', className: 'high' },
  urgente: { label: 'Urgente', className: 'urgent' },
}

export function documentPriority(value) {
  const key = String(value || '').trim().toLocaleLowerCase('es')
  return Object.hasOwn(priorities, key) ? priorities[key] : { label: 'No registrada', className: 'unknown' }
}

export function documentStatusLabel(value) {
  return ({ POR_ATENDER: 'Por atender', ATENDIDO: 'Atendido', CERRADO: 'Cerrado' })[value] || value || 'No registrado'
}

export function officialDocumentTitle(document) {
  const verifiedName = document.documentIdentity?.emissionStatus === 'recorded' && formatOfficialDocumentName({
    documentType: document.documentType, number: document.originalConsecutive, cycle: document.documentYear, code: document.issuerCode,
  })
  return document.documentNumber || verifiedName || document.subject || document.attachmentName || 'Documento sin título'
}

export function documentRecipientLabel(document) {
  return document.recipientName || document.recipientUnit || document.recipientDependencyId?.toUpperCase() || 'No registrado'
}

export function ownSentDocuments(documents, userId) {
  return userId ? documents.filter((document) => document.senderUserId === userId) : []
}

// Enrich only nodes already returned by the authorized inbox query. Browser records
// neither grant access nor add documents to another user's inbox.
export function withKnownPriorities(documents) { return documents }

export function personalAttentionKey(userId, dependency) {
  return `uac.personal-attention.v1.${encodeURIComponent(userId)}.${encodeURIComponent(dependency)}`
}

export function loadPersonalAttention(storage, key) {
  const value = storage.getItem(key)
  if (value === null) return []
  const parsed = JSON.parse(value)
  if (!Array.isArray(parsed) || parsed.some((id) => typeof id !== 'string' || !id)) throw new Error('Selección personal no válida.')
  return [...new Set(parsed)]
}

export function personalAttentionDocuments(documents, selectedIds) {
  const selected = new Set(selectedIds)
  return documents.filter((document) => selected.has(document.id))
}
