import test from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { listInstitutionalEmitted } from '../../../backend/src/emittedDocuments.js'
import { emittedFixture } from '../../../backend/src/testFixtures/emitted.js'

test('actual HTTP mapping and React workspace render institutional historical originals with an empty browser cache', async () => {
  const server = await createServer({ root: fileURLToPath(new URL('../../', import.meta.url)), configFile: false,
    plugins: [react()], server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true, include: [] } })
  const realFetch = globalThis.fetch
  try {
    const f = emittedFixture()
    let snapshot = await listInstitutionalEmitted(f.settings, f.session('DTI'), f.fetch)
    let status = 200
    globalThis.fetch = async (url, options) => {
      assert.equal(url, '/api/documents/emitted')
      assert.equal(options.credentials, 'include')
      return new Response(JSON.stringify(snapshot), { status, headers: { 'Content-Type': 'application/json' } })
    }
    const { getEmittedDocuments } = await server.ssrLoadModule('/src/api/alfresco.js')
    const { DirectorWorkspacePage } = await server.ssrLoadModule('/src/pages/DirectorWorkspacePage.jsx')
    const { MyDocuments } = await server.ssrLoadModule('/src/components/MyDocuments.jsx')
    const props = { activePanel: 'documentos-enviados', title: 'Emitidos', office: { userId: 'fixture_director_b', office: 'DTI' },
      allowAlfresco: true, alfrescoDocuments: [], inbox: { documents: [] } }
    const render = (inbox, extra = {}) => renderToStaticMarkup(createElement(DirectorWorkspacePage, { ...props, ...extra, emittedInbox: { ...inbox, refresh() {} } }))
    const inbox = await getEmittedDocuments()
    const html = render(inbox)
    for (const id of ['dti-original', 'dti-legacy', 'dti-unit']) assert.ok(html.includes(id))
    assert.ok(!html.includes('dsa-original'))
    assert.ok(html.includes('admin'))
    assert.ok(html.includes('fixture_distribution'))
    assert.ok(html.includes('Actualizar bandeja'))
    assert.ok(html.includes('Registro en Alfresco'))
    assert.ok(!html.includes('Fecha de envío'))
    assert.ok(html.includes('PDF registrado sin contenido'))
    assert.ok(!html.includes('fixture_director_a'), 'dispatcher is not substituted for creator')
    snapshot = { ...snapshot, documents: snapshot.documents.map(node => node.id === 'dti-original'
      ? { ...node, closedInterventions: [{ dependency: 'dsa', at: '2026-12-13T15:00:00.000Z' }] } : node) }
    const afterClosure = render(await getEmittedDocuments())
    assert.match(afterClosure, /Cierre de intervención registrado en DSA <time dateTime="2026-12-13T15:00:00.000Z"/)
    assert.doesNotMatch(afterClosure, /Cierre global/)
    const renderMine = (ownInbox, extra = {}) => renderToStaticMarkup(createElement(MyDocuments, {
      inbox: ownInbox, userId: props.office.userId, allowAlfresco: true, ...extra,
    }))
    const mine = renderMine(inbox)
    assert.match(mine, /<h1[^>]*>Mis documentos<\/h1>/)
    assert.match(mine, /<th scope="col">Documento<\/th><th scope="col">Destinatario<\/th><th scope="col">Registro<\/th><th scope="col">Prioridad<\/th><th scope="col">Estado<\/th><th scope="col">Detalle<\/th>/)
    assert.match(mine, /aria-label="Ver detalle: /)
    assert.ok(!mine.includes('dti-legacy'))
    assert.ok(!mine.includes('dti-unit'))
    const own = inbox.documents.find(document => document.id === 'dti-original')
    const official = renderMine({ documents: [{ ...own, documentNumber: 'OFICIO N° 0001-2026-DTI', status: 'POR_ATENDER', priority: 'Alta' }] })
    assert.match(official, /OFICIO N° 0001-2026-DTI/)
    assert.match(official, /inbox-priority--high[^>]*>Alta/)
    assert.match(official, /status-label[^>]*>Por atender/)
    const detail = renderMine(inbox, { openDocumentId: own.id })
    assert.match(detail, /<dialog[^>]*my-document-dialog/)
    assert.equal(detail.match(/<dialog\b/g).length, 1)
    const unaddressed = { ...own, recipientDependencyId: '', recipientName: '' }
    const linkProps = { openDocumentId: own.id, showClosure: true, canLinkExisting: true }
    assert.match(renderMine({ documents: [unaddressed] }, linkProps), /Elegir antecedente/)
    assert.doesNotMatch(renderMine({ documents: [{ ...own, recipientName: 'Unidad' }] }, linkProps), /Elegir antecedente/)
    assert.match(detail, /Detalle del documento/)
    assert.match(detail, /Cerrar detalle/)
    assert.match(detail, /Ver PDF/)
    assert.match(detail, /role="tab"[^>]*aria-selected="true"[^>]*>Información/)
    assert.match(detail, /role="tab"[^>]*>Respuestas/)
    assert.match(detail, /role="tab"[^>]*>Recorrido/)
    assert.match(detail, /<summary>Información técnica<\/summary>/)
    assert.match(detail, /<dt>Archivo<\/dt>/)
    assert.doesNotMatch(detail, /class="document-preview"|Gestión de cierre|Vincular documento oficial/)
    assert.match(renderMine(inbox, { openDocumentId: own.id, showClosure: true, canLinkExisting: true }), /Gestión de cierre/)
    assert.match(renderMine(inbox, { allowAlfresco: false }), /permiso de lectura/)
    assert.doesNotMatch(renderMine(inbox, { openDocumentId: own.id, userId: 'otro-usuario' }), /<dialog/)
    const emptyDSA = render({ documents: [], loading: false, error: '' }, { office: { userId: 'fixture_director_a' }, inbox: { documents: inbox.documents } })
    assert.ok(!emptyDSA.includes('dti-original'))
    assert.ok(emptyDSA.includes('No hay documentos emitidos'))
    assert.ok(render({ documents: [], error: 'ACL failed' }).includes('ACL failed'))
    snapshot = { ...snapshot, documentErrors: [{ documentId: 'denied', status: 403 }] }
    assert.ok(render(await getEmittedDocuments()).includes('La lista es parcial'))
    status = 403
    await assert.rejects(getEmittedDocuments(), /autorización/)
  } finally { globalThis.fetch = realFetch; await server.close() }
})
