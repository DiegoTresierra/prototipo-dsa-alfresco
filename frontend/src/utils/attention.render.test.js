import test from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { identityForDisplay } from './documentIdentity.js'
import { createDeadlineSnapshot } from '../../../backend/src/assignmentDeadline.js'
import { nodeToDocument } from './documentMapping.js'
import { assignmentRows, canDeriveAssignment } from './assignmentViews.js'

test('actual attention controls, emission permissions, original DTI identity and dispatch DSA are independently rendered', async () => {
  const server = await createServer({ root: fileURLToPath(new URL('../../', import.meta.url)), configFile: false,
    plugins: [react()], server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true, include: [] } })
  try {
    const { AttentionActions } = await server.ssrLoadModule('/src/components/AttentionActions.jsx')
    const { AssignmentDialog } = await server.ssrLoadModule('/src/components/AssignmentDialog.jsx')
    const { DocumentIdentitySummary } = await server.ssrLoadModule('/src/components/DocumentIdentitySummary.jsx')
    const { DeliveryDeadlineCells } = await server.ssrLoadModule('/src/components/DeliveryDeadlineCells.jsx')
    const { AssignmentsPage } = await server.ssrLoadModule('/src/pages/AssignmentsPage.jsx')
    const { DirectorPage } = await server.ssrLoadModule('/src/pages/DirectorPage.jsx')
    const render = (component, props) => renderToStaticMarkup(createElement(component, props))
    const active = { id: 'own', userId: 'head', functionalRole: 'jefe-unidad', status: 'ASIGNADO' }
    const modal = render(AssignmentDialog, {
      document: { id: 'original', documentNumber: 'OFICIO N° 0001-2026-DTI', attachmentName: 'original.pdf', subject: 'Asunto' },
      dispatch: { senderUserId: 'director', senderDependency: 'dsa', instruction: 'Revisar', priority: 'Alta' },
      assignment: active,
      now: Date.now(),
      respond: createElement(AttentionActions, { documentId: 'original', assignment: active, canAttend: true }),
    })
    assert.match(modal, /<dialog[^>]*assignment-dialog/)
    assert.match(modal, /OFICIO N° 0001-2026-DTI/)
    assert.match(modal, /aria-label="PDF original"/)
    assert.match(modal, /role="tab" aria-selected="true"[^>]*>[\s\S]*?<\/svg>Responder/)
    assert.match(modal, /aria-label="Cerrar vista"/)
    assert.match(modal, /role="tabpanel"[^>]+hidden="">.*derivación de este encargo no está disponible/)
    assert.match(modal, /Marcar como atendido/)
    const compact = render(AttentionActions, { documentId: 'original', assignment: active, canAttend: true, csrfToken: 'fixture', compact: true })
    assert.doesNotMatch(compact, /Marcar como atendido/)
    assert.match(compact, /Respuesta del documento/)
    assert.match(compact, /<textarea[^>]*required/)
    assert.doesNotMatch(compact, /<textarea[^>]*readonly/i)
    assert.match(compact, /<button[^>]*disabled[^>]*>Enviar a Dirección para revisión/)
    assert.match(compact, /Historial de respuestas/)
    const head = render(AttentionActions, { documentId: 'original', assignment: active, canAttend: true, canIssue: false })
    assert.ok(head.includes('Marcar como atendido'))
    const blocked = render(AttentionActions, { documentId: 'original', assignment: active,
      canReviewOwnAttention: true, canAttend: false, canIssue: false })
    assert.match(blocked, /<button[^>]+disabled[^>]*>Marcar como atendido/)
    assert.match(blocked, /El registro de atención está deshabilitado/)
    assert.doesNotMatch(render(AttentionActions, { documentId: 'original', assignment: active, canAttend: false }), /Marcar como atendido/)
    assert.ok(!head.includes('Responder con documento'))
    const director = render(AttentionActions, { documentId: 'original', assignment: { ...active, userId: 'director', functionalRole: 'direccion' }, canAttend: true, canIssue: true })
    assert.ok(director.includes('Responder con documento'))
    const attended = { ...active, status: 'ATENDIDO', attendedAt: '2026-11-17T12:00:00Z', attendedByUserId: 'head' }
    const history = render(AttentionActions, { documentId: 'original', assignment: attended, canAttend: true, canReviewOwnAttention: true })
    assert.ok(history.includes('ATENDIDO'))
    assert.ok(!history.includes('Marcar como atendido'))
    assert.ok(history.includes('Consultar respuestas relacionadas'))
    assert.equal(assignmentRows([{ recipients: [attended] }], 'head').length, 1)
    assert.equal(canDeriveAssignment(['especialista'], attended, 'head'), false)
    const identity = render(DocumentIdentitySummary, { identity: { originalDependency: 'DTI', createdByUserId: 'fixture_director_b' }, dispatch: { senderUserId: 'fixture_director_a', senderDependency: 'dsa' } })
    assert.ok(identity.includes('Dependencia de origen: DTI') && identity.includes('Información de emisión no disponible'))
    assert.ok(identity.includes('Despachado por:</b> fixture_director_a'))
    assert.ok(identity.includes('fixture_director_b'))
    const unknown = render(DocumentIdentitySummary, { identity: { createdByUserId: 'fixture_director_b', emittedFolderEvidence: ['DTI'] }, dispatch: { senderUserId: 'fixture_director_a', senderDependency: 'dsa' } })
    assert.ok(unknown.includes('Creado por: fixture_director_b'))
    assert.ok(unknown.includes('Información de emisión no disponible'))
    const legacy = nodeToDocument({ id: 'legacy', name: 'legacy.pdf',
      createdByUser: { id: 'creator-id', displayName: 'Repository Creator' },
      properties: { 'cm:author': 'Document Author', 'gd:remitente': 'Legacy Sender', 'gd:codigoDocumental': 'DSA-UNIT' } })
    const legacyView = render(DocumentIdentitySummary, { identity: identityForDisplay(legacy, { documentIdentity: { originalDependency: 'DSA' } }) })
    assert.ok(legacyView.includes('Creado por: Repository Creator'))
    assert.ok(legacyView.includes('Autor documental: Document Author'))
    assert.ok(legacyView.includes('Remitente registrado: Legacy Sender'))
    assert.ok(legacyView.includes('Dependencia de origen: DSA'))
    assert.ok(legacyView.includes('Sin registro de emisión oficial en Alfresco'))
    const official = nodeToDocument({ id: 'official', nodeType: 'cm:content', isFile: true,
      content: { mimeType: 'application/pdf' }, properties: {
        'gd:codigoDocumental': 'DTI-UNIT', 'gd:numero': '15', 'gd:cicloDocumental': 2026,
        'gd:identidadEmision': JSON.stringify({ version: 1, actorId: 'official-actor', requestKey: 'issue', payloadHash: 'a'.repeat(64) }),
      } })
    const officialView = render(DocumentIdentitySummary, { identity: official.documentIdentity })
    assert.ok(officialView.includes('Emisor oficial: official-actor'))
    assert.ok(officialView.includes('Dependencia emisora: DTI'))
    assert.ok(officialView.includes('Creado por: No disponible'))
    const incomplete = nodeToDocument({ id: 'incomplete', properties: { 'gd:identidadEmision': '{}' } })
    const incompleteView = render(DocumentIdentitySummary, { identity: incomplete.documentIdentity })
    assert.ok(incompleteView.includes('Metadatos de emisión pendientes de verificar'))
    assert.ok(!incompleteView.includes('Emisor oficial:'))
    assert.ok(unknown.includes('Ubicación verificada en Emitidos'))
    const deadlineSnapshot = createDeadlineSnapshot({ priority: 'Normal', startedAt: '2026-11-27T12:00:00.000Z',
      settings: { source: 'DEFAULT', values: [{ priority: 'NORMAL', value: 1, unit: 'DIAS' }] } })
    const store = { status: 'ASIGNADO', deadlineSnapshot }
    const renderDeadline = (assignment, day) => render(DeliveryDeadlineCells, { assignment, now: Date.parse(day) })
    assert.match(renderDeadline(store, '2026-11-29T20:00:00Z'), /A tiempo/)
    const lastDay = renderDeadline(store, '2026-11-30T20:00:00Z')
    assert.match(lastDay, /Último día/)
    assert.match(lastDay, /Calendario laboral provisional/)
    assert.match(lastDay, /datetime="2026-11-30"/i)
    assert.match(renderDeadline(store, '2026-12-01T06:00:00Z'), /Plazo vencido/)
    assert.match(renderDeadline({ status: 'ASIGNADO' }, '2026-12-01T06:00:00Z'), /Sin plazo verificable/)
    assert.match(renderDeadline({ ...store, status: 'ATENDIDO' }, '2026-12-01T06:00:00Z'), /Atendido/)

    const specialist = { ...attended, id: 'staff-encargo', userId: 'staff', functionalRole: 'especialista',
      displayName: 'Especialista de prueba', attendedByUserId: 'staff', attendedAt: '2026-11-18T12:00:00.000Z' }
    const headAssignment = { ...attended, displayName: 'Jefatura de prueba', attendedAt: '2026-11-17T12:00:00.000Z' }
    const dispatch = { documentId: 'original', persistence: 'alfresco', recipients: [headAssignment, specialist],
      instruction: 'Encargo atendido', senderUserId: 'director' }
    const documents = [{ id: 'original', subject: 'PDF original', attachmentName: 'original.pdf', status: 'POR_ATENDER' }]
    const renderDirector = (dispatchRecords) => render(DirectorPage, { title: 'Recibidos', allowAlfresco: true,
      inbox: { documents }, dispatchRecords })
    const pendingDirector = renderDirector([{ ...dispatch, recipients: [{ ...headAssignment, status: 'ASIGNADO' }, specialist] }])
    const refreshedDirector = renderDirector([dispatch])
    const marker = (html, user) => html.match(new RegExp(`data-user-id="${user}"[^>]+style="([^"]+)"`))?.[1]
    for (const user of ['head', 'staff']) {
      assert.ok(marker(refreshedDirector, user))
      assert.equal(marker(refreshedDirector, user), marker(pendingDirector, user))
    }
    assert.match(refreshedDirector, /Atendido<\/span> <strong>Jefatura de prueba<\/strong> <time dateTime="2026-11-17T12:00:00.000Z"/)
    assert.match(refreshedDirector, /Atendido<\/span> <strong>Especialista de prueba<\/strong> <time dateTime="2026-11-18T12:00:00.000Z"/)
    assert.match(refreshedDirector, /Estado del documento: Por atender/)
    assert.doesNotMatch(refreshedDirector, /Cierre de intervención registrado/)

    for (const assignment of [headAssignment, specialist]) {
      const records = [dispatch, { ...dispatch, instruction: 'Encargo pendiente',
        recipients: [{ ...assignment, id: 'pending-' + assignment.userId, status: 'ASIGNADO', attendedAt: undefined }] }]
      const html = render(AssignmentsPage, { title: 'Encargos', allowAlfresco: true, userId: assignment.userId,
        inbox: { documents, dispatchRecords: JSON.parse(JSON.stringify(records)) } })
      assert.match(html, /Encargo pendiente[\s\S]+document-table__row--attended[\s\S]+Encargo atendido/)
      assert.match(html, /class="assignment-state--attended">Atendido/)
      assert.match(html, /delivery-deadline--atendido[\s\S]+✓/)
    }
  } finally { await server.close() }
})
