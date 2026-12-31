import { pilotLeaseIsHeld, validatePilotEnvironment } from './dispatchPilot.js'
import { resolveProposalFolder } from './proposalFolder.js'

export function canWriteResponseProposals(settings, session) {
  if (settings.documentWriteTrial || settings.dispatchPersistence !== 'alfresco' ||
      typeof settings.organizationalHierarchyProvider?.resolveReviewers !== 'function' || !pilotLeaseIsHeld(settings)) return false
  if (session && (session.authorizationStatus !== 'active' || !session.capabilities?.includes('documents:write') ||
      !resolveProposalFolder(settings, session.dependency))) return false
  try { validatePilotEnvironment(settings, 'proposal'); return true }
  catch { return false }
}
