import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'

test('audit view renders grouped rows, the six requested columns, and accessible detail actions', async () => {
  const server = await createServer({ root: fileURLToPath(new URL('../../', import.meta.url)), configFile: false,
    plugins: [react()], server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom', logLevel: 'silent',
    optimizeDeps: { noDiscovery: true, include: [] } })
  try {
    const { AdminGeneralAudit } = await server.ssrLoadModule('/src/pages/AdminGeneralAudit.jsx')
    const events = [
      { id: 'start', properties: { 'gdo:accionAdministrativa': 'CREAR_OFICINA:INICIADA', 'gdo:usuarioResponsable': 'Admin_ALF',
        'gdo:oficinaAfectada': 'DSA', 'gdo:fechaOperacion': '2026-12-11T15:26:01.902+0000',
        'gdo:resultadoOperacion': 'INICIADA', 'gdo:detalleOperacion': JSON.stringify({ operationId: 'op-1', phase: 'INICIADA' }) } },
      { id: 'done', properties: { 'gdo:accionAdministrativa': 'CREAR_OFICINA:COMPLETADA', 'gdo:usuarioResponsable': 'Admin_ALF',
        'gdo:oficinaAfectada': 'DSA', 'gdo:fechaOperacion': '2026-12-11T15:26:04.902+0000',
        'gdo:resultadoOperacion': 'COMPLETADA', 'gdo:detalleOperacion': JSON.stringify({ operationId: 'op-1', phase: 'COMPLETADA' }) } },
    ]
    const html = renderToStaticMarkup(createElement(AdminGeneralAudit, { events, offices: [{ codigoOficina: 'DSA', nombreOficina: 'Servicios Académicos' }],
      users: [{ id: 'Admin_ALF', displayName: 'Admin UAC' }], available: true }))
    for (const text of ['Fecha', 'Operación', 'Responsable', 'Oficina', 'Resultado', 'Detalle', 'Creación de oficina',
      'Admin UAC', 'Servicios Académicos', 'Completada', 'Ver detalle', 'Buscar operación, responsable u oficina']) {
      assert.ok(html.includes(text), `missing audit view content: ${text}`)
    }
    assert.equal((html.match(/<tr>/g) || []).length, 2, 'one grouped data row plus the table header')
  } finally { await server.close() }
})

test('audit detail renders timeline, observations and safe before/after values in a native dialog', async () => {
  const server = await createServer({ root: fileURLToPath(new URL('../../', import.meta.url)), configFile: false,
    plugins: [react()], server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom', logLevel: 'silent',
    optimizeDeps: { noDiscovery: true, include: [] } })
  try {
    const { AdminAuditOperationDetail } = await server.ssrLoadModule('/src/pages/AdminGeneralAudit.jsx')
    const operation = {
      operation: 'Edición de oficina', result: 'observations', actor: 'Admin UAC', office: 'Dirección DSA', affectedUsers: [],
      startAt: Date.parse('2026-12-11T15:26:01Z'), endAt: null,
      stages: [{ id: 'one', name: 'Operación incompleta', phase: 'PARCIAL', timestamp: Date.parse('2026-12-11T15:26:01Z'),
        observation: 'La operación quedó incompleta. Revisa el estado actual en Alfresco antes de reintentar.', eventResult: 'REVISION_REQUERIDA' }],
      observations: [{ phase: 'PARCIAL', message: 'La operación quedó incompleta.' }],
      changes: [{ label: 'Nombre de oficina', before: 'Nombre anterior', after: 'Nombre nuevo' }],
    }
    const html = renderToStaticMarkup(createElement('dialog', { 'aria-labelledby': 'admin-audit-detail-title' },
      createElement(AdminAuditOperationDetail, { operation, onClose: () => {} })))
    for (const text of ['Proceso de la operación', 'Observaciones', 'Valores anteriores y nuevos', 'Anterior', 'Nuevo', 'Nombre anterior', 'Nombre nuevo',
      'Operación incompleta', 'Cerrar detalle']) {
      assert.ok(html.includes(text), `missing audit detail content: ${text}`)
    }
    assert.equal(html.includes('Finalización'), false)
  } finally { await server.close() }
})
