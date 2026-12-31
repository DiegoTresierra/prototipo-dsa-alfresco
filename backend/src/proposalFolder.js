const nodeId = /^[A-Za-z0-9-]{1,250}$/

// A dedicated legacy folder remains valid. Dynamic offices publish their own
// Borradores in the same per-request catalog used by dispatch and official drafts.
export function resolveProposalFolder(settings, dependency) {
  const code = String(dependency || '').toUpperCase()
  const offices = settings.officeInboxNodeIds || {}
  const configured = settings.proposalFolderNodeIds || {}
  const own = offices[code]
  if (!own) return null
  const id = configured[code] || own.borradores
  if (typeof id !== 'string' || !nodeId.test(id)) return null
  const usedByAnotherProposalScope = Object.entries(configured).some(([office, folder]) => office !== code && folder === id)
  const usedOutsideOwnDrafts = Object.entries(offices).some(([office, folders]) =>
    Object.entries(folders || {}).some(([kind, folder]) => folder === id && (office !== code || kind !== 'borradores')))
  return usedByAnotherProposalScope || usedOutsideOwnDrafts ? null : id
}

export function proposalOriginalFolders(settings, dependency) {
  const code = String(dependency || '').toUpperCase()
  const own = settings.officeInboxNodeIds?.[code] || {}
  return Object.entries(own).filter(([kind]) => kind !== 'borradores').map(([, id]) => id)
}
