import { decodeEmissionMetadata } from './officialEmissionContract.js'

const text = (value) => typeof value === 'string' ? value.trim() || null : null

export function documentIdentity(node, settings = {}) {
  const properties = node?.properties || {}
  const declaredDependency = text(properties['gd:dependenciaOrigen'])
  const codeDependency = /^(DTI|DSA)(?:-|$)/.exec(text(properties['gd:codigoDocumental']) || '')?.[1] || null
  const formalSender = text(properties['gd:remitente'])
  const createdByUserId = text(node?.createdByUser?.id) || text(node?.createdByUserId) || text(properties['cm:creator'])
  const createdByName = text(node?.createdByUser?.displayName) || createdByUserId
  const emittedFolderEvidence = Object.entries(settings.officeInboxNodeIds || {})
    .filter(([, folders]) => folders.emitidos && folders.emitidos === node?.parentId)
    .map(([dependency]) => dependency)
  let officialIssuer = null
  let emissionStatus = node?.properties ? 'not-recorded' : 'unavailable'
  if (Object.hasOwn(properties, 'gd:identidadEmision') || Object.hasOwn(properties, 'gd:cicloDocumental')) {
    emissionStatus = 'unverified'
  }
  try {
    const record = decodeEmissionMetadata(node)
    // A contradictory declared sender is not evidence of official authorship.
    const dependencyMatches = !declaredDependency || !codeDependency || declaredDependency.toUpperCase() === codeDependency
    if (dependencyMatches && (!formalSender || formalSender === record.actorId)) {
      officialIssuer = { userId: record.actorId, documentCode: record.documentCode }
      emissionStatus = 'recorded'
    }
  } catch {
    // Historical nodes may lack a complete official emission record.
  }
  return {
    originalDependency: declaredDependency || codeDependency,
    formalSender,
    source: declaredDependency ? 'gd:dependenciaOrigen' : codeDependency ? 'gd:codigoDocumental' : 'not-recorded',
    createdByUserId,
    createdByName,
    author: text(properties['cm:author']),
    officialIssuer,
    emissionStatus,
    emittedFolderEvidence,
  }
}
