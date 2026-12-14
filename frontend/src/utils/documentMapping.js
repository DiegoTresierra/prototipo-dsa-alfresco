import { documentIdentity } from './documentIdentity.js'

export function nodeToDocument(node) {
  const properties = node.properties || {}
  const content = node.content || {}
  const rawNumber = properties['gd:numero']
  const validNumber = typeof rawNumber === 'string' && /^[1-9][0-9]*$/.test(rawNumber) && Number.isSafeInteger(Number(rawNumber))
  const identity = documentIdentity(node)
  let officialDeliveries = []
  const rawAssignments = properties['gd:asignaciones']
  if (typeof rawAssignments === 'string' && rawAssignments.length <= 256 * 1024) {
    try {
      const envelope = JSON.parse(rawAssignments)
      if (envelope?.schemaVersion === 1 && envelope.documentId === node.id && Array.isArray(envelope.officialEmissions)) {
        officialDeliveries = envelope.officialEmissions.filter((item) => item && item.state === 'EMITIDA' &&
          typeof item.requestKey === 'string' && item.recipient && typeof item.recipient.userId === 'string')
      }
    } catch { /* An invalid optional delivery envelope does not make document metadata trusted. */ }
  }
  let storedEmission
  try { storedEmission = validNumber && JSON.parse(properties['gd:identidadEmision']) }
  catch { /* Historical documents may predate the emission identity. */ }
  if ([1, 2].includes(storedEmission?.version) && storedEmission.delivery?.state === 'EMITIDA' &&
      storedEmission.delivery.requestKey === storedEmission.requestKey && storedEmission.delivery.sender?.userId === storedEmission.actorId &&
      storedEmission.delivery.recipient?.userId) {
    officialDeliveries = [...officialDeliveries.filter(entry => entry.requestKey !== storedEmission.requestKey), storedEmission.delivery]
  }
  const priority = [1, 2].includes(storedEmission?.version) && ['Normal', 'Alta', 'Urgente'].includes(storedEmission.priority)
    ? storedEmission.priority : ''
  const officialDelivery = officialDeliveries.at(-1) || null
  return {
    id: node.id,
    subject: properties['cm:title'] || node.name,
    description: properties['cm:description'] || '',
    sender: identity.createdByName || '',
    senderUserId: node.createdByUser?.id || '',
    createdByUserId: node.createdByUser?.id || '',
    createdByName: identity.createdByName || '',
    formalSender: properties['gd:remitente'] || '',
    originatingDependency: '',
    documentIdentity: identity,
    documentType: properties['gd:tipoDocumental'] || '',
    issuerCode: properties['gd:codigoDocumental'] || '',
    documentYear: properties['gd:cicloDocumental'] || '',
    originalConsecutive: validNumber ? rawNumber : '',
    numberingSource: validNumber ? 'alfresco-metadata' : 'unregistered',
    documentNumber: '',
    priority,
    prioritySource: priority ? 'alfresco' : 'not-recorded',
    emittedOrigin: node.emittedOrigin || null,
    closedInterventions: node.closedInterventions || [],
    contentWarning: node.contentWarning || null,
    recipientName: officialDelivery?.specificRecipient?.displayName || officialDelivery?.recipient?.displayName || properties['gd:destinatario'] || '',
    recipientDependencyId: properties['gd:dependenciaDestino'] || '',
    unitName: officialDelivery?.specificRecipient?.unitName || officialDelivery?.recipient?.unitName || '',
    specialistName: officialDelivery?.specificRecipient?.displayName || '',
    officialDeliveries,
    officialDelivery,
    emissionDate: properties['gd:fechaDocumento'] || '',
    attachmentName: node.name,
    createdAt: node.createdAt,
    status: properties['gd:estado'] || null,
    nodeType: node.nodeType,
    mimeType: content.mimeType || '',
    sizeInBytes: content.sizeInBytes || 0,
  }
}

export function restrictDocumentToInboxRecipient(document, userId) {
  const deliveries = document.officialDeliveries
  if (!Array.isArray(deliveries) || !deliveries.length) return document
  const addressed = deliveries.filter((delivery) =>
    delivery.recipient?.userId === userId || delivery.specificRecipient?.userId === userId)
  if (!addressed.length) return null
  return { ...document, officialDeliveries: undefined, officialDelivery: addressed.at(-1) }
}
