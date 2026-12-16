
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { pilotAcknowledgements } from './dispatchPilot.js'
import {
  devAcceptanceAcknowledgement,
  continuousEmissionProfile,
  parseDocumentWriteAcceptance,
} from './documentWriteAcceptance.js'

// --------------------------------------------------
// 1. Configuración del entorno institucional
// --------------------------------------------------

const backendRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..'
)

const localWriterLeasePath = path.join(
  backendRoot,
  'data',
  'dispatch-pilot.lock'
)



// --------------------------------------------------
// 2. Rutas portables de archivos de bloqueo
// --------------------------------------------------

const runtimeLeaseKeys = [
  'DISPATCH_PILOT_LEASE_PATH',
  'OFFICIAL_EMISSION_LEASE_PATH',
  'ALFRESCO_HIERARCHY_PILOT_LEASE_PATH',
  'ALFRESCO_RESPONSE_TIMES_PILOT_LEASE_PATH',
]

function normalizeRuntimeLeasePaths(source) {
  const normalized = { ...source }

  for (const key of runtimeLeaseKeys) {
    const configured = source[key]

    if (
      typeof configured !== 'string' ||
      !configured.trim()
    ) {
      continue
    }

    const value = configured.trim()

    // Resuelve las rutas relativas desde backend/,
    // independientemente del directorio de ejecución.
    const resolved = path.resolve(backendRoot, value)

    if (!path.isAbsolute(value)) {
      const relative = path.relative(backendRoot, resolved)

      // Impide que rutas relativas escapen de backend/.
      if (
        !relative ||
        relative === '..' ||
        relative.startsWith('..' + path.sep) ||
        path.isAbsolute(relative)
      ) {
        throw new Error(
          'RUNTIME_LEASE_PATH_OUTSIDE_BACKEND'
        )
      }
    }

    normalized[key] = resolved
  }

  return normalized
}

// --------------------------------------------------
// 3. Banderas de escritura
// --------------------------------------------------

const featureWriteFlags = [
  'DISPATCH_ALFRESCO_WRITES_ENABLED',
  'ATTENTION_ALFRESCO_WRITES_ENABLED',
  'DOCUMENT_RESPONSE_LINK_WRITES_ENABLED',
  'DOCUMENT_PROPOSAL_WRITES_ENABLED',
  'OFFICIAL_DRAFT_WRITES_ENABLED',
  'OFFICIAL_EMISSION_WRITES_ENABLED',
  'OFFICIAL_DIRECT_EMISSION_WRITES_ENABLED',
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
  'OFFICIAL_DIRECT_EMISSION_WRITES_ENABLED',
  'DIRECTOR_DELIVERY_RETRY_WRITES_ENABLED',
  'DOCUMENT_CLOSURE_WRITES_ENABLED',
])

// --------------------------------------------------
// 4. Validaciones de seguridad
// --------------------------------------------------

function httpsOrigin(value) {
  try {
    const url = new URL(value)

    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash
    ) {
      return null
    }

    return url.origin
  } catch {
    return null
  }
}

function hasInstitutionalInboxScope(environment) {
  try {
    const offices = JSON.parse(
      environment.ALFRESCO_OFFICE_INBOX_NODE_IDS_JSON || '{}'
    )

    return Object.keys(offices).some(dependency =>
      Object.entries(offices[dependency] || {}).some(
        ([name, id]) =>
          name !== 'cerrados' &&
          typeof id === 'string' &&
          Boolean(id.trim())
      )
    )
  } catch {
    return false
  }
}

// --------------------------------------------------
// 5. Preflight institucional
// --------------------------------------------------

export function institutionalWriterReady(environment) {
  const target = httpsOrigin(environment.ALFRESCO_TARGET)

  const expected = httpsOrigin(
    environment.DOCUMENT_INSTITUTIONAL_ALFRESCO_TARGET
  )

  const dev = httpsOrigin(
    environment.DISPATCH_PILOT_ALFRESCO_TARGET
  )

  const preprod = environment.DISPATCH_PREPROD_ALFRESCO_TARGET
    ? httpsOrigin(
        environment.DISPATCH_PREPROD_ALFRESCO_TARGET
      )
    : null

  return (
    ['institutional', continuousEmissionProfile].includes(environment.DOCUMENT_WRITE_PROFILE) &&
    environment.DISPATCH_PILOT_ENVIRONMENT === 'institutional' &&
    environment.DOCUMENT_INSTITUTIONAL_WRITES_ENABLED === 'true' &&
    environment.DOCUMENT_INSTITUTIONAL_WRITER_ACK ===
      pilotAcknowledgements.institutional &&
    environment.DOCUMENT_EXTERNAL_WRITERS_FENCED === 'true' &&
    path.isAbsolute(
      environment.DISPATCH_PILOT_LEASE_PATH || ''
    ) &&
    !environment.DOCUMENT_WRITE_TRIAL_SCOPE_JSON &&
    hasInstitutionalInboxScope(environment) &&
    target !== null &&
    (dev !== null || (environment.DOCUMENT_WRITE_PROFILE === continuousEmissionProfile && !environment.DISPATCH_PILOT_ALFRESCO_TARGET)) &&
    target === expected &&
    target !== dev &&
    target !== preprod
  )
}

// --------------------------------------------------
// 6. Preflight de aceptación DEV
// --------------------------------------------------

export function devAcceptanceWriterReady(
  environment,
  now = Date.now()
) {
  const target = httpsOrigin(
    environment.ALFRESCO_TARGET
  )

  const dev = httpsOrigin(
    environment.DISPATCH_PILOT_ALFRESCO_TARGET
  )

  let scope

  try {
    scope = parseDocumentWriteAcceptance(
      environment.DOCUMENT_DEV_ACCEPTANCE_SCOPE_JSON,
      {
        officeInboxNodeIds: JSON.parse(
          environment.ALFRESCO_OFFICE_INBOX_NODE_IDS_JSON || '{}'
        ),

        draftFolders: JSON.parse(
          environment.ALFRESCO_OFFICIAL_DRAFT_FOLDERS_JSON || '{}'
        ),

        proposalFolderNodeIds: JSON.parse(
          environment.ALFRESCO_PROPOSAL_FOLDER_NODE_IDS_JSON || '{}'
        ),

        additionalFolderIds: [
          environment.DOCUMENT_CLOSURE_INDEPENDENT_FOLDER_ID,
        ].filter(Boolean),

        now,
      }
    )
  } catch {
    return false
  }

  return (
    environment.DOCUMENT_WRITE_PROFILE === 'dev-acceptance' &&
    environment.DOCUMENT_DEV_ACCEPTANCE_WRITES_ENABLED === 'true' &&
    environment.DOCUMENT_DEV_ACCEPTANCE_ACK ===
      devAcceptanceAcknowledgement &&
    environment.DISPATCH_PILOT_ENVIRONMENT === 'dev' &&
    environment.DISPATCH_PILOT_ACK ===
      pilotAcknowledgements.dev &&
    path.isAbsolute(
      environment.DISPATCH_PILOT_LEASE_PATH || ''
    ) &&
    target !== null &&
    target === dev &&
    environment.DISPATCH_PILOT_ALFRESCO_TARGET ===
      environment.ALFRESCO_TARGET &&
    scope !== null
  )
}

// --------------------------------------------------
// 7. Construcción del entorno institucional
// --------------------------------------------------

export function buildInstitutionalRuntimeEnvironment(
  source,
  { port = 3096, bindAddress = '127.0.0.3' } = {}
) {
  // Normalizar antes de las comprobaciones.
  const normalized = normalizeRuntimeLeasePaths(source)
  if (normalized.DOCUMENT_WRITE_PROFILE === continuousEmissionProfile) {
    const environment = { ...normalized, PORT: String(port), BIND_ADDRESS: bindAddress, ISOLATED_BACKEND_RUNTIME: 'true' }
    const approved = environment.DISPATCH_PILOT_ENVIRONMENT !== 'institutional' || institutionalWriterReady(environment)
    return { environment, writerReady: approved && featureWriteFlags.some(flag => environment[flag] === 'true') }
  }

  const institutionalReady =
    institutionalWriterReady(normalized)

  const acceptanceReady =
    devAcceptanceWriterReady(normalized)

  const writerReady =
    institutionalReady || acceptanceReady

  const environment = {
    ...normalized,

    PORT: String(port),
    BIND_ADDRESS: bindAddress,
    ISOLATED_BACKEND_RUNTIME: 'true',

    DOCUMENT_WRITE_PROFILE: acceptanceReady
      ? 'dev-acceptance'
      : 'institutional',

    DISPATCH_PILOT_ENVIRONMENT: acceptanceReady
      ? 'dev'
      : 'institutional',

    // Conserva una ruta absoluta para el preflight,
    // pero permite configurarla relativamente en .env.
    DISPATCH_PILOT_LEASE_PATH:
      normalized.DISPATCH_PILOT_LEASE_PATH ||
      localWriterLeasePath,

    DOCUMENT_WRITE_TRIAL_SCOPE_JSON: '',

    DOCUMENT_DEV_ACCEPTANCE_WRITES_ENABLED:
      acceptanceReady
        ? normalized.DOCUMENT_DEV_ACCEPTANCE_WRITES_ENABLED
        : 'false',

    DOCUMENT_DEV_ACCEPTANCE_SCOPE_JSON:
      acceptanceReady
        ? normalized.DOCUMENT_DEV_ACCEPTANCE_SCOPE_JSON
        : '',

    DOCUMENT_INSTITUTIONAL_WRITES_ENABLED:
      institutionalReady
        ? normalized.DOCUMENT_INSTITUTIONAL_WRITES_ENABLED
        : 'false',

    DOCUMENT_EXTERNAL_WRITERS_FENCED:
      institutionalReady
        ? normalized.DOCUMENT_EXTERNAL_WRITERS_FENCED
        : 'false',

    DOCUMENT_WRITE_TRIAL_NO_EXTERNAL_WRITERS_CONFIRMED:
      'false',

    DISPATCH_PREPROD_WRITES_ENABLED: 'false',

    DOCUMENT_CLOSURE_WRITES_ENABLED:
      acceptanceReady &&
      normalized.DOCUMENT_CLOSURE_WRITES_ENABLED === 'true'
        ? 'true'
        : 'false',
  }

  // --------------------------------------------------
  // 8. Restricciones específicas de DEV
  // --------------------------------------------------

  if (acceptanceReady) {
    const acceptanceScope = JSON.parse(
      normalized.DOCUMENT_DEV_ACCEPTANCE_SCOPE_JSON
    )

    if (
      acceptanceScope.allowedEmissionCodes.length === 0
    ) {
      environment.OFFICIAL_EMISSION_WRITES_ENABLED = 'false'
      environment.OFFICIAL_DIRECT_EMISSION_WRITES_ENABLED = 'false'
    }

    for (const flag of featureWriteFlags) {
      if (!devAcceptanceWriteFlags.has(flag)) {
        environment[flag] = 'false'
      }
    }

    environment.ALFRESCO_HIERARCHY_PILOT_ENABLED = 'false'
    environment.ALFRESCO_HIERARCHY_DSA_PILOT_ENABLED =
      'false'

    environment.ALFRESCO_HIERARCHY_PILOT_NO_EXTERNAL_WRITERS_CONFIRMED =
      'false'

    environment.ALFRESCO_RESPONSE_TIMES_SINGLE_INSTANCE_PILOT_ENABLED =
      'false'

    environment.ALFRESCO_RESPONSE_TIMES_PILOT_NO_EXTERNAL_WRITERS_CONFIRMED =
      'false'
  }

  // --------------------------------------------------
  // 9. Cierre seguro si falla el preflight
  // --------------------------------------------------

  if (!writerReady) {
    for (const flag of featureWriteFlags) {
      environment[flag] = 'false'
    }

    environment.ALFRESCO_USER_INBOX_NODE_IDS_JSON = '{}'

    environment.ALFRESCO_HIERARCHY_PILOT_ENABLED = 'false'
    environment.ALFRESCO_HIERARCHY_DSA_PILOT_ENABLED =
      'false'

    environment.ALFRESCO_HIERARCHY_PILOT_NO_EXTERNAL_WRITERS_CONFIRMED =
      'false'

    environment.ALFRESCO_RESPONSE_TIMES_SINGLE_INSTANCE_PILOT_ENABLED =
      'false'

    environment.ALFRESCO_RESPONSE_TIMES_PILOT_NO_EXTERNAL_WRITERS_CONFIRMED =
      'false'
  }

  return {
    environment,
    writerReady,
  }
}
