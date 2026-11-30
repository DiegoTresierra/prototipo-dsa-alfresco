import { fileURLToPath } from 'node:url'
import { defineConfig, searchForWorkspaceRoot } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  base: '/prototipo-dsa-alfresco/',
  server: {
    fs: { allow: [searchForWorkspaceRoot(fileURLToPath(new URL('.', import.meta.url))), ...['documentIdentity.js', 'officialEmissionContract.js', 'assignmentDeadline.js', 'responseTimesService.js']
      .map(name => fileURLToPath(new URL('../backend/src/' + name, import.meta.url)))] },
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
})
