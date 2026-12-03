import { pilotLeaseIsHeld, validatePilotEnvironment } from './dispatchPilot.js'

export function canWriteResponseProposals(settings, session) {
  if (settings.documentWriteTrial || settings.dispatchPersistence !== 'alfresco' ||
      typeof settings.organizationalHierarchyProvider?.resolveReviewers !== 'function' || !pilotLeaseIsHeld(settings)) return false
  if (session && (session.authorizationStatus !== 'active' || !session.capabilities?.includes('documents:write') ||
      !settings.proposalFolderNodeIds?.[session.dependency?.toUpperCase()])) return false
  try { validatePilotEnvironment(settings, 'proposal'); return true }
  catch { return false }
}
