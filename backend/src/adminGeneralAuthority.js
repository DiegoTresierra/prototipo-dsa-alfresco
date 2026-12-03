import { Buffer } from 'node:buffer'
import { readClassicInstitutionalGroup } from './dispatchDirectory.js'
import { resolveRole } from './roleResolver.js'

const CORE = '/alfresco/api/-default-/public/alfresco/versions/1'

function failure(code, status = 403) {
  return Object.assign(new Error(code), { code, status })
}

async function readJson(fetchImpl, target, path, authorization) {
  let response
  try {
    response = await fetchImpl(`${target}${path}`, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(12_000),
      headers: { Accept: 'application/json', Authorization: authorization },
    })
  } catch { throw failure('ADMIN_GENERAL_AUTHORITY_UNAVAILABLE', 503) }
  if (!response.ok) throw failure('ADMIN_GENERAL_AUTHORITY_UNAVAILABLE', response.status >= 500 ? 503 : 403)
  try { return await response.json() } catch { throw failure('ADMIN_GENERAL_AUTHORITY_INVALID_RESPONSE', 503) }
}

function basicAuthorization(username, password) {
  return `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`
}

/**
 * The Alfresco super-administrator group is not an application role. The pilot
 * grants the application role only to the explicitly approved account, after
 * verifying its active/admin identity and current membership in that group.
 */
export async function verifyAdminGeneralIdentity(settings, person, fetchImpl = globalThis.fetch) {
  const pilotUserId = settings?.adminGeneral?.pilotUserId
  const administratorsGroupId = settings?.adminGeneral?.administratorsGroupId
  if (!pilotUserId || !/^GROUP_[A-Za-z0-9_-]+$/.test(administratorsGroupId || '') ||
      person?.id !== pilotUserId || person.enabled !== true || person.capabilities?.isAdmin !== true) return false

  const { username, password } = settings?.distributionService || {}
  if (!username || !password) throw failure('ADMIN_GENERAL_AUTHORITY_UNAVAILABLE', 503)
  const serviceAuthorization = basicAuthorization(username, password)
  const serviceIdentity = (await readJson(fetchImpl, settings.alfrescoTarget, `${CORE}/people/-me-`, serviceAuthorization))?.entry
  if (serviceIdentity?.id !== username || serviceIdentity.enabled !== true || serviceIdentity.capabilities?.isAdmin !== false) {
    throw failure('ADMIN_GENERAL_VERIFIER_IDENTITY_INVALID', 503)
  }

  const members = await readClassicInstitutionalGroup(administratorsGroupId, path =>
    readJson(fetchImpl, settings.alfrescoTarget, path, serviceAuthorization))
  return members.has(pilotUserId)
}

export async function resolveAuthenticatedApplicationRole(settings, person, groups, fetchImpl = globalThis.fetch) {
  if (await verifyAdminGeneralIdentity(settings, person, fetchImpl)) {
    return { roleId: 'admin-general', dependency: null, functionalRole: 'administrador-general', authorizationStatus: 'active' }
  }
  return resolveRole(groups, settings.groupMappings, person?.id || null)
}

export async function revalidateAdminGeneralSession(settings, session, fetchImpl = globalThis.fetch) {
  const pilotUserId = settings?.adminGeneral?.pilotUserId
  if (!pilotUserId || session?.alfresco?.id !== pilotUserId || !session.authorization ||
      session.authorizationStatus !== 'active' || session.roleId !== 'admin-general') {
    throw failure('ADMIN_GENERAL_FORBIDDEN', 403)
  }
  const person = (await readJson(fetchImpl, settings.alfrescoTarget, `${CORE}/people/-me-`, session.authorization))?.entry
  if (person?.id !== pilotUserId || person.enabled !== true || person.capabilities?.isAdmin !== true ||
      !await verifyAdminGeneralIdentity(settings, person, fetchImpl)) {
    throw failure('ADMIN_GENERAL_FORBIDDEN', 403)
  }
  return person
}
