import { parseDocumentWriteTrial } from './documentWriteTrial.js'
import { continuousEmissionProfile, devAcceptanceAcknowledgement, isBoundedWriteProfile, parseDocumentWriteAcceptance } from './documentWriteAcceptance.js'
import { parseGroupMappings, distributionGroupIds } from './groupMappings.js'
import dotenv from 'dotenv'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const backendRoot = path.join(projectRoot, 'backend')
const environmentPaths = process.env.ISOLATED_BACKEND_RUNTIME === 'true'
  ? [path.join(backendRoot, '.env.local')]
  : process.env.ISOLATED_BACKEND_RUNTIME === 'fixture'
    ? []
    : [
        path.join(backendRoot, '.env.local'),
        path.join(projectRoot, '.env.local'),
        path.join(backendRoot, '.env'),
        path.join(projectRoot, '.env'),
      ]
for (const environmentPath of environmentPaths) {
  if (fs.existsSync(environmentPath)) dotenv.config({ path: environmentPath, override: false })
}
// Normalizar rutas de bloqueo antes de validar el entorno.
// Permite rutas relativas portables dentro de backend/.

const leasePathKeys = [
  'DISPATCH_PILOT_LEASE_PATH',
  'OFFICIAL_EMISSION_LEASE_PATH',
  'ALFRESCO_HIERARCHY_PILOT_LEASE_PATH',
  'ALFRESCO_RESPONSE_TIMES_PILOT_LEASE_PATH',
]

for (const key of leasePathKeys) {
  const configured = process.env[key]

  if (typeof configured !== 'string' || !configured.trim()) {
    continue
  }

  const value = configured.trim()
  const resolved = path.resolve(backendRoot, value)

  if (!path.isAbsolute(value)) {
    const relative = path.relative(backendRoot, resolved)

    if (
      !relative ||
      relative === '..' ||
      relative.startsWith('..' + path.sep) ||
      path.isAbsolute(relative)
    ) {
      throw new Error(`INVALID_RELATIVE_LEASE_PATH: ${key}`)
    }
  }

  process.env[key] = resolved
}
function required(name) {
  const value = process.env[name]
  if (!value) throw new Error(`Missing required server configuration: ${name}`)
  return value
}

function parseJson(name, fallback) {
  const value = process.env[name]
  if (!value) return fallback
  try {
    return JSON.parse(value)
  } catch {
    throw new Error(`Invalid JSON configuration: ${name}`)
  }
}

export function dispatchPilotSettings(environment = process.env) {
  return {
    writesEnabled: environment.DISPATCH_ALFRESCO_WRITES_ENABLED === 'true',
    attentionWritesEnabled: environment.ATTENTION_ALFRESCO_WRITES_ENABLED === 'true',
    proposalWritesEnabled: environment.DOCUMENT_PROPOSAL_WRITES_ENABLED === 'true',
    responseLinkWritesEnabled: environment.DOCUMENT_RESPONSE_LINK_WRITES_ENABLED === 'true',
    writeProfile: environment.DOCUMENT_WRITE_PROFILE || '',
    externalWritersFenced: environment.DOCUMENT_EXTERNAL_WRITERS_FENCED === 'true',
    trialExternalWritersPaused: environment.DOCUMENT_WRITE_TRIAL_NO_EXTERNAL_WRITERS_CONFIRMED === 'true',
    environment: environment.DISPATCH_PILOT_ENVIRONMENT || '',
    environments: {
      institutional: {
        enabled: environment.DOCUMENT_INSTITUTIONAL_WRITES_ENABLED === 'true',
        acknowledgement: environment.DOCUMENT_INSTITUTIONAL_WRITER_ACK || '',
        expectedTarget: environment.DOCUMENT_INSTITUTIONAL_ALFRESCO_TARGET || '',
      },
      dev: {
        enabled: true,
        acknowledgement: environment.DISPATCH_PILOT_ACK || '',
        expectedTarget: environment.DISPATCH_PILOT_ALFRESCO_TARGET || '',
      },
      preprod: {
        enabled: environment.DISPATCH_PREPROD_WRITES_ENABLED === 'true',
        acknowledgement: environment.DISPATCH_PREPROD_ACK || '',
        expectedTarget: environment.DISPATCH_PREPROD_ALFRESCO_TARGET || '',
      },
    },
    leasePath: environment.DISPATCH_PILOT_LEASE_PATH || path.join(backendRoot, 'data', 'dispatch-pilot.lock'),
  }
}

const technicalUserIds = parseJson('ALFRESCO_TECHNICAL_USER_IDS_JSON', [])
if (!Array.isArray(technicalUserIds) || technicalUserIds.some(id => typeof id !== 'string' || !id.trim())) {
  throw new Error('Invalid configuration: ALFRESCO_TECHNICAL_USER_IDS_JSON')
}
const groupMappings = parseGroupMappings()
const documentWriteTrial = parseDocumentWriteTrial(process.env.DOCUMENT_WRITE_TRIAL_SCOPE_JSON)
const officeInboxNodeIds = parseJson('ALFRESCO_OFFICE_INBOX_NODE_IDS_JSON', {})
const userInboxNodeIds = parseJson('ALFRESCO_USER_INBOX_NODE_IDS_JSON', {})
const proposalFolderNodeIds = parseJson('ALFRESCO_PROPOSAL_FOLDER_NODE_IDS_JSON', {})
const officialDraftFolders = parseJson('ALFRESCO_OFFICIAL_DRAFT_FOLDERS_JSON', {})
const writeProfile = process.env.DOCUMENT_WRITE_PROFILE || ''
const continuousEmission = writeProfile === continuousEmissionProfile
const documentWriteAcceptance = writeProfile === 'dev-acceptance' || continuousEmission
  ? parseDocumentWriteAcceptance(continuousEmission ? process.env.OFFICIAL_EMISSION_CONTINUOUS_SCOPE_JSON : process.env.DOCUMENT_DEV_ACCEPTANCE_SCOPE_JSON, {
      continuous: continuousEmission,
      officeInboxNodeIds,
      userInboxNodeIds,
      draftFolders: officialDraftFolders,
      proposalFolderNodeIds,
      additionalFolderIds: [process.env.DOCUMENT_CLOSURE_INDEPENDENT_FOLDER_ID].filter(Boolean),
    })
  : null
if (writeProfile === 'dev-acceptance' && process.env.OFFICIAL_EMISSION_WRITES_ENABLED === 'true' &&
    (!documentWriteAcceptance || documentWriteAcceptance.allowedEmissionCodes.size === 0)) {
  throw new Error('DOCUMENT_DEV_ACCEPTANCE_EMISSION_CODE_REQUIRED')
}
if (writeProfile === 'dev-acceptance') {
  const target = process.env.ALFRESCO_TARGET?.replace(/\/+$/, '')
  const expectedTarget = process.env.DISPATCH_PILOT_ALFRESCO_TARGET?.replace(/\/+$/, '')
  if (process.env.DOCUMENT_DEV_ACCEPTANCE_WRITES_ENABLED !== 'true' ||
      process.env.DOCUMENT_DEV_ACCEPTANCE_ACK !== devAcceptanceAcknowledgement ||
      process.env.DISPATCH_PILOT_ENVIRONMENT !== 'dev' ||
      process.env.DOCUMENT_EXTERNAL_WRITERS_FENCED !== 'false' ||
      !path.isAbsolute(process.env.DISPATCH_PILOT_LEASE_PATH || '') ||
      !process.env.DISPATCH_PILOT_ACK || target !== expectedTarget || !documentWriteAcceptance) {
    throw new Error('DOCUMENT_DEV_ACCEPTANCE_PREFLIGHT_REQUIRED')
  }
}
if (process.env.DOCUMENT_PROPOSAL_WRITES_ENABLED === 'true' && !isBoundedWriteProfile(writeProfile)) {
  throw new Error('DOCUMENT_PROPOSAL_WRITE_PROFILE_REQUIRED')
}
if (process.env.DOCUMENT_RESPONSE_LINK_WRITES_ENABLED === 'true' && !isBoundedWriteProfile(writeProfile)) {
  throw new Error('DOCUMENT_RESPONSE_LINK_PROFILE_REQUIRED')
}
if (documentWriteTrial && isBoundedWriteProfile(writeProfile)) {
  throw new Error('DOCUMENT_FENCED_PROFILE_TRIAL_CONFLICT')
}
if (process.env.ATTENTION_ALFRESCO_WRITES_ENABLED === 'true' && !documentWriteTrial && !isBoundedWriteProfile(writeProfile)) {
  throw new Error('DOCUMENT_WRITE_TRIAL_SCOPE_REQUIRED')
}
if (documentWriteTrial && (process.env.DISPATCH_PILOT_ENVIRONMENT !== 'dev' ||
    !path.isAbsolute(process.env.DISPATCH_PILOT_LEASE_PATH || ''))) {
  throw new Error('DOCUMENT_WRITE_TRIAL_DEV_LEASE_REQUIRED')
}
if (process.env.DOCUMENT_WRITE_PROFILE === 'institutional' && !path.isAbsolute(process.env.DISPATCH_PILOT_LEASE_PATH || '')) {
  throw new Error('DOCUMENT_INSTITUTIONAL_LEASE_PATH_REQUIRED')
}
export const config = {
  documentWriteTrial,
  port: Number(process.env.PORT || 3000),
  bindAddress: process.env.BIND_ADDRESS || '',
  sessionSecret: required('SESSION_SECRET'),
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  alfrescoTarget: required('ALFRESCO_TARGET').replace(/\/+$/, ''),
  alfrescoDiagnostics: process.env.ALFRESCO_DIAGNOSTICS === 'true',
  basicAuthEnabled: process.env.ALFRESCO_BASIC_AUTH_ENABLED !== 'false',
  ssoAuthMode: process.env.ALFRESCO_SSO_AUTH_MODE || 'bearer',
  groupMappings,
  userInboxNodeIds,
  proposalFolderNodeIds,
  officeInboxNodeIds,
  documentWriteAcceptance,
  documentClosure: {
    independentFolderId: process.env.DOCUMENT_CLOSURE_INDEPENDENT_FOLDER_ID || '',
    writesEnabled: process.env.DOCUMENT_CLOSURE_WRITES_ENABLED === 'true',
    environment: process.env.DOCUMENT_CLOSURE_ENVIRONMENT || '',
    expectedTarget: process.env.DOCUMENT_CLOSURE_EXPECTED_TARGET || '',
    acknowledgement: process.env.DOCUMENT_CLOSURE_ACKNOWLEDGEMENT || '',
  },
  officeGroupIds: distributionGroupIds(groupMappings, parseJson('ALFRESCO_OFFICE_GROUP_IDS_JSON', undefined)),
  dispatchPersistence: process.env.DISPATCH_PERSISTENCE || 'alfresco',
  dispatchPilot: dispatchPilotSettings(),
  officialEmission: {
    directWritesEnabled:process.env.OFFICIAL_DIRECT_EMISSION_WRITES_ENABLED === 'true',
    writesEnabled: process.env.OFFICIAL_EMISSION_WRITES_ENABLED === 'true',
    expectedTarget: process.env.OFFICIAL_EMISSION_EXPECTED_TARGET || '',
    acknowledgement: process.env.OFFICIAL_EMISSION_ACK || '',
    leasePath: process.env.OFFICIAL_EMISSION_LEASE_PATH || path.join(backendRoot, 'data', 'official-emission.lock'),
    legacyNumberingHolds: parseJson('OFFICIAL_EMISSION_LEGACY_HOLDS_JSON', null),
    draftWritesEnabled: process.env.OFFICIAL_DRAFT_WRITES_ENABLED === 'true',
    draftFolders: officialDraftFolders,
    directTypes: parseJson('ALFRESCO_DIRECT_FORMALIZATION_TYPES_JSON', {}),
    reconciliationPath: process.env.OFFICIAL_EMISSION_RECONCILIATION_FILE || '',
    reconciliationSha256: process.env.OFFICIAL_EMISSION_RECONCILIATION_SHA256 || '',
  },
  directorDeliveryRetryWritesEnabled: process.env.DIRECTOR_DELIVERY_RETRY_WRITES_ENABLED === 'true',
  hierarchyReadStorage: process.env.HIERARCHY_READ_STORAGE || 'alfresco',
    hierarchyPilot: {
      expectedContainers: [process.env.ALFRESCO_HIERARCHY_PILOT_EXPECTED_CONTAINER, process.env.ALFRESCO_HIERARCHY_PILOT_EXPECTED_AUDIT, process.env.ALFRESCO_HIERARCHY_PILOT_EXPECTED_LAB],
      enabled: process.env.ALFRESCO_HIERARCHY_PILOT_DEPENDENCY?.toUpperCase() === 'REGISTERED'
        ? process.env.ALFRESCO_HIERARCHY_PILOT_ENABLED === 'true'
        : process.env.ALFRESCO_HIERARCHY_DSA_PILOT_ENABLED === 'true',
      dependency: process.env.ALFRESCO_HIERARCHY_PILOT_DEPENDENCY || '',
      expectedTarget: process.env.ALFRESCO_HIERARCHY_PILOT_EXPECTED_TARGET || '',
      acknowledgement: process.env.ALFRESCO_HIERARCHY_PILOT_ACKNOWLEDGEMENT || '',
      externalWritersDisabled: process.env.ALFRESCO_HIERARCHY_PILOT_NO_EXTERNAL_WRITERS_CONFIRMED === 'true',
      leasePath: process.env.ALFRESCO_HIERARCHY_PILOT_LEASE_PATH || path.join(backendRoot, 'data', 'hierarchy-pilot.lock'),
    },
  responseTimes: {
    storage: process.env.ALFRESCO_RESPONSE_TIMES_STORAGE || '',
    username: process.env.ALFRESCO_RESPONSE_TIMES_SERVICE_USERNAME || '',
    password: process.env.ALFRESCO_RESPONSE_TIMES_SERVICE_PASSWORD || '',
    containerNodeId: process.env.ALFRESCO_RESPONSE_TIMES_CONTAINER_NODE_ID || '',
    writesEnabled: process.env.ALFRESCO_RESPONSE_TIMES_WRITES_ENABLED === 'true',
    singleInstancePilotEnabled: process.env.ALFRESCO_RESPONSE_TIMES_SINGLE_INSTANCE_PILOT_ENABLED === 'true',
    pilotExpectedTarget: process.env.ALFRESCO_RESPONSE_TIMES_PILOT_EXPECTED_TARGET || '',
    pilotAcknowledgement: process.env.ALFRESCO_RESPONSE_TIMES_PILOT_ACKNOWLEDGEMENT || '',
    externalWritersDisabled: process.env.ALFRESCO_RESPONSE_TIMES_PILOT_NO_EXTERNAL_WRITERS_CONFIRMED === 'true',
    pilotLeasePath: process.env.ALFRESCO_RESPONSE_TIMES_PILOT_LEASE_PATH || path.join(backendRoot, 'data', 'response-times-pilot.lock'),
  },
  distributionService: {
    username: process.env.ALFRESCO_DISTRIBUTION_SERVICE_USERNAME || process.env.ALFRESCO_DISTRIBUTION_USERNAME || '',
    password: process.env.ALFRESCO_DISTRIBUTION_SERVICE_USERNAME
      ? process.env.ALFRESCO_DISTRIBUTION_SERVICE_PASSWORD || ''
      : process.env.ALFRESCO_DISTRIBUTION_PASSWORD || '',
  },
  adminGeneral: {
    documentRootId: process.env.ALFRESCO_DOCUMENT_ROOT_NODE_ID || '',
    localPasswordMinLength: process.env.NODE_ENV !== 'production' && process.env.ADMIN_LOCAL_USER_PASSWORD_MIN_LENGTH === '6' ? 6 : 12,
    generalUsersGroupId: process.env.GD_GENERAL_USERS_GROUP || '',
    officesContainerNodeId: process.env.ALFRESCO_OFFICES_PARENT_ID || '',
    auditContainerNodeId: process.env.ALFRESCO_ADMIN_AUDIT_PARENT_ID || '',
    pilotUserId: process.env.ADMIN_GENERAL_PILOT_USER_ID || '',
    administratorsGroupId: process.env.ADMIN_GENERAL_ADMINISTRATORS_GROUP_ID || '',
    writesEnabled: process.env.ADMIN_GENERAL_WRITES_ENABLED === 'true',
    expectedTarget: process.env.ADMIN_GENERAL_PILOT_EXPECTED_TARGET || '',
    acknowledgement: process.env.ADMIN_GENERAL_PILOT_ACKNOWLEDGEMENT || '',
    noExternalWritersConfirmed: process.env.ADMIN_GENERAL_PILOT_NO_EXTERNAL_WRITERS_CONFIRMED === 'true',
    leasePath: process.env.ADMIN_GENERAL_PILOT_LEASE_PATH || path.resolve(projectRoot, '..', '.admin-general-pilot.lock'),
  },
  hierarchyService: {
    username: process.env.ALFRESCO_HIERARCHY_SERVICE_USERNAME || '',
    password: process.env.ALFRESCO_HIERARCHY_SERVICE_PASSWORD || '',
    containerNodeId: process.env.ALFRESCO_HIERARCHY_CONTAINER_NODE_ID || '',
    auditContainerNodeId: process.env.ALFRESCO_HIERARCHY_AUDIT_CONTAINER_NODE_ID || '',
    labContainerNodeId: process.env.ALFRESCO_HIERARCHY_LAB_CONTAINER_NODE_ID || '',
    storage: process.env.ALFRESCO_HIERARCHY_STORAGE || '',
    unitWritesEnabled: process.env.ALFRESCO_HIERARCHY_UNIT_WRITES_ENABLED === 'true',
    unitEditsEnabled: process.env.ALFRESCO_HIERARCHY_UNIT_EDITS_ENABLED === 'true',
    headWritesEnabled: process.env.ALFRESCO_HIERARCHY_HEAD_WRITES_ENABLED === 'true',
    specialistWritesEnabled: process.env.ALFRESCO_HIERARCHY_SPECIALIST_WRITES_ENABLED === 'true',
    headChangesEnabled: process.env.ALFRESCO_HIERARCHY_HEAD_CHANGES_ENABLED === 'true',
    specialistReassignmentsEnabled: process.env.ALFRESCO_HIERARCHY_SPECIALIST_REASSIGNMENTS_ENABLED === 'true',
  },
  technicalUserIds,
  documentIssuerAssignments: parseJson('ALFRESCO_DOCUMENT_ISSUER_ASSIGNMENTS_JSON', null),
  keycloak: {
    issuer: required('KEYCLOAK_ISSUER'),
    clientId: required('KEYCLOAK_CLIENT_ID'),
    clientSecret: process.env.KEYCLOAK_CLIENT_SECRET || undefined,
    redirectUri: required('KEYCLOAK_REDIRECT_URI'),
  },
}
