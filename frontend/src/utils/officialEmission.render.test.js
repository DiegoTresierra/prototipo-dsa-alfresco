import test from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'

test('official form restores same key and parameters after reload, including a previous academic year, without reserving a number', async () => {
  const previous = globalThis.window
  const pending = { uncertain: true, official: true, requestKey: 'same-original-key', officialParameters: {
    recipientDependencyId: 'dti', recipientUnitId: 'dti-direccion', recipientPositionId: 'dti-puesto-direccion',
    documentType: 'Oficio', documentPeriod: '2025 - II', subject: 'Original subject', description: 'Original description', priority: 'Normal',
  } }
  globalThis.window = { sessionStorage: { getItem: () => JSON.stringify(pending) } }
  const server = await createServer({ root: fileURLToPath(new URL('../../', import.meta.url)), configFile: false,
    plugins: [react()], server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true, include: [] } })
  try {
    const { DocumentForm } = await server.ssrLoadModule('/src/components/DocumentForm.jsx')
    const html = renderToStaticMarkup(createElement(DocumentForm, { user: { userId: 'fixture_director_a', roleId: 'director-dsa', issuerCode: 'DSA' }, allowAlfrescoUpload: true }))
    assert.ok(html.includes('La emisión oficial está deshabilitada'))
    assert.match(html, /<button[^>]*disabled=""[^>]*type="submit"/)
    assert.ok(html.includes('same-original-key'))
    assert.ok(html.includes('Original subject'))
    assert.ok(html.includes('Original description'))
    assert.match(html, /<input[^>]*name="documentPeriod"[^>]*readonly=""[^>]*value="2025 - II"/)
    assert.match(html, /<input[^>]*name="documentYear"[^>]*readonly=""[^>]*value="2025"/)
    assert.ok(html.includes('Conciliar emisión pendiente'))
    assert.match(html, /Ciclo documental<\/span><input[^>]*readonly=""[^>]*value="2025"/)
  } finally {
    await server.close()
    if (previous === undefined) delete globalThis.window
    else globalThis.window = previous
  }
})

test('catalog client keeps Alfresco values and labels and reports malformed or unavailable catalogs', async () => {
  const realFetch = globalThis.fetch
  const server = await createServer({ root: fileURLToPath(new URL('../../', import.meta.url)), configFile: false,
    plugins: [react()], server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true, include: [] } })
  try {
    const { listDocumentTypes } = await server.ssrLoadModule('/src/api/alfresco.js')
    const catalog = [{ value: 'MEMORANDO_ESPECIAL', label: 'Etiqueta institucional' }]
    globalThis.fetch = async (url, options) => {
      assert.equal(url, '/api/document-types')
      assert.equal(options.credentials, 'include')
      return Response.json({ documentTypes: catalog })
    }
    assert.deepEqual(await listDocumentTypes(), catalog)
    globalThis.fetch = async () => Response.json({ documentTypes: [{ value: 'OFICIO' }] })
    await assert.rejects(listDocumentTypes(), /catálogo de tipos documentales no válido/)
    globalThis.fetch = async () => { throw new TypeError('network unavailable') }
    await assert.rejects(listDocumentTypes(), /No se pudieron consultar los tipos documentales de Alfresco/)
  } finally {
    globalThis.fetch = realFetch
    await server.close()
  }
})
