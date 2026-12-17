import { createServer } from 'node:net'

export const backendDevHost = '127.0.0.1'
export const backendDevPort = 3096
export const backendDevOrigin = 'http://' + backendDevHost + ':' + backendDevPort

export async function checkBackendDevEndpoint(host = backendDevHost, port = backendDevPort) {
  const probe = createServer()
  await new Promise((resolve, reject) => {
    probe.once('error', reject)
    probe.listen({ host, port, exclusive: true }, () => probe.close(resolve))
  })
}
