import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv, searchForWorkspaceRoot } from 'vite'
import react from '@vitejs/plugin-react'
import { backendDevOrigin } from '../backend/src/localDevEndpoint.js'

const frontendRoot = fileURLToPath(new URL('.', import.meta.url))
export default defineConfig(({ mode }) => {
  const institutional = mode === 'institutional' ? loadEnv(mode, frontendRoot, 'VITE_') : null
  return {
    plugins: [react()],
    base: '/prototipo-dsa-alfresco/',
    preview: {
      allowedHosts: ['alfresco-pre.uandina.edu.pe'],
      port: 5173,
      strictPort: true,
      ...(institutional && {
        proxy: {
          '/api': {
            target: institutional.VITE_BACKEND_TARGET || 'http://127.0.0.3:3096',
            changeOrigin: true,
          },
        },
      }),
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
