import dotenv from 'dotenv'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildInstitutionalRuntimeEnvironment } from '../src/institutionalRuntime.js'

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export async function startInstitutionalBackend({
  port = 3096,
  bindAddress = '127.0.0.3',
  privateEnvironment,
  alfrescoTarget,
} = {}) {
  const envPath = path.join(backendRoot, '.env.local')
  if (!privateEnvironment && !fs.existsSync(envPath)) throw new Error('ISOLATED_BACKEND_PRIVATE_ENV_REQUIRED')
  const source = privateEnvironment || dotenv.parse(fs.readFileSync(envPath))
  const { environment, writerReady } = buildInstitutionalRuntimeEnvironment(source, {
    port, bindAddress, alfrescoTarget,
  })
  const systemKeys = ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP']
  const systemEnvironment = Object.fromEntries(systemKeys
    .filter(key => process.env[key])
    .map(key => [key, process.env[key]]))
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, systemEnvironment, environment)
  if (privateEnvironment) process.env.ISOLATED_BACKEND_RUNTIME = 'fixture'
  console.info(`[institutional-backend] document writer ${writerReady ? 'preflight-configured' : 'disabled pending isolated-target and scoped acceptance configuration'}`, {
    profile: environment.DOCUMENT_WRITE_PROFILE,
    globallyFenced: environment.DOCUMENT_EXTERNAL_WRITERS_FENCED === 'true',
  })
  return import('../src/index.js')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await startInstitutionalBackend()
}
