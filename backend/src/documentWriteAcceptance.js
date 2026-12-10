const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const fail = () => { throw Object.assign(new Error('DOCUMENT_DEV_ACCEPTANCE_SCOPE_INVALID'), { status: 503 }) }

export const devAcceptanceAcknowledgement = 'owner-authorized-dev-acceptance-test-scope'
export const continuousEmissionProfile = 'continuous-emission'
export const isBoundedWriteProfile = profile => ['institutional', 'dev-acceptance', continuousEmissionProfile].includes(profile)

export function parseDocumentWriteAcceptance(raw, {
  officeInboxNodeIds = {},
  draftFolders = {},
  proposalFolderNodeIds = {},
  additionalFolderIds = [],
  userInboxNodeIds = {},
  now = Date.now(),
  continuous = false,
} = {}) {
  if (raw === undefined || raw === '') return null
  let value
  try { value = JSON.parse(raw) } catch { fail() }
  const keys = Object.keys(value || {}).sort()
  const expectedKeys = continuous ? 'allowedEmissionCodes,folderIds,readOnlyDocumentIds,version'
    : 'allowedEmissionCodes,expiresAt,folderIds,readOnlyDocumentIds,version'
  if (keys.join(',') !== expectedKeys ||
      value.version !== 1 || !continuous && typeof value.expiresAt !== 'string' ||
      !Array.isArray(value.folderIds) || !Array.isArray(value.readOnlyDocumentIds) ||
      !Array.isArray(value.allowedEmissionCodes)) fail()
  const expiry = continuous ? Infinity : Date.parse(value.expiresAt)
  if (!continuous && (!Number.isFinite(expiry) || new Date(expiry).toISOString() !== value.expiresAt ||
      expiry <= now || expiry > now + 24 * 60 * 60 * 1000)) fail()

  const folderIds = new Set(value.folderIds)
  const mappedFolderIds = [
    ...Object.values(officeInboxNodeIds).flatMap(folders => Object.values(folders || {})),
    ...Object.values(draftFolders),
    ...Object.values(proposalFolderNodeIds),
    ...additionalFolderIds,
    ...(continuous ? Object.values(userInboxNodeIds).filter(id => folderIds.has(id)) : []),
  ]
  const expectedFolders = new Set(mappedFolderIds.filter(id => typeof id === 'string' && id))
  if (!expectedFolders.size || value.folderIds.some(id => typeof id !== 'string' || !uuid.test(id)) ||
      folderIds.size !== value.folderIds.length || folderIds.size !== expectedFolders.size ||
      [...expectedFolders].some(id => !folderIds.has(id))) fail()

  if (value.readOnlyDocumentIds.some(id => typeof id !== 'string' || !uuid.test(id)) ||
      new Set(value.readOnlyDocumentIds).size !== value.readOnlyDocumentIds.length ||
      value.readOnlyDocumentIds.some(id => folderIds.has(id))) fail()

  const dependencies = new Set(Object.keys(officeInboxNodeIds).map(key => key.toUpperCase()))
  if (value.allowedEmissionCodes.some(code => typeof code !== 'string' ||
        ![...dependencies].some(dependency => code === dependency || code === `${dependency}-*` ||
          code.startsWith(`${dependency}-`) && /^[A-Z][A-Z0-9_-]{0,19}$/.test(code))) ||
      new Set(value.allowedEmissionCodes).size !== value.allowedEmissionCodes.length) fail()

  return Object.freeze({
    version: 1,
    expiresAt: value.expiresAt,
    expiry,
    folderIds,
    readOnlyDocumentIds: new Set(value.readOnlyDocumentIds),
    allowedEmissionCodes: new Set(value.allowedEmissionCodes),
  })
}

export function isEmissionCodeAllowed(scope, dependency, code) {
  const dep = String(dependency || '').toUpperCase()
  return scope?.allowedEmissionCodes?.has(code) === true || scope?.allowedEmissionCodes?.has(`${dep}-*`) === true && code === dep ||
    scope?.allowedEmissionCodes?.has(`${dep}-*`) === true && typeof code === 'string' && code.startsWith(`${dep}-`)
}
