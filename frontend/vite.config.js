import { fileURLToPath } from 'node:url'
import { defineConfig, searchForWorkspaceRoot } from 'vite'
import react from '@vitejs/plugin-react'
import { backendDevOrigin } from '../backend/src/localDevEndpoint.js'

const frontendRoot = fileURLToPath(new URL('.', import.meta.url))

export default defineConfig({
  plugins: [react()],
  base: '/prototipo-dsa-alfresco/',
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
})
