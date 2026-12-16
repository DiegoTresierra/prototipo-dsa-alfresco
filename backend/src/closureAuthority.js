import { officeKey } from './officeScope.js'
import { revalidateInstitutionalIdentity } from './institutionalIdentity.js'
import { belongsToFolder } from './dispatchPilotScope.js'
import { parseAssignments } from './alfrescoDispatchRepository.js'
import { findInstitutionalReceipt } from './institutionalReceipt.js'
const fail = (code, status = 403) => { throw Object.assign(new Error(code), { status }) }

// Verify Direction and the exact dependency with the actor's credentials.
export function createClosureAuthority(settings, fetchImpl = (...args) => globalThis.fetch(...args)) {
  return { async authorizeOrdinaryClosure(input) {
    const { documentId, dependency, actorUserId, authorization, envelopeRevision, action } = input
    if (action !== 'CLOSE_INTERVENTION' || !officeKey(dependency) || !authorization) fail('CLOSURE_AUTHORITY_NOT_VERIFIED')
    const session = { authorization, authorizationStatus: 'active', capabilities: ['documents:read'],
      alfresco: { id: actorUserId }, functionalRole: 'direccion', dependency }
    const identity = await revalidateInstitutionalIdentity(settings, session, fetchImpl)
    async function get(path, { query = '', authorization: credentials = authorization } = {}) {
      let r
      try { r = await fetchImpl(settings.alfrescoTarget + '/alfresco' + path + query, { method: 'GET', redirect: 'error',
        signal: AbortSignal.timeout(15000), headers: { Authorization: credentials, Accept: 'application/json' } }) }
      catch { fail('CLOSURE_AUTHORITY_UNAVAILABLE', 503) }
      if (!r.ok) fail('CLOSURE_DOCUMENT_ACCESS_NOT_CONFIRMED', [401, 403, 404].includes(r.status) ? 403 : 503)
      try { return await r.json() } catch { fail('CLOSURE_AUTHORITY_UNAVAILABLE', 503) }
    }
    const path = `/api/-default-/public/alfresco/versions/1/nodes/${encodeURIComponent(documentId)}`
    const query = '?include=properties'
    const folders = Object.values(settings.officeInboxNodeIds?.[identity.dependency] || {}).filter(v => typeof v === 'string' && v)
    const verifyReceipt = () => findInstitutionalReceipt(settings, session, documentId, fetchImpl, { includeClosed: true })
    let receipt
    let node
    try { node = (await get(path, { query })).entry } catch (error) {
      if (error.status !== 403) throw error
      receipt = await verifyReceipt()
      if (!receipt) throw error
      node = (await get(path, { query, authorization: receipt.authorization })).entry
    }
    if (node?.id !== documentId || node.nodeType !== 'cm:content' || !node.isFile || node.content?.mimeType !== 'application/pdf') fail('CLOSURE_DOCUMENT_ACCESS_NOT_CONFIRMED')
    const envelope = parseAssignments(node.properties?.['gd:asignaciones'], documentId)
    if (envelope.revision !== envelopeRevision) fail('CLOSURE_STALE_REVISION', 409)
    if (!receipt) {
      const belongs = await belongsToFolder(documentId, folders, authorization, get).catch(error => {
        if (error.status !== 403) throw error
        return false
      })
      if (!belongs && !await verifyReceipt()) fail('CLOSURE_SCOPE_NOT_ALLOWED')
    }
    const required = [settings.groupMappings.functions.direccion, settings.groupMappings.dependencies[identity.dependency]].flat()
    const groupIds = required.filter(g => identity.groups.includes(g))
    return { verified: true, source: 'alfresco', reference: `institutional-direction:${identity.dependency}`,
      action, documentId, dependency, actorUserId: identity.person.id, envelopeRevision, groupIds }
  } }
}
