import path from 'node:path'
import { responseTimesAlfrescoConfigurationReady } from './responseTimesAlfrescoRepository.js'
import { acquireRecoverablePilotLease } from './recoverablePilotLease.js'

export const RESPONSE_TIMES_PILOT_ACKNOWLEDGEMENT = 'single-instance-exclusive-writer-response-times-dsa'
const activeLeases = new Map()

function fail(code, status = 503, causeCode) {
  throw Object.assign(new Error(code), { code, causeCode, status })
}

export function responseTimesPilotLeaseIsHeld(settings) {
  const lease = activeLeases.get(path.resolve(settings.responseTimes.pilotLeasePath))
  return Boolean(lease?.isHeld())
}

export function setResponseTimesPilotPendingOperation(settings, operation) {
  const lease = activeLeases.get(path.resolve(settings.responseTimes.pilotLeasePath))
  if (!lease?.isHeld()) fail('RESPONSE_TIMES_PILOT_LEASE_UNAVAILABLE')
  try {
    lease.update({ pendingOperation: operation ? {
      dependency: operation.dependency,
      operationId: operation.operationId,
      startedAt: lease.owner.pendingOperation?.startedAt || new Date().toISOString(),
    } : null })
  } catch { fail('RESPONSE_TIMES_PILOT_LEASE_UNAVAILABLE') }
}

export function acquireResponseTimesPilotLease(settings) {
  const pilot = settings.responseTimes
  if (!pilot.singleInstancePilotEnabled || !pilot.writesEnabled) return () => {}
  if (!responseTimesAlfrescoConfigurationReady(settings) || !pilot.username ||
      pilot.pilotExpectedTarget !== settings.alfrescoTarget ||
      pilot.pilotAcknowledgement !== RESPONSE_TIMES_PILOT_ACKNOWLEDGEMENT || pilot.externalWritersDisabled !== true) {
    fail('RESPONSE_TIMES_PILOT_CONFIGURATION_REQUIRED')
  }
  let target
  try { target = new URL(settings.alfrescoTarget) } catch { fail('RESPONSE_TIMES_PILOT_TARGET_INVALID') }
  if (target.protocol !== 'https:' || target.username || target.password || target.search || target.hash) {
    fail('RESPONSE_TIMES_PILOT_TARGET_INVALID')
  }
  if (Number(process.env.WEB_CONCURRENCY || 1) !== 1 || process.env.NODE_UNIQUE_ID ||
      (process.env.NODE_APP_INSTANCE && process.env.NODE_APP_INSTANCE !== '0')) {
    fail('RESPONSE_TIMES_PILOT_SINGLE_PROCESS_REQUIRED')
  }
  const leasePath = pilot.pilotLeasePath
  const otherLeasePaths = [settings.dispatchPilot?.leasePath, settings.officialEmission?.leasePath].filter(Boolean)
  if (typeof leasePath !== 'string' || !path.isAbsolute(leasePath) || leasePath.startsWith('\\\\') ||
      otherLeasePaths.some((otherPath) => path.resolve(otherPath) === path.resolve(leasePath))) {
    fail('RESPONSE_TIMES_PILOT_LEASE_PATH_INVALID')
  }

  let lease
  try { lease = acquireRecoverablePilotLease({ leasePath, scope: 'response-times-dsa' }) }
  catch (error) { fail('RESPONSE_TIMES_PILOT_LEASE_UNAVAILABLE', 503, error.code) }
  activeLeases.set(path.resolve(leasePath), lease)
  console.info('[response-times-pilot]', JSON.stringify({ enabled: true, dependency: 'DSA', concurrency: 'single-process-single-host', target: target.origin }))
  return () => {
    activeLeases.delete(path.resolve(leasePath))
    lease.release()
  }
}
