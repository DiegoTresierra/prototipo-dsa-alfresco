import { stableJson } from './emissionReconciliation.js'
import { parseAssignments, maxAssignmentBytes } from './alfrescoDispatchRepository.js'

const fail = (code, status = 400) => Object.assign(new Error(code), { status })
const text = value => typeof value === 'string' ? value.trim() : ''

export async function resolveOfficialEmissionRecipients({ input, session, settings, readDirectory }) {
  const dependency = text(input.recipientDependency).toUpperCase()
  const recipientUserId = text(input.recipientUserId)
  const recipientRole = text(input.recipientRole)
  const recipientUnitId = text(input.recipientUnitId)
  const specificRecipientUserId = text(input.specificRecipientUserId)
  const category = text(input.receiptCategory)
  const sourceDependency = text(session.dependency).toUpperCase()

  if (!dependency) {
    if (recipientUserId || recipientRole || recipientUnitId || specificRecipientUserId || category ||
        input.deliveryMode && input.deliveryMode !== 'NO_RECIPIENT') throw fail('OFFICIAL_RECIPIENT_SELECTION_INVALID')
    return { mode: 'NO_RECIPIENT', sourceDependency, recipientDependency: '', recipient: null, specificRecipient: null }
  }
  if (!['por-atender'].includes(category) || !recipientUserId || !['direccion', 'jefe-unidad'].includes(recipientRole)) {
    throw fail('OFFICIAL_RECIPIENT_SELECTION_REQUIRED')
  }
  if (!settings.officeInboxNodeIds?.[dependency]?.porAtender || !settings.officeGroupIds?.[dependency]) {
    throw fail('OFFICIAL_RECIPIENT_NOT_ALLOWED', 403)
  }
  if (typeof readDirectory !== 'function') throw fail('OFFICIAL_RECIPIENT_DIRECTORY_UNAVAILABLE', 503)
  let directory
  try { directory = await readDirectory(session, dependency) } catch (error) {
    throw Object.assign(fail(error?.code || 'OFFICIAL_RECIPIENT_DIRECTORY_UNAVAILABLE', error?.status || 503), { cause: error })
  }
  const recipient = directory.principals.find(person => person.id === recipientUserId && person.role === recipientRole)
  if (!recipient || recipient.deliveryAvailable !== true || text(recipient.dependency).toUpperCase() && text(recipient.dependency).toUpperCase() !== dependency) {
    throw fail('OFFICIAL_RECIPIENT_NOT_ALLOWED', 403)
  }
  const expectedUnitId = recipient.unit?.id || ''
  if (recipientUnitId !== expectedUnitId || recipientRole === 'direccion' && recipientUnitId) throw fail('OFFICIAL_RECIPIENT_HIERARCHY_MISMATCH', 403)

  let specificRecipient = null
  if (specificRecipientUserId) {
    specificRecipient = directory.specialists.find(person => person.id === specificRecipientUserId && person.role === 'especialista' &&
      person.dependency?.toUpperCase() === dependency && person.deliveryAvailable === true)
    const inScope = specificRecipient && (recipientRole === 'direccion' ||
      recipientRole === 'jefe-unidad' && specificRecipient.unit?.id === recipient.unit?.id && specificRecipient.supervisor?.id === recipient.id)
    if (!inScope) throw fail('OFFICIAL_SPECIFIC_RECIPIENT_NOT_ALLOWED', 403)
  }
  const mode = dependency === sourceDependency ? 'INTERNAL' : 'INTER_OFFICE'
  if (input.deliveryMode && input.deliveryMode !== mode) throw fail('OFFICIAL_DELIVERY_MODE_MISMATCH', 400)
  const principalInbox = recipient.role === 'direccion' ? '' : settings.userInboxNodeIds?.[recipient.id] || ''
  const specialistInbox = specificRecipient ? settings.userInboxNodeIds?.[specificRecipient.id] || '' : ''
  if (recipient.role !== 'direccion' && !principalInbox || specificRecipient && !specialistInbox) throw fail('OFFICIAL_RECIPIENT_INBOX_NOT_CONFIGURED', 503)
  return {
    mode, sourceDependency, recipientDependency: dependency,
    recipient: { userId: recipient.id, displayName: recipient.displayName, role: recipient.role, unitId: expectedUnitId, unitName: recipient.unit?.name || '' },
    specificRecipient: specificRecipient ? { userId: specificRecipient.id, displayName: specificRecipient.displayName,
      role: 'especialista', unitId: specificRecipient.unit.id, unitName: specificRecipient.unit.name } : null,
    officeFolderId: settings.officeInboxNodeIds[dependency].porAtender,
    userFolderTargets: [...new Map([
      principalInbox ? [recipient.id, { id: principalInbox, userId: recipient.id }] : null,
      specialistInbox ? [specificRecipient.id, { id: specialistInbox, userId: specificRecipient.id }] : null,
    ].filter(Boolean)).values()],
    officeGroupId: settings.officeGroupIds[dependency],
  }
}

export function assertOfficialEmissionDeliveryModel(definition) {
  const property = Array.isArray(definition?.properties)
    ? definition.properties.find(item => item.name === 'gd:asignaciones')
    : definition?.properties?.['gd:asignaciones']
  if (!property || property.dataType !== 'd:text' || property.multiValued !== false || property.protected === true || property.mandatory === true) {
    throw fail('OFFICIAL_RECIPIENT_MODEL_REQUIRED', 503)
  }
}

export function officialDeliveryEnvelope(nodeId, previousRaw, delivery) {
  const current = parseAssignments(previousRaw, nodeId)
  const saved = current.officialEmissions || []
  if (!Array.isArray(saved)) throw fail('OFFICIAL_RECIPIENT_METADATA_CONFLICT', 409)
  const sameRequest = saved.find(record => record.requestKey === delivery.requestKey)
  if (sameRequest) {
    if (stableJson(sameRequest) !== stableJson(delivery)) throw fail('OFFICIAL_RECIPIENT_METADATA_CONFLICT', 409)
    return { value: current, serialized: previousRaw }
  }
  const value = { ...current, officialEmissions: [...saved, delivery] }
  const serialized = JSON.stringify(value)
  if (Buffer.byteLength(serialized) > maxAssignmentBytes) throw fail('OFFICIAL_RECIPIENT_METADATA_SIZE_LIMIT', 413)
  parseAssignments(serialized, nodeId)
  return { value, serialized }
}

export function officialEmissionDeliveryRecord({ requestKey, actorId, selection, createdAt }) {
  return {
    version: 1,
    requestKey,
    mode: selection.mode,
    state: 'EMITIDA',
    createdAt,
    sender: { userId: actorId, dependency: selection.sourceDependency },
    recipient: selection.recipient ? {
      dependency: selection.recipientDependency,
      userId: selection.recipient.userId,
      displayName: selection.recipient.displayName,
      role: selection.recipient.role,
      unitId: selection.recipient.unitId,
      unitName: selection.recipient.unitName,
    } : null,
    specificRecipient: selection.specificRecipient ? {
      userId: selection.specificRecipient.userId,
      displayName: selection.specificRecipient.displayName,
      role: 'especialista',
      unitId: selection.specificRecipient.unitId,
      unitName: selection.specificRecipient.unitName,
    } : null,
  }
}
