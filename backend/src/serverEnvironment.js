import dotenv from 'dotenv'
import fs from 'node:fs'
import path from 'node:path'

export function loadServerEnvironment(backendRoot, projectRoot, environment = process.env) {
  const environmentPaths = environment.ISOLATED_BACKEND_RUNTIME === 'true'
    ? [path.join(backendRoot, '.env.local')]
    : environment.ISOLATED_BACKEND_RUNTIME === 'fixture'
      ? []
      : [
          path.join(backendRoot, '.env.local'),
          path.join(projectRoot, '.env.local'),
          path.join(backendRoot, '.env'),
          path.join(projectRoot, '.env'),
        ]
  for (const environmentPath of environmentPaths) {
    if (!fs.existsSync(environmentPath)) continue
    const values = dotenv.parse(fs.readFileSync(environmentPath))
    for (const [key, value] of Object.entries(values)) {
      // Admin configuration has one persistent source. An explicit process override (including false) wins.
      const administrative = key.startsWith('ADMIN_GENERAL_') || key.startsWith('ADMIN_LOCAL_USER_') ||
        ['ALFRESCO_OFFICES_PARENT_ID', 'ALFRESCO_ADMIN_AUDIT_PARENT_ID', 'ALFRESCO_DOCUMENT_ROOT_NODE_ID', 'GD_GENERAL_USERS_GROUP'].includes(key)
      if (administrative && environmentPath !== path.join(backendRoot, '.env.local')) continue
      if (environment[key] === undefined) environment[key] = value
    }
  }
}
