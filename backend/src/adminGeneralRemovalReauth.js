import { createHash, randomBytes } from 'node:crypto'

const authorizations = new Map()
const lifetimeMs = 2 * 60 * 1000
const maximumOutstandingAuthorizations = 100

function digest(value) {
  return createHash('sha256').update(value).digest('hex')
}

export function adminOfficeRemovalAssessmentFingerprint(assessment) {
  return digest(JSON.stringify({
    officeId: assessment?.office?.id || '',
    officeCode: assessment?.office?.code || '',
    officeName: assessment?.office?.name,
    group: assessment?.office?.group,
    active: assessment?.office?.active,
    directorId: assessment?.office?.directorId,
    blockers: (assessment?.blockers || []).map(item => typeof item === 'string' ? item : item?.code || '').sort(),
    checks: Object.entries(assessment?.checks || {}).map(([key, value]) => [key, value.status, value.count ?? null]).sort(),
  }))
}

export function issueAdminOfficeRemovalAuthorization(binding, { now = Date.now } = {}) {
  for (const [key, authorization] of authorizations) {
    if (authorization.expiresAt <= now()) authorizations.delete(key)
  }
  if (authorizations.size >= maximumOutstandingAuthorizations) {
    throw Object.assign(new Error('ADMIN_GENERAL_REAUTH_CAPACITY'), { code: 'ADMIN_GENERAL_REAUTH_CAPACITY', status: 503 })
  }
  const token = randomBytes(32).toString('base64url')
  authorizations.set(digest(token), { ...binding, expiresAt: now() + lifetimeMs })
  return { token, expiresInSeconds: lifetimeMs / 1000 }
}

export function consumeAdminOfficeRemovalAuthorization(token, binding, { now = Date.now } = {}) {
  if (typeof token !== 'string' || token.length < 32 || token.length > 128) return false
  const key = digest(token)
  const authorization = authorizations.get(key)
  authorizations.delete(key)
  if (!authorization || authorization.expiresAt <= now()) return false
  return ['sessionId', 'userId', 'officeId', 'officeCode', 'operationId', 'assessmentFingerprint']
    .every(field => authorization[field] === binding[field])
}

const attempts = new Map()
export function checkRemovalAttempt(userId, now = Date.now()) {
  const recent = (attempts.get(userId) || []).filter(time => now - time < 60_000)
  if (recent.length >= 5) return false
  attempts.set(userId, [...recent, now])
  return true
}

export function sameRemovalIdentity(session, identity) {
  return Boolean(session?.alfresco?.id && identity?.id === session.alfresco.id &&
    identity.enabled === true && identity.capabilities?.isAdmin === true)
}

export function validRemovalLogin(session, transaction, claims, now = Date.now()) {
  const timestamp = claims?.auth_time * 1000
  return session?.provider === 'keycloak-oidc' && session.id === transaction.sessionId &&
    session.user?.sub && claims?.sub === session.user.sub && Number.isFinite(timestamp) &&
    timestamp >= transaction.startedAt - 1000 && timestamp <= now + 1000 &&
    now - timestamp < lifetimeMs && now - transaction.startedAt < lifetimeMs
}
