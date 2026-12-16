export const institutionalAcknowledgements = Object.freeze({
  documents: 'exclusive-writer-institutional-documents',
  emission: 'exclusive-writer-institutional-official-emission',
  closure: 'exclusive-writer-institutional-document-closure',
  administration: 'exclusive-writer-institutional-administration',
  hierarchy: 'exclusive-writer-institutional-registered-hierarchy',
  responseTimes: 'exclusive-writer-institutional-response-times',
})

export function institutionalTargetApproved(settings) {
  const pilot = settings.dispatchPilot
  const profile = pilot?.environments?.institutional
  if (pilot?.environment !== 'institutional' || !['continuous-emission', 'institutional'].includes(pilot.writeProfile) ||
      !profile?.enabled || profile.acknowledgement !== institutionalAcknowledgements.documents ||
      profile.expectedTarget !== settings.alfrescoTarget || pilot.externalWritersFenced !== true ||
      settings.documentWriteTrial || settings.dispatchPersistence !== 'alfresco') return false
  try {
    const target = new URL(settings.alfrescoTarget)
    return target.protocol === 'https:' && target.origin === settings.alfrescoTarget &&
      ['dev', 'preprod'].every(name => {
        const other = pilot.environments[name]?.expectedTarget
        return !other || new URL(other).origin !== target.origin
      })
  } catch { return false }
}

export function institutionalMode(settings) {
  return settings.dispatchPilot?.environment === 'institutional'
}
