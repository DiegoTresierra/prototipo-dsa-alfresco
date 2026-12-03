import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv, searchForWorkspaceRoot } from 'vite'
import react from '@vitejs/plugin-react'

const frontendRoot = fileURLToPath(new URL('.', import.meta.url))

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, frontendRoot, 'VITE_')
  return {
    plugins: [react()],
    base: '/prototipo-dsa-alfresco/',
    server: {
      fs: { allow: [searchForWorkspaceRoot(frontendRoot), ...['documentIdentity.js', 'officialEmissionContract.js', 'assignmentDeadline.js', 'responseTimesService.js']
        .map(name => fileURLToPath(new URL('../backend/src/' + name, import.meta.url)))] },
      proxy: {
        '/api': {
          target: env.VITE_BACKEND_TARGET || 'http://localhost:3000',
          changeOrigin: true,
        },
      },
    },
  }
})
