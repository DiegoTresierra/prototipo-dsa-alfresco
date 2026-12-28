import { officeContext, validAcronym, withOfficeScope } from './officeScope.js'
import { distributionReader, readOfficeRegistry, resolveOfficeFolders, verifyOfficeDirector } from './officeResources.js'

export function installOfficeCatalog(settings, fetchImpl = globalThis.fetch) {
  const { groupMappings, officialEmission, adminGeneral } = settings
  const baseline = {}
  // Preserve references held by existing repositories while isolating concurrent requests.
  function bind(owner, property) {
    baseline[property] = owner[property]
    Object.defineProperty(owner, property, { enumerable: true, get: () => officeContext()?.[property] ?? baseline[property] })
  }
  bind(settings, 'officeInboxNodeIds')
  bind(settings, 'officeGroupIds')
  bind(settings, 'proposalFolderNodeIds')
  bind(settings, 'documentWriteAcceptance')
  bind(groupMappings, 'dependencies')
  bind(groupMappings, 'dynamicGroups')
  bind(officialEmission, 'draftFolders')
  bind(officialEmission, 'directTypes')
  settings.legacyOfficeCodes = Object.keys(baseline.officeInboxNodeIds)
  return async function snapshot() {
    const catalog = { dynamicGroups: [], registry: new Map() }
    for (const key of ['officeInboxNodeIds', 'officeGroupIds', 'dependencies', 'draftFolders', 'proposalFolderNodeIds', 'directTypes']) {
      catalog[key] = { ...baseline[key] }
    }
    if (!adminGeneral.documentRootId) return catalog
    const get = distributionReader(settings, fetchImpl)
    catalog.registry = await readOfficeRegistry(settings, get)
    get.registryGroups = [...catalog.registry.values()].map(o => o.grupoOficina)
    const scope = baseline.documentWriteAcceptance
    const continuous = settings.dispatchPilot.writeProfile === 'continuous-emission' && scope && !settings.documentWriteTrial
    if (continuous) catalog.documentWriteAcceptance = { ...scope,
      folderIds: new Set(scope.folderIds), allowedEmissionCodes: new Set(scope.allowedEmissionCodes) }
    const occupiedFolders = new Set([
      ...(scope?.folderIds || []), ...(scope?.readOnlyDocumentIds || []),
      ...Object.values(baseline.officeInboxNodeIds).flatMap(value => typeof value === 'string' ? [value] : Object.values(value || {})),
    ])
    const commonTypes = Object.values(baseline.directTypes || {}).reduce((common, types) =>
      common.filter(type => types.includes(type)), Object.values(baseline.directTypes || {})[0] || [])
    for (const [code, office] of catalog.registry) {
      const legacy = settings.legacyOfficeCodes.includes(code)
      if (legacy && office.oficinaActiva && office.grupoOficina === baseline.officeGroupIds[code]) continue
      for (const key of ['officeInboxNodeIds', 'officeGroupIds', 'dependencies', 'draftFolders', 'proposalFolderNodeIds', 'directTypes']) {
        delete catalog[key][code]
      }
      if (legacy || !validAcronym(code) || !office.oficinaActiva || !office.directorOficina ||
          !office.nombreOficina?.trim() || Object.values(groupMappings.functions).flat().includes(office.grupoOficina)) continue
      try {
        await verifyOfficeDirector(settings, office, get)
        const folders = await resolveOfficeFolders(settings, office, get)
        if (Object.values(folders).some(id => occupiedFolders.has(id))) throw new Error('OFFICE_FOLDER_COLLISION')
        catalog.dependencies[code] = catalog.officeGroupIds[code] = office.grupoOficina
        catalog.officeInboxNodeIds[code] = folders
        catalog.proposalFolderNodeIds[code] = catalog.draftFolders[code] = folders.borradores
        catalog.directTypes[code] = commonTypes
        catalog.dynamicGroups.push(code)
        for (const id of Object.values(folders)) occupiedFolders.add(id)
        if (continuous) {
          for (const id of Object.values(folders)) catalog.documentWriteAcceptance.folderIds.add(id)
          catalog.documentWriteAcceptance.allowedEmissionCodes.add(code + '-*')
        }
      } catch (error) {
        console.warn('[office-catalog] unavailable', code, error.code || 'OFFICE_VERIFICATION_FAILED')
      }
    }
    return catalog
  }
}

export function officeMiddleware(settings, sessionFromRequest) {
  if (!settings.adminGeneral?.documentRootId) {
    return (_request, _response, next) => next()
  }
  const snapshot = installOfficeCatalog(settings)
  return async (request, response, next) => {
    const session = sessionFromRequest(request)
    const authenticating = ['/api/auth/basic', '/api/auth/login', '/api/auth/callback'].includes(request.path)
    if ((!session && !authenticating) || request.path === '/api/auth/logout') return next()
    try {
      const current = await snapshot()
      if (!authenticating && session?.dependency && !Object.hasOwn(current.officeInboxNodeIds, session.dependency.toUpperCase())) {
        return response.status(403).json({ error: 'OFFICE_NOT_OPERATIONAL' })
      }
      const mutation = !['GET', 'HEAD', 'OPTIONS'].includes(request.method)
      const adminOperation = request.path.startsWith('/api/admin/general/')
      if (mutation && !adminOperation && !authenticating && settings.dispatchPilot.writeProfile !== 'continuous-emission') {
        if (current.dynamicGroups.includes(session?.dependency?.toUpperCase())) {
          return response.status(503).json({ error: 'DOCUMENT_INSTITUTIONAL_WRITER_NOT_READY' })
        }
        // Keep the previous static authorization scope for document mutations.
        return next()
      }
      return withOfficeScope(current, next)
    } catch {
      return response.status(503).json({ error: 'OFFICE_REGISTRY_UNAVAILABLE' })
    }
  }
}
