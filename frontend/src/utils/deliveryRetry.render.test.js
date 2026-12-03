import test from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'

test('director recovery is disabled when its backend capability is unavailable', async () => {
  const previous = globalThis.window
  const pending = {
    uncertain: true,
    official: false,
    requestKey: 'existing-delivery',
    existingNodeId: 'existing-pdf',
    recipientDependencyId: 'dti',
    receiptCategory: 'por-atender',
  }
  globalThis.window = { sessionStorage: { getItem: () => JSON.stringify(pending) } }
  const server = await createServer({
    root: fileURLToPath(new URL('../../', import.meta.url)),
    configFile: false,
    plugins: [react()],
    server: { middlewareMode: true, hmr: false, watch: null },
    appType: 'custom',
    logLevel: 'silent',
    optimizeDeps: { noDiscovery: true, include: [] },
  })
  try {
    const { DocumentForm } = await server.ssrLoadModule('/src/components/DocumentForm.jsx')
    const html = renderToStaticMarkup(createElement(DocumentForm, {
      user: { userId: 'fixture_director', roleId: 'director-dsa', issuerCode: 'DSA' },
      allowAlfrescoUpload: true,
      directorDeliveryRetryAvailable: false,
    }))
    assert.match(html, /El reintento de distribución está deshabilitado/)
    assert.match(html, /<button[^>]*disabled=""[^>]*type="submit"/)
  } finally {
    await server.close()
    if (previous === undefined) delete globalThis.window
    else globalThis.window = previous
  }
})
