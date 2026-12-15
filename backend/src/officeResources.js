import { readClassicInstitutionalGroup } from './dispatchDirectory.js'
import { validAcronym } from './officeScope.js'

const core = '/alfresco/api/-default-/public/alfresco/versions/1'
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
function check(condition, code = 'OFFICE_RESOURCE_INVALID') {
  if (!condition) throw Object.assign(new Error(code), { code, status: 409 })
}

export function distributionReader(settings, fetchImpl = globalThis.fetch) {
  const { username, password } = settings.distributionService || {}
  check(username && password, 'OFFICE_READER_REQUIRED')
  const authorization = 'Basic ' + Buffer.from(username + ':' + password).toString('base64')
  const memberships = new Map()
  const request = async path => {
    const response = await fetchImpl(settings.alfrescoTarget + path, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { Authorization: authorization, Accept: 'application/json' },
    })
    check(response.ok, 'OFFICE_READER_UNAVAILABLE')
    return response.json()
  }
  const get = path => request(core + path)
  get.members = group => {
    if (!memberships.has(group)) memberships.set(group, readClassicInstitutionalGroup(group, request))
    return memberships.get(group)
  }
  return get
}

export async function verifyOfficeDirector(settings, office, get) {
  const id = office.directorOficina
  check(id && office.grupoOficina === 'GROUP_GD_' + office.codigoOficina)
  const person = (await get('/people/' + encodeURIComponent(id))).entry
  check(person?.enabled === true && person.id === id && person.capabilities?.isAdmin === false &&
    ![settings.distributionService.username, settings.hierarchyService?.username, settings.responseTimes?.username,
      ...(settings.technicalUserIds || [])].includes(id), 'OFFICE_DIRECTOR_INVALID')
  const functions = settings.groupMappings.functions
  const groups = new Set([office.grupoOficina, ...Object.values(functions).flat(),
    ...Object.values(settings.officeGroupIds || {}), ...(get.registryGroups || [])])
  const roles = new Set()
  await Promise.all([...groups].map(async group => {
    if ((await get.members(group)).has(id)) roles.add(group)
  }))
  check(roles.size === 2 && roles.has(office.grupoOficina) &&
    [functions.direccion].flat().some(g => roles.has(g)), 'OFFICE_DIRECTOR_MEMBERSHIP_INVALID')
}

// Only the administrative writer can supply mutate. Reads resolve primary parents,
// never a similarly named secondary filing or a UUID supplied by the browser.
export async function resolveOfficeFolders(settings, office, get, mutate) {
  const root = settings.adminGeneral.documentRootId
  const code = office.codigoOficina
  check(uuid.test(root) && uuid.test(office.id) && validAcronym(code) && office.siglaOficina === code &&
    office.grupoOficina === 'GROUP_GD_' + code && !settings.legacyOfficeCodes?.includes(code))
  const marker = 'gdo:oficina/' + office.id
  const acl = [
    { authorityId: office.grupoOficina, name: 'Collaborator', accessStatus: 'ALLOWED' },
    { authorityId: settings.distributionService.username, name: 'Coordinator', accessStatus: 'ALLOWED' },
  ]
  const seen = new Set([root])
  async function folder(parentId, name, top = false) {
    const base = '/nodes/' + parentId
    const path = base + '?relativePath=' + encodeURIComponent(name) + '&include=properties,permissions,allowableOperations'
    let node
    try { node = (await get(path)).entry }
    catch (error) {
      if (!mutate || error.status !== 404) throw error
      const created = (await mutate(base + '/children', { method: 'POST', body: {
        name, nodeType: 'cm:folder', properties: { 'cm:description': marker },
      } })).entry
      node = (await get(path)).entry
      check(created?.id === node?.id)
    }
    check(uuid.test(node?.id) && !seen.has(node.id) && node.parentId === parentId && node.name === name &&
      node.nodeType === 'cm:folder' && node.isFolder === true && node.properties?.['cm:description'] === marker)
    seen.add(node.id)
    const local = node.permissions?.locallySet || []
    if (top && mutate && node.permissions?.isInheritanceEnabled === true && !local.length) {
      await mutate('/nodes/' + node.id, { method: 'PUT', body: { permissions: {
        isInheritanceEnabled: false, locallySet: acl,
      } } })
      const verified = (await get(path)).entry
      check(verified?.id === node.id && verified.parentId === parentId)
      node = verified
    }
    const grants = node.permissions?.locallySet || []
    check(node.permissions?.isInheritanceEnabled === !top && (top
      ? grants.length === acl.length && acl.every(rule => grants.some(g => Object.keys(rule).every(k => rule[k] === g[k])))
      : grants.length === 0), 'OFFICE_ACL_INVALID')
    check(['create', 'update', 'updatePermissions'].every(op => node.allowableOperations?.includes(op)), 'OFFICE_PERMISSION_REQUIRED')
    return node.id
  }
  const parent = await folder(root, code, true)
  const received = await folder(parent, 'Recibidos')
  const layout = { borradores: [parent, 'Borradores'], emitidos: [parent, 'Emitidos'],
    porAtender: [received, 'Por atender'], porConocimiento: [received, 'Por conocimiento'], cerrados: [parent, 'Cerrados'] }
  const folders = {}
  if (mutate) {
    for (const [key, args] of Object.entries(layout)) folders[key] = await folder(...args)
  } else {
    await Promise.all(Object.entries(layout).map(async ([key, args]) => { folders[key] = await folder(...args) }))
  }
  return folders
}

export async function readOfficeRegistry(settings, get) {
  const parent = settings.adminGeneral.officesContainerNodeId
  const service = (await get('/people/-me-')).entry
  check(service?.id === settings.distributionService.username && service.enabled === true &&
    service.capabilities?.isAdmin === false, 'OFFICE_READER_INVALID')
  check(uuid.test(parent))
  const container = (await get('/nodes/' + parent)).entry
  check(container?.id === parent && container.name === 'Oficinas_Institucionales' && container.nodeType === 'cm:folder')
  const byCode = new Map()
  const directors = new Set()
  for (let skip = 0; ; ) {
    const { list } = await get('/nodes/' + parent + '/children?include=properties&maxItems=100&skipCount=' + skip)
    check(Array.isArray(list?.entries) && list.pagination?.skipCount === skip && typeof list.pagination.hasMoreItems === 'boolean')
    for (const { entry } of list.entries) {
      check(entry?.id)
      if (entry.nodeType !== 'gdo:oficina') continue
      check(entry.parentId === parent)
      const office = { id: entry.id }
      for (const key of ['codigoOficina', 'siglaOficina', 'nombreOficina', 'descripcionOficina', 'directorOficina', 'grupoOficina', 'oficinaActiva']) {
        office[key] = entry.properties?.['gdo:' + key]
      }
      const code = office.codigoOficina
      check(typeof code === 'string' && !byCode.has(code.toUpperCase()) && typeof office.oficinaActiva === 'boolean')
      if (office.directorOficina) {
        check(!directors.has(office.directorOficina))
        directors.add(office.directorOficina)
      }
      byCode.set(code.toUpperCase(), office)
    }
    if (!list.pagination.hasMoreItems) return byCode
    check(list.entries.length && (skip += list.entries.length) <= 10000)
  }
}
