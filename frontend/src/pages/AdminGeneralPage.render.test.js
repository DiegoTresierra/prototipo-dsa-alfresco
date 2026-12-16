import test from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'

test('Admin General home renders real-data indicators and quick links without development diagnostics', async () => {
  const server = await createServer({ root: fileURLToPath(new URL('../../', import.meta.url)), configFile: false,
    plugins: [react()], server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom', logLevel: 'silent',
    optimizeDeps: { noDiscovery: true, include: [] } })
  try {
    const { AdminGeneralPage } = await server.ssrLoadModule('/src/pages/AdminGeneralPage.jsx')
    const html = renderToStaticMarkup(createElement(AdminGeneralPage, {
      session: { user: { name: 'Administradora UAC' }, alfresco: { id: 'Admin_ALF' }, csrfToken: 'fixture' },
      onLogout: () => {},
    }))
    for (const text of ['Administración general', 'Hola, Administradora UAC', 'Oficinas registradas', 'Usuarios registrados',
      'Oficinas activas', 'Oficinas sin Director', 'Accesos rápidos', 'Crear oficina', 'Crear usuario', 'Ver historial',
      'Actividad administrativa reciente', 'No disponible']) assert.ok(html.includes(text), `missing ${text}`)
    for (const text of ['Gestiona el directorio institucional del sistema documental', 'Acceso administrativo verificado',
      'Permiso efectivo de Alfresco', 'Lease del piloto', 'Lecturas de oficinas', 'Verificar auditoría y recuperar lease']) {
      assert.equal(html.includes(text), false, `development detail remained on home: ${text}`)
    }
  } finally { await server.close() }
})
