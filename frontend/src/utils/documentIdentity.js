import { documentIdentity as readIdentity } from '../../../backend/src/documentIdentity.js'

export function identityForDisplay(document, dispatch) {
  const documentIdentity = document?.documentIdentity
  const dispatchIdentity = dispatch?.documentIdentity
  // The node payload may carry evidence missing from an older dispatch projection.
  if (documentIdentity?.emissionStatus && documentIdentity.emissionStatus !== 'unavailable') {
    return { ...documentIdentity, emittedFolderEvidence: dispatchIdentity?.emittedFolderEvidence ?? documentIdentity.emittedFolderEvidence }
  }
  return dispatchIdentity ?? documentIdentity
}

export function documentIdentity(node) {
  const identity = readIdentity(node)
  const recorded = node.documentIdentity
  return {
    ...identity,
    originalDependency: identity.originalDependency ?? recorded?.originalDependency ?? null,
    formalSender: identity.formalSender ?? recorded?.formalSender ?? null,
    createdByUserId: identity.createdByUserId ?? recorded?.createdByUserId ?? null,
    createdByName: identity.createdByName ?? recorded?.createdByName ?? recorded?.createdByUserId ?? null,
    author: identity.author ?? recorded?.author ?? null,
    // A projection with absent properties can carry the server's validated result.
    officialIssuer: node.properties ? identity.officialIssuer : recorded?.officialIssuer ?? null,
    emissionStatus: node.properties ? identity.emissionStatus : recorded?.emissionStatus ?? identity.emissionStatus,
    source: identity.source === 'not-recorded' ? recorded?.source ?? identity.source : identity.source,
    emittedFolderEvidence: recorded?.emittedFolderEvidence ?? [],
  }
}
