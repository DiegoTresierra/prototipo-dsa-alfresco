import { stableJson, sha256 } from './emissionReconciliation.js'
import { buildGenericPdfForm } from './pdfCreation.js'
import { genericActorGet } from './genericCreation.js'
import fs from 'node:fs/promises'
import path from 'node:path'

const core = '/alfresco/api/-default-/public/alfresco/versions/1'
const fail = (message, status = 503) => { throw Object.assign(new Error(message), { status }) }
const enc = encodeURIComponent
const nodeId = /^[A-Za-z0-9-]{1,250}$/
const nameFor = (actor, key) => 'draft-' + sha256(stableJson([actor, key])) + '.pdf'
const draftName = /^draft-[0-9a-f]{64}\.pdf$/
const officialProperties = ['gd:numero', 'gd:codigoDocumental', 'gd:cicloDocumental', 'gd:identidadEmision']

export function officialDraftPolicy(settings, dependency) {
  const folderId = settings.officialEmission?.draftFolders?.[String(dependency).toUpperCase()]
  const directTypes = settings.officialEmission?.directTypes?.[String(dependency).toUpperCase()] || []
  const inboxOverlap = Object.entries(settings.officeInboxNodeIds || {}).some(([office, folders]) =>
    Object.entries(folders || {}).some(([name, id]) => id === folderId &&
      !(office.toUpperCase() === String(dependency).toUpperCase() && name === 'borradores')))
  if (typeof folderId !== 'string' || !nodeId.test(folderId) || !Array.isArray(directTypes) ||
      directTypes.some(type => typeof type !== 'string' || !type.trim()) ||
      inboxOverlap ||
      Object.values(settings.officialEmission.draftFolders).filter(id => id === folderId).length !== 1) {
    fail('OFFICIAL_DRAFT_FOLDER_NOT_CONFIGURED')
  }
  return { folderId, directTypes }
}

function requestFor(settings, session, fetchImpl) {
  return async (path, method = 'GET', body) => {
    let response
    try {
      response = await fetchImpl(settings.alfrescoTarget + core + path, {
        method, ...(body ? { body } : {}), redirect: 'error', signal: AbortSignal.timeout(20000),
        headers: { Authorization: session.authorization, Accept: 'application/json', ...(Buffer.isBuffer(body) ? { 'Content-Type': 'application/pdf' } : typeof body === 'string' ? { 'Content-Type': 'application/json' } : {}) },
      })
    } catch { fail('OFFICIAL_DRAFT_REPOSITORY_UNCERTAIN', 502) }
    if (!response.ok) fail('OFFICIAL_DRAFT_REPOSITORY_REJECTED', response.status)
    return response
  }
}

async function pages(read, folder) {
  const entries = []
  let total
  do {
    const { list } = await read('/nodes/' + enc(folder) + '/children?include=properties,association,allowableOperations&maxItems=100&skipCount=' + entries.length)
    const p = list?.pagination
    if (!Array.isArray(list?.entries) || list.entries.length > 100 || !Number.isSafeInteger(p?.totalItems) ||
        p.skipCount !== entries.length || p.count !== list.entries.length || total !== undefined && p.totalItems !== total ||
        p.hasMoreItems !== (p.totalItems > p.skipCount + p.count) || p.hasMoreItems && p.count === 0) fail('OFFICIAL_DRAFT_LIST_INVALID', 502)
    entries.push(...list.entries.map(item => item.entry))
    total = p.totalItems
    if (entries.length > 10000 || entries.length > total) fail('OFFICIAL_DRAFT_LIST_INVALID', 502)
  } while (entries.length < total)
  return entries
}

export async function readOfficialDraft(settings, session, id, policy, fetchImpl) {
  if (typeof id !== 'string' || !nodeId.test(id)) fail('OFFICIAL_DRAFT_INVALID_ID', 400)
  const send = requestFor(settings, session, fetchImpl)
  const { entry } = await (await send('/nodes/' + enc(id) + '?include=properties,permissions,allowableOperations,aspectNames')).json()
  const p = entry?.properties
  if (entry?.id !== id || entry.parentId !== policy.folderId || entry.createdByUser?.id !== session.alfresco?.id ||
      !draftName.test(entry.name || '') || entry.nodeType !== 'cm:content' || entry.isFile !== true || entry.content?.mimeType !== 'application/pdf' ||
      !entry.permissions || !entry.allowableOperations?.includes('update') || !entry.aspectNames?.includes('cm:versionable') ||
      !/^\d+\.\d+$/.test(p?.['cm:versionLabel'] || '') || p['cm:autoVersion'] !== true || p['cm:autoVersionOnUpdateProps'] !== false ||
      typeof p['cm:title'] !== 'string' || !p['cm:title'].trim() || p['cm:title'] !== p['cm:title'].trim() ||
      typeof p['cm:description'] !== 'string' || p['cm:description'] !== p['cm:description'].trim() ||
      typeof p['gd:tipoDocumental'] !== 'string' || p['gd:asignaciones'] !== undefined) fail('OFFICIAL_DRAFT_SCOPE_DENIED', 403)
  const readPdf = suffix => readDraftPdf(send, '/nodes/' + enc(id) + suffix)
  const bytes = await readPdf('/content')
  const versionId = p['cm:versionLabel'], contentSha256 = sha256(bytes)
  if (sha256(await readPdf('/versions/' + enc(versionId) + '/content')) !== contentSha256) fail('OFFICIAL_DRAFT_VERSION_INVALID', 409)
  const binding = { id, parentId: entry.parentId, versionId, contentSha256, permissionsHash: sha256(stableJson(entry.permissions)) }
  return { ...entry, versionId, contentSha256, bytes, binding,
    title: p['cm:title'], description: p['cm:description'], documentType: p['gd:tipoDocumental'] }
}

async function readDraftPdf(send, suffix) {
    const response = await send(suffix)
    const chunks = []
    let length = 0
    for await (const chunk of response.body) {
      length += chunk.length
      if (length > 20 * 1024 * 1024) fail('PDF_UPLOAD_REQUIRED', 413)
      chunks.push(Buffer.from(chunk))
    }
    const bytes = Buffer.concat(chunks)
    if (bytes.subarray(0, 5).toString() !== '%PDF-') fail('PDF_UPLOAD_REQUIRED', 422)
    return bytes
}

export async function verifyOfficialDraft(settings, session, draft, fetchImpl) {
  const current = await readOfficialDraft(settings, session, draft.id, officialDraftPolicy(settings, session.dependency), fetchImpl)
  if (stableJson(current.binding) !== stableJson(draft.binding) || current.title !== draft.title ||
      current.description !== draft.description || current.documentType !== draft.documentType) fail('OFFICIAL_DRAFT_POLICY_OR_VERSION_CHANGED', 409)
  return current
}

function officialDraftIntent(settings, id) {
  return path.join(settings.officialEmission.leasePath + '.pending-draft-versions', sha256(stableJson([settings.alfrescoTarget, id])))
}
async function storedIntent(settings, id) {
  try {
    const stored = JSON.parse(await fs.readFile(officialDraftIntent(settings, id), 'utf8'))
    if (!stored || typeof stored.marker !== 'string' || !stored.before) fail('OFFICIAL_DRAFT_VERSION_UNCERTAIN', 409)
    return stored
  }
  catch (error) { if (error.code === 'ENOENT') return null; fail('OFFICIAL_DRAFT_VERSION_UNCERTAIN', 409) }
}
export async function assertNoPendingDraftVersion(settings, id) {
  if (await storedIntent(settings, id)) fail('OFFICIAL_DRAFT_VERSION_UNCERTAIN', 409)
}

export async function fileOfficialDraft(request, authorization, folder, documentId) {
  const read = path => request(path, authorization)
  const present = async () => (await pages(read, folder)).some(entry => entry?.id === documentId &&
    entry.association?.assocType === 'cm:contains' && entry.association.isPrimary === false)
  if (await present()) return
  try {
    await request('/nodes/' + enc(folder) + '/secondary-children', authorization, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ childId: documentId, assocType: 'cm:contains' }),
    })
  } catch { /* a confirmed association settles a lost receipt */ }
  if (!await present()) fail('OFFICIAL_DRAFT_FILING_UNCERTAIN', 502)
}

export function createOfficialDrafts(settings, fetchImpl = (...args) => globalThis.fetch(...args), withDocument) {
  const draftForm = (bytes, contentType) => buildGenericPdfForm(bytes, contentType, {
    readClassification: async () => {
      const service = settings.distributionService
      if (!service?.username || !service?.password) fail('DISTRIBUTION_SERVICE_NOT_CONFIGURED', 503)
      const authorization = 'Basic ' + Buffer.from(service.username + ':' + service.password).toString('base64')
      const response = await fetchImpl(settings.alfrescoTarget + '/alfresco/api/-default-/private/alfresco/versions/1/cmm/gd_uac/aspects/clasificacion', {
        method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { Accept: 'application/json', Authorization: authorization },
      })
      if (!response.ok) fail('DOCUMENT_TYPE_CATALOG_UNAVAILABLE', 503)
      const properties = (await response.json()).entry?.properties?.filter(property => property.name === 'tipoDocumental')
      if (properties?.length !== 1) fail('DOCUMENT_TYPE_MODEL_REQUIRED', 503)
      return { properties: { 'gd:tipoDocumental': properties[0] } }
    },
  })
  return {
    async list(session) {
      const policy = officialDraftPolicy(settings, session.dependency)
      const send = requestFor(settings, session, fetchImpl)
      const read = async path => (await (await send(path)).json())
      const { entry: folder } = await read('/nodes/' + enc(policy.folderId) + '?include=allowableOperations')
      if (folder?.id !== policy.folderId || folder.isFolder !== true) fail('OFFICIAL_DRAFT_FOLDER_FORBIDDEN', 403)
      const entries = await pages(read, policy.folderId)
      const drafts = entries.filter(node => node?.parentId === policy.folderId && node.createdByUser?.id === session.alfresco?.id &&
        draftName.test(node.name || '') && node.isFile === true).map(node => ({
        id: node.id, title: node.properties?.['cm:title'], description: node.properties?.['cm:description'] || '', versionId: node.properties?.['cm:versionLabel'],
        documentType: node.properties?.['gd:tipoDocumental'],
        status: officialProperties.some(key => node.properties?.[key] != null) ? 'NUMBERED' : 'DRAFT',
        canEdit: node.allowableOperations?.includes('update') === true,
        canFormalize: node.allowableOperations?.includes('update') === true && policy.directTypes.includes(node.properties?.['gd:tipoDocumental']) &&
          typeof session.documentIssuerCode === 'string' && session.documentIssuerCode.length > 0,
      }))
      return { drafts, canCreate: folder.allowableOperations?.includes('create') === true }
    },
    async revise(session, { id, expectedVersion, requestKey, bytes, contentType }) {
      let metadata
      if (contentType?.toLowerCase().startsWith('multipart/form-data;')) {
        const form = await draftForm(bytes, contentType)
        metadata = { title: form.get('cm:title')?.trim(), description: form.get('cm:description')?.trim() || '',
          documentType: form.get('gd:tipoDocumental') }
        if (!metadata.title || !metadata.documentType) fail('OFFICIAL_DRAFT_INVALID_METADATA', 422)
        bytes = Buffer.from(await form.get('filedata').arrayBuffer())
      }
      if (!withDocument || typeof requestKey !== 'string' || !/^[A-Za-z0-9-]{1,200}$/.test(requestKey) ||
          typeof expectedVersion !== 'string' || !/^\d{1,12}\.\d{1,12}$/.test(expectedVersion) || !Buffer.isBuffer(bytes) ||
          bytes.length > 20 * 1024 * 1024 || bytes.subarray(0, 5).toString() !== '%PDF-') fail('OFFICIAL_DRAFT_INVALID_METADATA', 422)
      return withDocument(id, async () => {
        const file = officialDraftIntent(settings, id)
        const policy = officialDraftPolicy(settings, session.dependency)
        const send = requestFor(settings, session, fetchImpl)
        const marker = 'draft-version:' + sha256(stableJson([session.alfresco.id, id, expectedVersion, requestKey, sha256(bytes), ...(metadata ? [metadata] : [])]))
        const read = () => readOfficialDraft(settings, session, id, policy, fetchImpl)
        const current = await read()
        if (officialProperties.some(key => current.properties?.[key] != null)) fail('OFFICIAL_DRAFT_ALREADY_NUMBERED', 409)
        let journal = await storedIntent(settings, id)
        if (!journal && current.versionId === expectedVersion) {
          if (current.contentSha256 === sha256(bytes) && (!metadata || Object.entries(metadata).every(([key, value]) => current[key] === value))) fail('OFFICIAL_DRAFT_CONTENT_UNCHANGED', 422)
          journal = { marker, before: current.binding, titleHash: sha256(current.title), descriptionHash: sha256(current.description), type: current.documentType }
          try {
            await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
            await fs.writeFile(file, JSON.stringify(journal), { flag: 'wx', flush: true, mode: 0o600 })
          } catch { fail('OFFICIAL_DRAFT_VERSION_UNCERTAIN', 409) }
          try { await send('/nodes/' + enc(id) + '/content?majorVersion=false&versionComment=' + enc(marker), 'PUT', bytes) }
          catch { /* inspect only, never issue another version blindly */ }
        }
        if (journal && journal.marker !== marker) fail('OFFICIAL_DRAFT_VERSION_UNCERTAIN', 409)
        let after = await read()
        if (after.versionId === expectedVersion || after.contentSha256 !== sha256(bytes)) fail('OFFICIAL_DRAFT_VERSION_UNCERTAIN', 409)
        const { entry } = await (await send('/nodes/' + enc(id) + '/versions/' + enc(after.versionId))).json()
        if (entry?.id !== after.versionId || entry.versionComment !== marker && entry.description !== marker ||
            journal && (after.binding.permissionsHash !== journal.before.permissionsHash || after.parentId !== journal.before.parentId ||
            !(metadata && Object.entries(metadata).every(([key, value]) => after[key] === value) ||
              sha256(after.title) === journal.titleHash && sha256(after.description) === journal.descriptionHash && after.documentType === journal.type)) ||
            officialProperties.some(key => after.properties?.[key] != null)) fail('OFFICIAL_DRAFT_VERSION_UNCERTAIN', 409)
        if (metadata && !Object.entries(metadata).every(([key, value]) => after[key] === value)) {
          if (!journal || !after.allowableOperations.includes('update')) fail('OFFICIAL_DRAFT_VERSION_UNCERTAIN', 409)
          try {
            await send('/nodes/' + enc(id), 'PUT', JSON.stringify({ properties: {
              'cm:title': metadata.title, 'cm:description': metadata.description, 'gd:tipoDocumental': metadata.documentType,
            } }))
          } catch { /* Read back the same version before accepting any result. */ }
          const updated = await read()
          if (stableJson(updated.binding) !== stableJson(after.binding) ||
              !Object.entries(metadata).every(([key, value]) => updated[key] === value) ||
              officialProperties.some(key => updated.properties?.[key] != null)) fail('OFFICIAL_DRAFT_VERSION_UNCERTAIN', 409)
          after = updated
        }
        if (journal) {
          const previous = await readDraftPdf(send, '/nodes/' + enc(id) + '/versions/' + enc(expectedVersion) + '/content')
          if (sha256(previous) !== journal.before.contentSha256) fail('OFFICIAL_DRAFT_VERSION_UNCERTAIN', 409)
          try { await fs.unlink(file) } catch { fail('OFFICIAL_DRAFT_VERSION_UNCERTAIN', 409) }
        }
        return { id, title: after.title, description: after.description, documentType: after.documentType, versionId: after.versionId, status: 'DRAFT', canFormalize: policy.directTypes.includes(after.documentType) }
      })
    },
    async create(session, requestKey, bytes, contentType) {
      if (typeof requestKey !== 'string' || !/^[A-Za-z0-9-]{1,200}$/.test(requestKey)) fail('OFFICIAL_DRAFT_INVALID_KEY', 400)
      const policy = officialDraftPolicy(settings, session.dependency)
      const form = await draftForm(bytes, contentType)
      const title = form.get('cm:title')?.trim(), description = form.get('cm:description')?.trim() || ''
      if (!title || !form.get('gd:tipoDocumental')) fail('OFFICIAL_DRAFT_INVALID_METADATA', 422)
      const name = nameFor(session.alfresco.id, requestKey)
      const send = requestFor(settings, session, fetchImpl)
      const folder = (await (await send('/nodes/' + enc(policy.folderId) + '?include=allowableOperations')).json()).entry
      if (folder?.id !== policy.folderId || !folder.isFolder || !folder.allowableOperations?.includes('create')) fail('OFFICIAL_DRAFT_FOLDER_FORBIDDEN', 403)
      const locate = async () => {
        try { return (await (await send('/nodes/' + enc(policy.folderId) + '?relativePath=' + enc(name))).json()).entry }
        catch (error) { if (error.status === 404) return null; throw error }
      }
      let entry = await locate()
      if (!entry) {
        form.set('name', name)
        form.set('cm:title', title)
        form.set('cm:description', description)
        form.set('aspectnames', JSON.stringify(['cm:titled', 'cm:versionable', 'gd:clasificacion']))
        form.set('cm:autoVersion', 'true'); form.set('cm:initialVersion', 'true'); form.set('cm:autoVersionOnUpdateProps', 'false')
        try { await send('/nodes/' + enc(policy.folderId) + '/children?autoRename=false', 'POST', form) }
        catch { /* confirm only from repository lookup */ }
        entry = await locate()
      }
      if (!entry?.id) fail('OFFICIAL_DRAFT_CREATE_UNCERTAIN', 502)
      const result = await readOfficialDraft(settings, session, entry.id, policy, fetchImpl)
      if (result.name !== name || result.title !== title || result.description !== description ||
          result.documentType !== form.get('gd:tipoDocumental') ||
          result.contentSha256 !== sha256(Buffer.from(await form.get('filedata').arrayBuffer()))) fail('OFFICIAL_DRAFT_KEY_CONFLICT', 409)
      return { id: result.id, versionId: result.versionId, title, description, documentType: result.documentType, canFormalize: policy.directTypes.includes(result.documentType) }
    },
  }
}
