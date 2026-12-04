import fs from 'node:fs'
import path from 'node:path'
import { isBoundedWriteProfile } from './documentWriteAcceptance.js'

const fail = (code) => { throw Object.assign(new Error(code), { status: 503 }) }
const activeLeases = new Set()
export const pilotLeaseIsHeld = settings => activeLeases.has(settings.dispatchPilot?.leasePath)

export const pilotAcknowledgements = {
  dev: 'single-instance-exclusive-writer-dev-institutional-documents',
  preprod: 'single-instance-exclusive-writer-preprod-institutional-documents',
  institutional: 'exclusive-writer-institutional-documents',
}

export function validatePilotEnvironment(settings, operation = 'dispatch') {
  const pilot = settings.dispatchPilot || {}
  const [enabled, disabledCode] = {
    dispatch: [pilot.writesEnabled, 'DISPATCH_ALFRESCO_WRITES_DISABLED'],
    attend: [pilot.attentionWritesEnabled, 'ATTENTION_ALFRESCO_WRITES_DISABLED'],
    link: [pilot.responseLinkWritesEnabled, 'RESPONSE_LINK_WRITES_DISABLED'],
    proposal: [pilot.proposalWritesEnabled, 'PROPOSAL_WRITES_DISABLED'],
    deliveryRetry: [settings.directorDeliveryRetryWritesEnabled, 'DIRECTOR_DELIVERY_RETRY_WRITES_DISABLED'],
    emit: [settings.officialEmission?.writesEnabled, 'OFFICIAL_EMISSION_WRITES_DISABLED'],
    close: [settings.documentClosure?.writesEnabled, 'CLOSURE_WRITES_DISABLED'],
    draft: [settings.officialEmission?.draftWritesEnabled, 'OFFICIAL_DRAFT_WRITES_DISABLED'],
    formalize: [settings.officialEmission?.writesEnabled, 'OFFICIAL_EMISSION_WRITES_DISABLED'],
  }[operation] || []
  if (enabled !== true) fail(disabledCode || 'DOCUMENT_WRITE_OPERATION_UNKNOWN')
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
  const institutionalFolders = Object.fromEntries(['DTI', 'DSA'].map((dependency) => [dependency,
    Object.entries(settings.officeInboxNodeIds?.[dependency] || {}).filter(([key, id]) => key !== 'cerrados' && typeof id === 'string' && id.trim()).map(([, id]) => id),
  ]).filter(([, folders]) => folders.length))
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
    [settings.officialEmission?.writesEnabled && Object.values(settings.officialEmission?.draftFolders || {}).some(Boolean), 'formalize'],
    [settings.documentClosure?.writesEnabled, 'close'],
  ].find(([enabled]) => enabled)?.[1]
  if (!requested) return () => {}
  const scope = validatePilotEnvironment(settings, requested)
  if (settings.documentWriteTrial && (scope.environment !== 'dev' || pilot.trialExternalWritersPaused !== true ||
      !settings.officeInboxNodeIds?.DSA?.porAtender ||
      settings.documentWriteTrial.expiry <= Date.now())) fail('DOCUMENT_WRITE_TRIAL_PREFLIGHT_REQUIRED')
  if (Number(process.env.WEB_CONCURRENCY || 1) !== 1 || process.env.NODE_UNIQUE_ID || process.env.NODE_APP_INSTANCE && process.env.NODE_APP_INSTANCE !== '0') {
    fail('DISPATCH_PILOT_ENVIRONMENT_REQUIRED')
  }
  fs.mkdirSync(path.dirname(pilot.leasePath), { recursive: true })
  let descriptor
  try {
  descriptor = fs.openSync(pilot.leasePath, 'wx')
} catch (error) {
  console.error('[dispatch-pilot] lease acquisition failed', {
    code: error.code,
    syscall: error.syscall,
    path: pilot.leasePath,
  })

  fail('DISPATCH_PILOT_LEASE_UNAVAILABLE')
}
  if (!isBoundedWriteProfile(pilot.writeProfile)) {
    let pending = true
    try { pending = fs.readdirSync(pilot.leasePath + '.pending-documents').length > 0 }
    catch (error) { pending = error.code !== 'ENOENT' }
    if (pending) {
      fs.closeSync(descriptor)
      fs.unlinkSync(pilot.leasePath)
      fail('DOCUMENT_WRITE_RECONCILIATION_REQUIRED')
    }
  }
  fs.writeFileSync(descriptor, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(),
    ...scope }))
  console.info('[dispatch-pilot]', JSON.stringify({ ...scope,
    scope: scope.writerScope?.mode === 'folder-scoped-dev-acceptance' ? 'dev-acceptance-folders' : 'institutional-inboxes',
    concurrency: 'single-process-only' }))
  let released = false
  activeLeases.add(pilot.leasePath)
  return () => {
    if (released) return
    released = true
    activeLeases.delete(pilot.leasePath)
    fs.closeSync(descriptor)
    fs.unlinkSync(pilot.leasePath)
  }
}
