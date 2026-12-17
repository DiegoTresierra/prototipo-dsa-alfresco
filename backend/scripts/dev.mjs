import { backendDevHost, backendDevPort, checkBackendDevEndpoint } from '../src/localDevEndpoint.js'

try {
  await checkBackendDevEndpoint()
} catch (error) {
  console.error(`[backend-dev] ${error.code || 'LISTENER_UNAVAILABLE'} en ${backendDevHost}:${backendDevPort}`)
  process.exit(1)
}

process.env.BIND_ADDRESS = backendDevHost
process.env.PORT = String(backendDevPort)
await import('../src/index.js')
