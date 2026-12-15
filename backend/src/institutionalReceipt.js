import { officeCode } from './officeScope.js'
import { buildAlfrescoUrl } from './alfrescoClient.js'
import { continuousEmissionProfile } from './documentWriteAcceptance.js'
import { revalidateInstitutionalIdentity } from './institutionalIdentity.js'

const core = '/api/-default-/public/alfresco/versions/1'
const nodeIdPattern = /^[A-Za-z0-9-]{1,250}$/

// An institutional filing can be visible even when the original has a different ACL.
// Only a PDF observed in the actor's own, unambiguous reception folder qualifies.
async function* institutionalReceipts(settings, session, fetchImpl, { includeClosed = false, requiredFolder, requireComplete = false } = {}) {
  if (settings.dispatchPilot?.writeProfile !== continuousEmissionProfile || settings.dispatchPersistence !== 'alfresco' || settings.documentWriteTrial ||
      !session.capabilities?.includes('documents:read') || !['direccion', 'jefe-unidad', 'especialista'].includes(session.functionalRole)) return
  const dependency = String(session.dependency).toUpperCase()
  if (!officeCode(dependency)) return
  const offices = settings.officeInboxNodeIds || {}
  const office = offices[dependency] || {}
  const counts = Object.values(offices).flatMap(folders => Object.values(folders))
  const inScope = settings.documentWriteAcceptance?.folderIds?.has(office.porAtender)
  const folders = (inScope ? [office.porAtender, ...(includeClosed ? [office.cerrados] : [])] : [])
    .filter(folder => folder && (!requiredFolder || folder === requiredFolder) && counts.filter(id => id === folder).length === 1)
  const service = settings.distributionService
  if (!folders.length || !service?.username || !service.password) return
  const authorization = 'Basic ' + Buffer.from(service.username + ':' + service.password).toString('base64')
  const get = async (path, query = '') => {
    const response = await fetchImpl(buildAlfrescoUrl(settings.alfrescoTarget, core + path, query), {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { Authorization: authorization, Accept: 'application/json' },
    })
    if (!response.ok) return null
    return response.json()
  }
  await revalidateInstitutionalIdentity(settings, session, fetchImpl)
  const person = (await get('/people/-me-'))?.entry
  if (person?.id !== service.username || person.enabled !== true || person.capabilities?.isAdmin !== false) return
  for (const folderId of folders) {
    for (let skip = 0;;) {
      const query = '?include=association,content&maxItems=100&skipCount=' + skip
      const list = (await get('/nodes/' + encodeURIComponent(folderId) + '/children', query))?.list
      if (!Array.isArray(list?.entries) || list.entries.length > 100 || typeof list.pagination?.hasMoreItems !== 'boolean') {
        if (requireComplete) throw new Error('INSTITUTIONAL_RECEIPT_INVALID_RESPONSE')
        break
      }
      for (const { entry } of list.entries) {
        if (typeof entry?.id === 'string' && nodeIdPattern.test(entry.id) && entry.isFile === true &&
            entry.content?.mimeType === 'application/pdf' && entry.association?.assocType === 'cm:contains') {
          yield { id: entry.id, folderId, authorization }
        }
      }
      if (!list.pagination.hasMoreItems) break
      skip += list.entries.length
      if (!list.entries.length || skip >= 10000) {
        if (requireComplete) throw new Error('INSTITUTIONAL_RECEIPT_DISCOVERY_LIMIT')
        break
      }
    }
  }
}

export async function findInstitutionalReceipt(settings, session, id, fetchImpl = globalThis.fetch, options) {
  if (!nodeIdPattern.test(id)) return null
  try {
    for await (const receipt of institutionalReceipts(settings, session, fetchImpl, options)) {
      if (receipt.id === id) return { folderId: receipt.folderId, authorization: receipt.authorization }
    }
  } catch { /* Unverified reception must not grant access. */ }
  return null
}

export async function listInstitutionalReceipts(settings, session, fetchImpl) {
  const receipts = []
  for await (const receipt of institutionalReceipts(settings, session, fetchImpl, { includeClosed: true, requireComplete: true })) {
    receipts.push(receipt)
  }
  return receipts
}
