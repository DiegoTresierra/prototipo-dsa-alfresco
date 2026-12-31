import { formatOfficialDocumentName } from './officialNumberPreview.js'

const pageSize = 12
const normalize = text => String(text || '').normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('es-PE')
export const labelFor = person => person.displayName || person.userId
const officialName = document => document.documentNumber || (document.documentIdentity?.emissionStatus === 'recorded'
  ? formatOfficialDocumentName({ documentType: document.documentType, number: document.originalConsecutive,
    cycle: document.documentYear, code: document.issuerCode }) : '')
export const documentName = document => officialName(document) || document.attachmentName || document.subject || document.id

export function sectionOf({ closure }) {
  if (closure.category === 'CERRADAS') return 'closed'
  return closure.work?.stage || (closure.category === 'APTAS' ? 'review' : 'waiting')
}

export function closurePage(documents, category, search, requestedPage) {
  const query = normalize(search).trim()
  const filtered = documents.filter(document => (document.closure.category === category || sectionOf(document) === category) &&
    [documentName(document), document.subject, document.attachmentName, document.id,
      ...document.closure.responsibleUserIds, ...(document.closure.assignments || []).map(labelFor)]
      .some(value => normalize(value).includes(query)))
    .sort((a, b) => String(b.closure.closedAt || b.createdAt || '').localeCompare(String(a.closure.closedAt || a.createdAt || '')))
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const page = Math.max(1, Math.min(requestedPage, pages))
  return { pages, page, total: filtered.length, rows: filtered.slice((page - 1) * pageSize, page * pageSize) }
}
