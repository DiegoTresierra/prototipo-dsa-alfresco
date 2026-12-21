import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { env } from 'node:process'
import { defineConfig, loadEnv, searchForWorkspaceRoot } from 'vite'
import react from '@vitejs/plugin-react'
import { backendDevOrigin } from '../backend/src/localDevEndpoint.js'

const frontendRoot = fileURLToPath(new URL('.', import.meta.url))
const previewHost = 'alfresco-pre.uandina.edu.pe'
const previewPort = 5173
const preproductionBackend = 'http://127.0.0.3:3096'

function institutionalPreview() {
  const { PREVIEW_TLS_CERT_FILE, PREVIEW_TLS_KEY_FILE } = env
  if (!PREVIEW_TLS_CERT_FILE || !PREVIEW_TLS_KEY_FILE) {
    throw new Error('Vite Preview en preproducción requiere PREVIEW_TLS_CERT_FILE y PREVIEW_TLS_KEY_FILE.')
  }
  return {
    host: env.PREVIEW_BIND_ADDRESS || '0.0.0.0',
    cors: false,
    https: { cert: readFileSync(PREVIEW_TLS_CERT_FILE), key: readFileSync(PREVIEW_TLS_KEY_FILE) },
    proxy: { '^/api(?:/|$)': { target: preproductionBackend } },
  }
}

function institutionalPreviewHostGuard() {
  return {
    name: 'institutional-preview-host',
    configurePreviewServer({ middlewares }) {
      // Vite skips its built-in Host check over TLS.
      middlewares.use((request, response, next) => {
        const host = request.headers.host?.toLowerCase()
        if (host === previewHost || host === `${previewHost}:${previewPort}`) return next()
        response.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
        response.end('Host no autorizado.')
      })
    },
  }
}

export default defineConfig(({ mode, isPreview }) => {
  const preproduction = mode === 'preproduction'
  if (preproduction && loadEnv(mode, frontendRoot, 'VITE_').VITE_API_BASE_URL) {
    throw new Error('En preproducción VITE_API_BASE_URL debe estar vacío para usar /api en el mismo origen.')
  }
  const institutional = preproduction && isPreview
  return {
    plugins: [react(), ...(institutional ? [institutionalPreviewHostGuard()] : [])],
    base: '/prototipo-dsa-alfresco/',
    preview: {
      allowedHosts: [previewHost],
      port: previewPort,
      strictPort: true,
      ...(institutional ? institutionalPreview() : {}),
    },
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
      fs: { allow: [searchForWorkspaceRoot(frontendRoot), ...['documentIdentity.js', 'officialEmissionContract.js', 'assignmentDeadline.js', 'responseTimesService.js']
        .map(name => fileURLToPath(new URL('../backend/src/' + name, import.meta.url)))] },
      proxy: {
        '/api': {
          target: backendDevOrigin,
          changeOrigin: true,
        },
      },
    },
    }
  })
