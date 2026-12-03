import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { pilotAcknowledgements } from './dispatchPilot.js'
import { devAcceptanceAcknowledgement, parseDocumentWriteAcceptance } from './documentWriteAcceptance.js'

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const localWriterLeasePath = path.join(backendRoot, 'data', 'dispatch-pilot.lock')
const featureWriteFlags = [
  'DISPATCH_ALFRESCO_WRITES_ENABLED',
  'ATTENTION_ALFRESCO_WRITES_ENABLED',
  'DOCUMENT_RESPONSE_LINK_WRITES_ENABLED',
  'DOCUMENT_PROPOSAL_WRITES_ENABLED',
  'OFFICIAL_DRAFT_WRITES_ENABLED',
  'OFFICIAL_EMISSION_WRITES_ENABLED',
  'DIRECTOR_DELIVERY_RETRY_WRITES_ENABLED',
  'DOCUMENT_CLOSURE_WRITES_ENABLED',
  'ALFRESCO_HIERARCHY_UNIT_WRITES_ENABLED',
  'ALFRESCO_HIERARCHY_UNIT_EDITS_ENABLED',
  'ALFRESCO_HIERARCHY_HEAD_WRITES_ENABLED',
  'ALFRESCO_HIERARCHY_SPECIALIST_WRITES_ENABLED',
  'ALFRESCO_HIERARCHY_HEAD_CHANGES_ENABLED',
  'ALFRESCO_HIERARCHY_SPECIALIST_REASSIGNMENTS_ENABLED',
  'ALFRESCO_RESPONSE_TIMES_WRITES_ENABLED',
]
const devAcceptanceWriteFlags = new Set([
  'DISPATCH_ALFRESCO_WRITES_ENABLED',
  'ATTENTION_ALFRESCO_WRITES_ENABLED',
  'DOCUMENT_RESPONSE_LINK_WRITES_ENABLED',
  'DOCUMENT_PROPOSAL_WRITES_ENABLED',
  'OFFICIAL_DRAFT_WRITES_ENABLED',
  'OFFICIAL_EMISSION_WRITES_ENABLED',
  'DIRECTOR_DELIVERY_RETRY_WRITES_ENABLED',
  'DOCUMENT_CLOSURE_WRITES_ENABLED',
])

function httpsOrigin(value) {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null
    return url.origin
  } catch {
    return null
  }
}

function hasInstitutionalInboxScope(environment) {
  try {
    const offices = JSON.parse(environment.ALFRESCO_OFFICE_INBOX_NODE_IDS_JSON || '{}')
    return ['DTI', 'DSA'].some(dependency => Object.entries(offices[dependency] || {})
      .some(([name, id]) => name !== 'cerrados' && typeof id === 'string' && id.trim()))
  } catch {
    return false
  }
}

export function institutionalWriterReady(environment) {
  const target = httpsOrigin(environment.ALFRESCO_TARGET)
  const expected = httpsOrigin(environment.DOCUMENT_INSTITUTIONAL_ALFRESCO_TARGET)
  const dev = httpsOrigin(environment.DISPATCH_PILOT_ALFRESCO_TARGET)
  const preprod = environment.DISPATCH_PREPROD_ALFRESCO_TARGET
    ? httpsOrigin(environment.DISPATCH_PREPROD_ALFRESCO_TARGET)
    : null
  return environment.DOCUMENT_WRITE_PROFILE === 'institutional' &&
    environment.DISPATCH_PILOT_ENVIRONMENT === 'institutional' &&
    environment.DOCUMENT_INSTITUTIONAL_WRITES_ENABLED === 'true' &&
    environment.DOCUMENT_INSTITUTIONAL_WRITER_ACK === pilotAcknowledgements.institutional &&
    environment.DOCUMENT_EXTERNAL_WRITERS_FENCED === 'true' &&
    path.isAbsolute(environment.DISPATCH_PILOT_LEASE_PATH || '') &&
    !environment.DOCUMENT_WRITE_TRIAL_SCOPE_JSON &&
    hasInstitutionalInboxScope(environment) &&
    target !== null && dev !== null && target === expected && target !== dev && target !== preprod
}

export function devAcceptanceWriterReady(environment, now = Date.now()) {
  const target = httpsOrigin(environment.ALFRESCO_TARGET)
  const dev = httpsOrigin(environment.DISPATCH_PILOT_ALFRESCO_TARGET)
  let scope
  try {
    scope = parseDocumentWriteAcceptance(environment.DOCUMENT_DEV_ACCEPTANCE_SCOPE_JSON, {
      officeInboxNodeIds: JSON.parse(environment.ALFRESCO_OFFICE_INBOX_NODE_IDS_JSON || '{}'),
      draftFolders: JSON.parse(environment.ALFRESCO_OFFICIAL_DRAFT_FOLDERS_JSON || '{}'),
      proposalFolderNodeIds: JSON.parse(environment.ALFRESCO_PROPOSAL_FOLDER_NODE_IDS_JSON || '{}'),
      additionalFolderIds: [environment.DOCUMENT_CLOSURE_INDEPENDENT_FOLDER_ID].filter(Boolean),
      now,
    })
  } catch {
    return false
  }
  return environment.DOCUMENT_WRITE_PROFILE === 'dev-acceptance' &&
    environment.DOCUMENT_DEV_ACCEPTANCE_WRITES_ENABLED === 'true' &&
    environment.DOCUMENT_DEV_ACCEPTANCE_ACK === devAcceptanceAcknowledgement &&
    environment.DISPATCH_PILOT_ENVIRONMENT === 'dev' &&
    environment.DISPATCH_PILOT_ACK === pilotAcknowledgements.dev &&
    path.isAbsolute(environment.DISPATCH_PILOT_LEASE_PATH || '') &&
    target !== null && target === dev && environment.DISPATCH_PILOT_ALFRESCO_TARGET === environment.ALFRESCO_TARGET &&
    scope !== null
}

export function buildInstitutionalRuntimeEnvironment(privateEnvironment, {
  port = 3096,
  bindAddress = '127.0.0.3',
  alfrescoTarget,
} = {}) {
  const source = { ...privateEnvironment }
  if (alfrescoTarget) source.ALFRESCO_TARGET = alfrescoTarget
  const institutionalReady = institutionalWriterReady(source)
  const acceptanceReady = devAcceptanceWriterReady(source)
  const writerReady = institutionalReady || acceptanceReady
  const environment = {
    ...source,
    PORT: String(port),
    BIND_ADDRESS: bindAddress,
    ISOLATED_BACKEND_RUNTIME: 'true',
    DOCUMENT_WRITE_PROFILE: acceptanceReady ? 'dev-acceptance' : 'institutional',
    DISPATCH_PILOT_ENVIRONMENT: acceptanceReady ? 'dev' : 'institutional',
    DISPATCH_PILOT_LEASE_PATH: path.isAbsolute(source.DISPATCH_PILOT_LEASE_PATH || '')
      ? source.DISPATCH_PILOT_LEASE_PATH
      : localWriterLeasePath,
    DOCUMENT_WRITE_TRIAL_SCOPE_JSON: '',
    DOCUMENT_DEV_ACCEPTANCE_WRITES_ENABLED: acceptanceReady ? source.DOCUMENT_DEV_ACCEPTANCE_WRITES_ENABLED : 'false',
    DOCUMENT_DEV_ACCEPTANCE_SCOPE_JSON: acceptanceReady ? source.DOCUMENT_DEV_ACCEPTANCE_SCOPE_JSON : '',
    DOCUMENT_INSTITUTIONAL_WRITES_ENABLED: institutionalReady ? source.DOCUMENT_INSTITUTIONAL_WRITES_ENABLED : 'false',
    DOCUMENT_EXTERNAL_WRITERS_FENCED: institutionalReady ? source.DOCUMENT_EXTERNAL_WRITERS_FENCED : 'false',
    DOCUMENT_WRITE_TRIAL_NO_EXTERNAL_WRITERS_CONFIRMED: 'false',
    DISPATCH_PREPROD_WRITES_ENABLED: 'false',
    DOCUMENT_CLOSURE_WRITES_ENABLED: acceptanceReady && source.DOCUMENT_CLOSURE_WRITES_ENABLED === 'true' ? 'true' : 'false',
  }
  if (acceptanceReady) {
    if (JSON.parse(source.DOCUMENT_DEV_ACCEPTANCE_SCOPE_JSON).allowedEmissionCodes.length === 0) {
      environment.OFFICIAL_EMISSION_WRITES_ENABLED = 'false'
    }
    for (const flag of featureWriteFlags) {
      if (!devAcceptanceWriteFlags.has(flag)) environment[flag] = 'false'
    }
    environment.ALFRESCO_HIERARCHY_DSA_PILOT_ENABLED = 'false'
    environment.ALFRESCO_HIERARCHY_PILOT_NO_EXTERNAL_WRITERS_CONFIRMED = 'false'
    environment.ALFRESCO_RESPONSE_TIMES_SINGLE_INSTANCE_PILOT_ENABLED = 'false'
    environment.ALFRESCO_RESPONSE_TIMES_PILOT_NO_EXTERNAL_WRITERS_CONFIRMED = 'false'
  }
  if (!writerReady) {
    for (const flag of featureWriteFlags) environment[flag] = 'false'
    environment.ALFRESCO_USER_INBOX_NODE_IDS_JSON = '{}'
    environment.ALFRESCO_HIERARCHY_DSA_PILOT_ENABLED = 'false'
    environment.ALFRESCO_HIERARCHY_PILOT_NO_EXTERNAL_WRITERS_CONFIRMED = 'false'
    environment.ALFRESCO_RESPONSE_TIMES_SINGLE_INSTANCE_PILOT_ENABLED = 'false'
    environment.ALFRESCO_RESPONSE_TIMES_PILOT_NO_EXTERNAL_WRITERS_CONFIRMED = 'false'
  }
  return { environment, writerReady }
}
