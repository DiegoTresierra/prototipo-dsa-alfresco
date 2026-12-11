import { buildAlfrescoUrl } from './alfrescoClient.js'
import { continuousEmissionProfile } from './documentWriteAcceptance.js'
import { revalidateInstitutionalIdentity } from './institutionalIdentity.js'

const core = '/api/-default-/public/alfresco/versions/1'
const nodeIdPattern = /^[A-Za-z0-9-]{1,250}$/

// An institutional filing can be visible even when the original has a different ACL.
// Only a PDF observed in the actor's own, unambiguous reception folder qualifies.
export async function findInstitutionalReceipt(settings, session, id, fetchImpl = globalThis.fetch, { includeClosed = false, requiredFolder } = {}) {
  if (settings.dispatchPilot?.writeProfile !== continuousEmissionProfile || settings.dispatchPersistence !== 'alfresco' || settings.documentWriteTrial ||
      !session.capabilities?.includes('documents:read') || !['direccion', 'jefe-unidad', 'especialista'].includes(session.functionalRole) ||
      !nodeIdPattern.test(id)) return null
  const dependency = String(session.dependency).toUpperCase()
  if (!['DTI', 'DSA'].includes(dependency)) return null
  const offices = settings.officeInboxNodeIds || {}
  const office = offices[dependency] || {}
  const counts = Object.values(offices).flatMap(folders => Object.values(folders))
  const inScope = settings.documentWriteAcceptance?.folderIds?.has(office.porAtender)
  const folders = (inScope ? [office.porAtender, ...(includeClosed ? [office.cerrados] : [])] : [])
    .filter(folder => folder && (!requiredFolder || folder === requiredFolder) && counts.filter(id => id === folder).length === 1)
  const service = settings.distributionService
  if (!folders.length || !service?.username || !service.password) return null
  const authorization = 'Basic ' + Buffer.from(service.username + ':' + service.password).toString('base64')
  const get = async (path, query = '') => {
    const response = await fetchImpl(buildAlfrescoUrl(settings.alfrescoTarget, core + path, query), {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { Authorization: authorization, Accept: 'application/json' },
    })
    if (!response.ok) return null
    return response.json()
  }
  try {
    await revalidateInstitutionalIdentity(settings, session, fetchImpl)
    const person = (await get('/people/-me-'))?.entry
    if (person?.id !== service.username || person.enabled !== true || person.capabilities?.isAdmin !== false) return null
    for (const folderId of folders) {
      for (let skip = 0; skip < 10000;) {
        const query = '?include=association,content&maxItems=100&skipCount=' + skip
        const list = (await get('/nodes/' + encodeURIComponent(folderId) + '/children', query))?.list
        if (!Array.isArray(list?.entries) || list.entries.length > 100 || typeof list.pagination?.hasMoreItems !== 'boolean') break
        if (list.entries.some(({ entry }) => entry?.id === id && entry.isFile === true &&
            entry.content?.mimeType === 'application/pdf' && entry.association?.assocType === 'cm:contains')) {
          return { folderId, authorization }
        }
        if (!list.pagination.hasMoreItems || !list.entries.length) break
        skip += list.entries.length
      }
    }
  } catch { /* Unverified reception must not grant access. */ }
  return null
}
