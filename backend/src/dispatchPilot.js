import { institutionalAcknowledgements, institutionalMode, institutionalTargetApproved } from './institutionalPolicy.js'
import fs from 'node:fs'
import path from 'node:path'
import { continuousEmissionProfile, isBoundedWriteProfile } from './documentWriteAcceptance.js'
import { acquireRecoverablePilotLease } from './recoverablePilotLease.js'

const fail = (code, causeCode) => { throw Object.assign(new Error(code), { code, causeCode, status: 503 }) }
const activeLeases = new Map()
export const pilotLeaseIsHeld = settings => Boolean(activeLeases.get(path.resolve(settings.dispatchPilot?.leasePath || ''))?.isHeld())
export const dispatchWritesAvailable = settings => settings.dispatchPilot?.writesEnabled === true && pilotLeaseIsHeld(settings)
export function closureSettingsForLease(settings, leaseHeld) {
  return leaseHeld ? settings : { ...settings, documentClosure: { ...settings.documentClosure, writesEnabled: false } }
}

export const pilotAcknowledgements = {
  dev: 'single-instance-exclusive-writer-dev-institutional-documents',
  preprod: 'single-instance-exclusive-writer-preprod-institutional-documents',
  institutional: institutionalAcknowledgements.documents,
}

export function validatePilotEnvironment(settings, operation = 'dispatch') {
  const pilot = settings.dispatchPilot || {}
  const [enabled, disabledCode] = {
    generic: [Object.values(settings.userInboxNodeIds || {}).some(id => settings.documentWriteAcceptance?.folderIds.has(id)), 'GENERIC_CREATION_DISABLED'],
    dispatch: [pilot.writesEnabled, 'DISPATCH_ALFRESCO_WRITES_DISABLED'],
    attend: [pilot.attentionWritesEnabled, 'ATTENTION_ALFRESCO_WRITES_DISABLED'],
    link: [pilot.responseLinkWritesEnabled, 'RESPONSE_LINK_WRITES_DISABLED'],
    responseLink: [isBoundedWriteProfile(pilot.writeProfile) ? pilot.responseLinkWritesEnabled : pilot.writesEnabled, 'RESPONSE_LINK_WRITES_DISABLED'],
    proposal: [pilot.proposalWritesEnabled, 'PROPOSAL_WRITES_DISABLED'],
    deliveryRetry: [settings.directorDeliveryRetryWritesEnabled, 'DIRECTOR_DELIVERY_RETRY_WRITES_DISABLED'],
    emit: [settings.officialEmission?.writesEnabled, 'OFFICIAL_EMISSION_WRITES_DISABLED'],
    close: [settings.documentClosure?.writesEnabled, 'CLOSURE_WRITES_DISABLED'],
    draft: [settings.officialEmission?.draftWritesEnabled, 'OFFICIAL_DRAFT_WRITES_DISABLED'],
    formalize: [settings.officialEmission?.writesEnabled, 'OFFICIAL_EMISSION_WRITES_DISABLED'],
  }[operation] || []
  if (enabled !== true) fail(disabledCode || 'DOCUMENT_WRITE_OPERATION_UNKNOWN')
  const institutionalFolders = Object.fromEntries(Object.keys(settings.officeInboxNodeIds || {}).map(dependency => [dependency,
    Object.entries(settings.officeInboxNodeIds?.[dependency] || {}).filter(([name, id]) => name !== 'cerrados' && typeof id === 'string' && id.trim()).map(([, id]) => id),
  ]).filter(([, folders]) => folders.length))
  if (pilot.writeProfile === continuousEmissionProfile) {
    if (institutionalMode(settings) && !institutionalTargetApproved(settings)) fail('DOCUMENT_INSTITUTIONAL_WRITER_NOT_READY')
    const emissionOperation = ['emit', 'formalize'].includes(operation)
    const emission = settings.officialEmission || {}
    if (institutionalMode(settings) && emissionOperation && emission.acknowledgement !== institutionalAcknowledgements.emission) {
      fail('OFFICIAL_ENVIRONMENT_CONFIRMATION_REQUIRED')
    }
    const expected = pilot.environments?.[pilot.environment]?.expectedTarget
    const scope = settings.documentWriteAcceptance
    if (!['dev', 'preprod', 'institutional'].includes(pilot.environment) ||
        settings.dispatchPersistence !== 'alfresco' || settings.documentWriteTrial || !scope?.folderIds?.size ||
        expected !== settings.alfrescoTarget || (emissionOperation && (!scope.allowedEmissionCodes.size || emission.expectedTarget !== expected))) {
      fail('OFFICIAL_CONTINUOUS_PREFLIGHT_REQUIRED')
    }
    if (!Object.keys(institutionalFolders).length ||
        Object.values(institutionalFolders).flat().some(id => !scope.folderIds.has(id))) fail('DISPATCH_INSTITUTIONAL_SCOPE_REQUIRED')
    if (!path.isAbsolute(pilot.leasePath || '')) fail('DOCUMENT_INSTITUTIONAL_WRITER_NOT_READY')
    let target
    try {
      target = new URL(expected)
      if (target.protocol !== 'https:' || target.origin !== expected ||
          (pilot.environment === 'preprod' && !pilot.environments.dev?.expectedTarget) ||
          Object.entries(pilot.environments).some(([name, profile]) => name !== pilot.environment &&
            profile.expectedTarget && new URL(profile.expectedTarget).origin === target.origin)) fail('OFFICIAL_CONTINUOUS_TARGET_INVALID')
    } catch { fail('OFFICIAL_CONTINUOUS_TARGET_INVALID') }
    return { environment: pilot.environment, alfrescoTarget: expected, institutionalFolders }
  }
  if (['link', 'proposal', 'draft', 'formalize', 'deliveryRetry'].includes(operation) && !isBoundedWriteProfile(pilot.writeProfile)) fail('DOCUMENT_INSTITUTIONAL_WRITER_NOT_READY')
  if ((isBoundedWriteProfile(pilot.writeProfile) && (settings.documentWriteTrial || !path.isAbsolute(pilot.leasePath || ''))) ||
      (pilot.writeProfile === 'institutional' && !pilot.externalWritersFenced)) {
    fail('DOCUMENT_INSTITUTIONAL_WRITER_NOT_READY')
  }
  const profile = pilot.environments?.[pilot.environment]
  if (!Object.hasOwn(pilotAcknowledgements, pilot.environment) || profile?.enabled !== true ||
      profile.acknowledgement !== pilotAcknowledgements[pilot.environment] || profile.expectedTarget !== settings.alfrescoTarget) {
    fail('DISPATCH_PILOT_ENVIRONMENT_REQUIRED')
  }
  let target
  try { target = new URL(settings.alfrescoTarget) } catch { fail('DISPATCH_PILOT_ENVIRONMENT_REQUIRED') }
  if (target.protocol !== 'https:' || target.username || target.password || target.search || target.hash || target.pathname !== '/') {
    fail('DISPATCH_PILOT_ENVIRONMENT_REQUIRED')
  }
  if (pilot.environment === 'institutional') {
    if (pilot.writeProfile !== 'institutional') fail('DOCUMENT_INSTITUTIONAL_WRITER_NOT_READY')
    for (const environment of ['dev', 'preprod']) {
      const configured = pilot.environments?.[environment]?.expectedTarget
      if (!configured) continue
      let other
      try { other = new URL(configured) } catch { fail('DISPATCH_PILOT_ENVIRONMENT_REQUIRED') }
      if (other.origin === target.origin) fail('DISPATCH_PILOT_ENVIRONMENT_REQUIRED')
    }
  }
  let acceptance
  if (pilot.writeProfile === 'dev-acceptance') {
    acceptance = settings.documentWriteAcceptance
    let expectedDevTarget
    try { expectedDevTarget = new URL(pilot.environments?.dev?.expectedTarget || '') } catch {
      fail('DOCUMENT_DEV_ACCEPTANCE_PREFLIGHT_REQUIRED')
    }
    const configuredFolders = [
      ...Object.values(settings.officeInboxNodeIds || {}).flatMap(folders => Object.values(folders || {})),
      ...Object.values(settings.officialEmission?.draftFolders || {}),
      ...Object.values(settings.proposalFolderNodeIds || {}),
      settings.documentClosure?.independentFolderId,
    ].filter(Boolean)
    if (pilot.environment !== 'dev' || !acceptance || acceptance.expiry <= Date.now() ||
        configuredFolders.some(id => !acceptance.folderIds.has(id)) ||
        target.origin !== expectedDevTarget.origin) {
      fail('DOCUMENT_DEV_ACCEPTANCE_PREFLIGHT_REQUIRED')
    }
  }
  if (pilot.writeProfile === 'institutional' && pilot.environment === 'dev') fail('DOCUMENT_DEV_ACCEPTANCE_PROFILE_REQUIRED')
  if (pilot.environment === 'preprod' && pilot.environments?.dev?.expectedTarget) {
    let devTarget
    try { devTarget = new URL(pilot.environments.dev.expectedTarget) } catch { fail('DISPATCH_PILOT_ENVIRONMENT_REQUIRED') }
    if (devTarget.origin === target.origin) fail('DISPATCH_PILOT_ENVIRONMENT_REQUIRED')
  }
  if (!Object.keys(institutionalFolders).length) fail('DISPATCH_INSTITUTIONAL_SCOPE_REQUIRED')
  const validatedScope = {
    environment: pilot.environment,
    alfrescoTarget: settings.alfrescoTarget,
    institutionalFolders,
  }
  if (pilot.writeProfile === 'dev-acceptance') {
    validatedScope.writerScope = {
      mode: 'folder-scoped-dev-acceptance',
      globallyFenced: false,
      folderCount: acceptance.folderIds.size,
      protectedDocumentCount: acceptance.readOnlyDocumentIds.size,
    }
  }
  return validatedScope
}

export function acquirePilotLease(settings, operation) {
  const pilot = settings.dispatchPilot || {}
  if (settings.dispatchPersistence !== 'alfresco') return () => {}
  const requested = operation || [
    [pilot.writesEnabled, 'dispatch'], [pilot.attentionWritesEnabled, 'attend'],
    [pilot.responseLinkWritesEnabled, 'link'], [pilot.proposalWritesEnabled, 'proposal'],
    [settings.directorDeliveryRetryWritesEnabled, 'deliveryRetry'],
    [settings.officialEmission?.draftWritesEnabled, 'draft'],
    [pilot.writeProfile !== continuousEmissionProfile && settings.officialEmission?.writesEnabled &&
      Object.values(settings.officialEmission?.draftFolders || {}).some(Boolean), 'formalize'],
    [settings.documentClosure?.writesEnabled, 'close'],
    [pilot.writeProfile === continuousEmissionProfile &&
      Object.values(settings.userInboxNodeIds || {}).some(id => settings.documentWriteAcceptance?.folderIds.has(id)), 'generic'],
    [pilot.writeProfile === continuousEmissionProfile && settings.officialEmission?.writesEnabled, 'emit'],
  ].find(([enabled]) => enabled)?.[1]
  if (!requested) return () => {}
  const scope = validatePilotEnvironment(settings, requested)
  if (settings.documentWriteTrial && (scope.environment !== 'dev' || pilot.trialExternalWritersPaused !== true ||
      !settings.officeInboxNodeIds?.DSA?.porAtender ||
      settings.documentWriteTrial.expiry <= Date.now())) fail('DOCUMENT_WRITE_TRIAL_PREFLIGHT_REQUIRED')
  if (Number(process.env.WEB_CONCURRENCY || 1) !== 1 || process.env.NODE_UNIQUE_ID || process.env.NODE_APP_INSTANCE && process.env.NODE_APP_INSTANCE !== '0') {
    fail('DISPATCH_PILOT_ENVIRONMENT_REQUIRED')
  }
  let lease
  try {
    lease = acquireRecoverablePilotLease({
      leasePath: pilot.leasePath,
      scope: `dispatch-${requested}`,
      metadata: scope,
      allowMissingHostname: true,
      canRecover: owner => {
        const uncertainStates = new Set(['UNKNOWN', 'PENDING', 'UNCERTAIN', 'PREPARED', 'IN_PROGRESS'])
        if (owner.pendingDocuments?.length || owner.pendingOperation || uncertainStates.has(String(owner.outcome || owner.state || '').toUpperCase())) return false
        try { return fs.readdirSync(pilot.leasePath + '.pending-documents').length === 0 }
        catch (error) { return error.code === 'ENOENT' }
      },
    })
  } catch (error) {
    console.error('[dispatch-pilot] lease acquisition unavailable', { code: error.code || 'LEASE_RECOVERY_FAILED' })
    fail('DISPATCH_PILOT_LEASE_UNAVAILABLE', error.code)
  }
  console.info('[dispatch-pilot]', JSON.stringify({ ...scope,
    scope: scope.writerScope?.mode === 'folder-scoped-dev-acceptance' ? 'dev-acceptance-folders' : 'institutional-inboxes',
    concurrency: 'single-process-only' }))
  activeLeases.set(path.resolve(pilot.leasePath), lease)
  return () => {
    activeLeases.delete(path.resolve(pilot.leasePath))
    lease.release()
  }
}
