import test from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { formatDocumentDate } from './documentFormat.js'
import { dispatchTrackingRows } from './dispatchTracking.js'

const unitId = '20000000-0000-4000-8000-000000000001'
const documents = [{ id: 'original', subject: 'Oficio recibido', receivedAt: '2026-11-25T12:00:00Z' }]
const records = [
  { documentId: 'original', createdAt: '2026-11-25T10:00:00Z', priority: 'Alta', persistence: 'alfresco',
    recipients: [{ id: 'a-current', userId: 'head', displayName: 'Jefatura de prueba', assignedAt: '2026-11-26T10:00:00Z', unitId,
      unit: { id: unitId, name: 'Unidad verificada' }, status: 'ASIGNADO' }] },
  { documentId: 'original', createdAt: '2026-11-24T10:00:00Z', persistence: 'alfresco',
    recipients: [{ id: 'a-previous', userId: 'head', unit: { id: unitId, name: 'Etiqueta provisional' }, status: 'ATENDIDO' }] },
]

test('tracking retains persisted assignment rows and only uses an explicit receipt timestamp', () => {
  const rows = dispatchTrackingRows([...records, { ...records[0], persistence: 'local' }], documents)
  assert.deepEqual(rows.map(({ id, unitName, active, receivedAt }) => ({ id, unitName, active, receivedAt })), [
    { id: 'a-current', unitName: 'Unidad verificada', active: true, receivedAt: documents[0].receivedAt },
    { id: 'a-previous', unitName: 'Unidad no registrada', active: false, receivedAt: documents[0].receivedAt },
  ])
  const noReceiptDate = dispatchTrackingRows(records, [{ id: 'original', subject: 'Oficio' }])
  assert.equal(noReceiptDate[0].receivedAt, null)
})

test('the Director tracking view has the compact requested columns and detail action', async () => {
  const server = await createServer({ root: fileURLToPath(new URL('../../', import.meta.url)), configFile: false,
    plugins: [react()], server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom', logLevel: 'silent',
    optimizeDeps: { noDiscovery: true, include: [] } })
  try {
    const { DirectorWorkspacePage } = await server.ssrLoadModule('/src/pages/DirectorWorkspacePage.jsx')
    const html = renderToStaticMarkup(createElement(DirectorWorkspacePage, { activePanel: 'seguimiento', title: 'Seguimiento',
      inbox: { documents }, allowAlfresco: true, dispatchRecords: records }))
    for (const label of ['Documento', 'Encargado', 'Fecha de llegada', 'Fecha de despacho', 'Plazo', 'Fecha limite', 'Detalle', 'Ver detalle']) {
      assert.ok(html.includes(label), `missing ${label}`)
    }
    assert.doesNotMatch(html, /Unidad asignada|Estado del encargo/)
    assert.ok(html.includes(formatDocumentDate(documents[0].receivedAt)))
    assert.doesNotMatch(html, /Calendario laboral provisional/)
    const { DispatchAssignmentDetails } = await server.ssrLoadModule('/src/components/DispatchTracking.jsx')
    const detail = renderToStaticMarkup(createElement(DispatchAssignmentDetails, { rows: dispatchTrackingRows(records, documents) }))
    assert.match(detail, /Encargos activos[\s\S]+Historial de encargos[\s\S]+Atendido/)
    assert.match(detail, /Prioridad del encargo/)
  } finally { await server.close() }
})
