// Real compiled React app in Edge; API fixtures only. Never contacts Alfresco.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dist = path.join(root, 'dist')
const artifacts = path.join(root, 'artifacts', 'dispatch-read')
const edge = process.env.DISPATCH_TEST_EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
assert.ok(fs.existsSync(edge), 'Edge executable required (or set DISPATCH_TEST_EDGE_PATH)')
assert.ok(fs.existsSync(path.join(dist, 'index.html')), 'Run npm run build first')
fs.mkdirSync(artifacts, { recursive: true })
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-browser-'))
const id = '11111111-2222-4333-8444-2a29efcb482b'
const firstUnit = { id: '20000000-0000-4000-8000-000000000001', name: 'Unidad de origen', code: 'DSA-01', dependency: 'dsa' }
const targetUnit = { id: '20000000-0000-4000-8000-000000000002', name: 'Unidad de destino verificada', code: 'DSA-02', dependency: 'dsa' }
const hierarchyRevision = 'a'.repeat(64)
const people = [
  { id: 'fixture_head_a', displayName: 'fixture_head_a', functionalRole: 'jefe-unidad', dependency: 'dsa', unit: firstUnit },
  { id: 'fixture_head_b', displayName: 'fixture_head_b', functionalRole: 'jefe-unidad', dependency: 'dsa', unit: targetUnit },
  { id: 'specialist.fixture.1@example.invalid', displayName: 'Especialista DSA', functionalRole: 'especialista', dependency: 'dsa', unit: targetUnit },
]
const node = { id, name: 'oficio-prueba.pdf', isFile: true, nodeType: 'cm:content', parentId: 'dsa-attention',
  content: { mimeType: 'application/pdf', sizeInBytes: 500 }, aspectNames: ['gd:tramite'],
  createdAt: '2026-11-17T12:00:00Z', createdByUser: { id: 'fixture_director_b', displayName: 'Dirección DTI' },
  properties: { 'cm:title': 'Documento de prueba: responsabilidades equivalentes', 'gd:dependenciaOrigen': 'DTI', 'cm:author': 'Home' } }
const record = (key, recipients) => ({ id: key, documentId: id, senderUserId: 'fixture_director_a', senderRole: 'direccion', senderDependency: 'dsa',
  requestKey: key, originAssignmentId: null, instruction: 'Instrucción de prueba local', priority: 'Normal', createdAt: node.createdAt,
  status: 'ASIGNADO', recipients: recipients.map((person) => ({ ...person, id: `${key}:${person.id}`, userId: person.id, documentId: id,
    dispatchId: key, status: 'ASIGNADO', createdAt: node.createdAt })) })
// Same response shape and active recipient observed by GET in DEV; content is synthetic.
const records = [record('initial-fixture', [people[0]])]
records[0].createdAt = '2026-11-16T12:00:00Z'
records[0].recipients[0].assignedAt = node.createdAt
records[0].recipients[0].deadlineSnapshot = { priority: 'NORMAL', value: 1, unit: 'DIAS',
  startedAt: node.createdAt, configRevision: null, configSource: 'DEFAULT',
  method: 'LIMA_BUSINESS_DAYS_V1', dueDate: '2026-11-18', calendar: 'PROVISIONAL' }
const counters = { assignments: 0, directory: 0, children: 0, closureInbox: 0, mockDispatches: 0, mockAttentions: 0, officialRequests: 0, officialCreated: 0, emitted: 0 }
let workloadCoverage = 'PARTIAL'
let officialDraftFixture, formalizations = 0
const attentionReceipts = new Map()
let reconciliationMode = 403
let proposalWrites = false, proposalAttempt, proposalDecisionPosts = 0, proposalConfirmed = false
const directAck = process.env.DISPATCH_BROWSER_ACK_MODE === 'direct'
let rejectedKey
let attemptedPayload
let officialFixture
let closureEnabled = false, closureClosed = false, closurePosts = 0
let preparedClosure = null, closureReconciliations = 0
let hierarchyConfigurationMissing = false
const session = { authenticated: true, dispatchWritesEnabled: true, officialWritesEnabled: true, distributionDependencies: ['DTI'], authorizationStatus: 'active', roleId: 'director-dsa', functionalRole: 'direccion', dependency: 'DSA',
  alfresco: { id: 'fixture_director_a', displayName: 'Dirección DSA' }, user: { id: 'fixture_director_a', name: 'Dirección DSA' },
  capabilities: ['documents:read', 'documents:write'], dispatchRecipientRoles: ['jefe-unidad', 'especialista'], csrfToken: 'local-fixture-only',
  canReviewOwnAttention: true, canAttendAssignments: true, canIssueInstitutionalResponse: true, canLinkOfficialResponse: true }
const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost')
  const json = (body, status = 200) => { response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); response.end(JSON.stringify(body)) }
  if (url.pathname.startsWith('/api/')) {
    if (url.pathname === '/api/hierarchy') {
      assert.equal(request.method, 'GET', 'hierarchy browser regression cannot perform administrative writes')
      if (hierarchyConfigurationMissing) return json({ error: 'HIERARCHY_ALFRESCO_CONFIGURATION_REQUIRED',
        missingConfiguration: ['ALFRESCO_HIERARCHY_STORAGE', 'ALFRESCO_HIERARCHY_SERVICE_USERNAME', 'ALFRESCO_HIERARCHY_CONTAINER_NODE_ID'] }, 503)
      return json({ dependency: 'dsa', director: { id: 'direction-fixture', displayName: 'Dirección de ensayo' },
        revision: 'a'.repeat(64), capabilities: {
          createUnits: false, editUnits: false, assignHeads: false, changeHeads: false,
          assignSpecialists: false, reassignSpecialists: false,
        },
        pendingHeadChanges: [], pendingSpecialistReassignments: [],
        units: [
          { id: 'unit-fixture', name: 'Unidad de ensayo', code: 'TEST', dependency: 'dsa', status: 'ACTIVA' },
          { id: 'unit-without-head', name: 'Unidad sin jefatura', code: 'TEST2', dependency: 'dsa', status: 'ACTIVA' },
        ],
        recipients: [{ id: 'head-fixture', displayName: 'Jefatura de ensayo', functionalRole: 'jefe-unidad', dependency: 'dsa' },
          { id: 'staff-fixture', displayName: 'Especialista de ensayo', functionalRole: 'especialista', dependency: 'dsa' }],
        assignments: [{ laneId: 'jefes', userId: 'head-fixture', unitId: 'unit-fixture', dependency: 'dsa' },
          { laneId: 'especialistas', userId: 'staff-fixture', unitId: 'unit-fixture', unitHeadUserId: 'head-fixture', dependency: 'dsa' }],
      })
    }
    if (url.pathname === '/api/hierarchy/audit') return json({ events: [], pagination: { totalItems: 0, totalPages: 0, hasMoreItems: false } })
    if (['/api/documents/closure', '/api/documents/closure/reconcile'].includes(url.pathname)) {
      if (request.method === 'GET' && !url.searchParams.has('documentId')) {
        counters.closureInbox++
        const row = (documentId, compliance, reasons, category) => ({ ...node, id: documentId, closure: {
          key: `${documentId}:dsa`, dependency: 'dsa', responsibleUserIds: ['head-fixture'], compliance, category,
          closed: documentId === id && closureClosed, writesEnabled: false, canClose: false,
          ...(documentId === id && closureClosed ? { closedAt: '2026-11-23T15:00:00Z', closedBy: 'direction-fixture', closureProcessId: 'closure-fixture',
            closureReceipt: { schemaVersion: 2, executionMode: 'ALFRESCO', documentId, dependency: 'dsa' } } : {}),
          evaluation: { documentId, scope: { dependency: 'dsa' }, blockingReasons: reasons, summary: { pending: compliance === 'BLOCKED' ? 1 : 0, attended: 2 } } } })
        return json({ source: 'alfresco', semantics: 'dependency-closure-interventions', dependency: 'dsa', complete: true,
          counts: { APTAS: closureClosed ? 0 : 1, PENDIENTES: 2, CERRADAS: closureClosed ? 1 : 0 }, documentErrors: [], documents: [
            row(id, 'MET', [], closureClosed ? 'CERRADAS' : 'APTAS'),
            row('00000000-0000-4000-8000-000000000071', 'BLOCKED', ['OBLIGATIONS_PENDING'], 'PENDIENTES'),
            row('00000000-0000-4000-8000-000000000072', 'INDETERMINATE', ['EVIDENCE_INCOMPLETE'], 'PENDIENTES'),
          ] })
      }
      if (request.method === 'POST') {
        let raw = ''; for await (const chunk of request) raw += chunk
        const input = JSON.parse(raw)
        assert.equal(request.headers['x-csrf-token'], session.csrfToken)
        assert.deepEqual(Object.keys(input).sort(), ['documentId', 'expectedEnvelopeRevision', 'reason', 'requestKey'])
        if (!closureEnabled) return json({ error: 'CLOSURE_WRITES_DISABLED' }, 503)
        if (url.pathname.endsWith('/reconcile')) {
          assert.deepEqual(input, preparedClosure)
          closureReconciliations++
          closureClosed = true
          preparedClosure = null
          return json({ process: { documentId: id, executionMode: 'ALFRESCO', state: 'CERRADA' } })
        }
        assert.equal(closurePosts, 0)
        closurePosts++
        preparedClosure = input
        return json({ error: 'CLOSURE_RESULT_UNCERTAIN' }, 502)
      }
      return json({ evaluation: { documentId: id, envelopeRevision: 10, preliminaryCompliance: 'MET', blockingReasons: [], knowledgeSummary: { exclusivelyKnowledge: false } },
        writesEnabled: closureEnabled, closed: closureClosed, canClose: closureEnabled && !closureClosed && !preparedClosure,
        pendingOperation: preparedClosure ? { requestKey: preparedClosure.requestKey, reason: preparedClosure.reason,
          expectedEnvelopeRevision: preparedClosure.expectedEnvelopeRevision } : null })
    }
    if (url.pathname === '/api/auth/me') return json({ ...session, institutionalDocumentCode: session.functionalRole === 'direccion' ? session.dependency : '', unitVerified: false })
    if (url.pathname === '/api/auth/status') return json({ basicAuthEnabled: true })
    if (url.pathname === '/api/documents/official-drafts' && request.method === 'GET') {
      return json({ persistence: 'alfresco', canCreate: true, drafts: officialDraftFixture ? [officialDraftFixture] : [] })
    }
    if (url.pathname === '/api/documents/official-drafts' && request.method === 'POST') {
      assert.equal(request.headers['x-csrf-token'], session.csrfToken)
      assert.match(request.headers['x-draft-request-key'], /^[a-f0-9-]{36}$/i)
      const chunks = []
      for await (const bytes of request) chunks.push(bytes)
      const form = await new Response(Buffer.concat(chunks), { headers: { 'content-type': request.headers['content-type'] } }).formData()
      assert.equal(form.get('gd:numero'), null)
      assert.equal(form.get('filedata').type, 'application/pdf')
      officialDraftFixture = { id: 'draft-browser-fixture', title: form.get('cm:title'), versionId: '1.0', status: 'DRAFT', canEdit: true, canFormalize: true }
      return json({ persistence: 'alfresco', draft: officialDraftFixture }, 201)
    }
    if (url.pathname === '/api/documents/official-drafts/version') {
      assert.equal(request.headers['x-csrf-token'], session.csrfToken)
      assert.equal(request.headers['x-draft-id'], officialDraftFixture.id)
      assert.equal(request.headers['x-draft-version'], '1.0')
      for await (const chunk of request) assert.ok(chunk.length)
      officialDraftFixture = { ...officialDraftFixture, versionId: '1.1' }
      return json({ persistence: 'alfresco', draft: officialDraftFixture })
    }
    if (url.pathname === '/api/documents/official-drafts/formalize') {
      assert.equal(request.headers['x-csrf-token'], session.csrfToken)
      const chunks = []
      for await (const bytes of request) chunks.push(bytes)
      const intent = JSON.parse(Buffer.concat(chunks).toString())
      assert.equal(intent.documentId, officialDraftFixture.id)
      assert.equal(intent.expectedVersionId, officialDraftFixture.versionId)
      assert.equal(intent.documentPeriod, '2026 - II')
      formalizations++
      officialDraftFixture = { ...officialDraftFixture, status: 'NUMBERED' }
      return json({ officialEmission: true, emittedEntry: { id: officialDraftFixture.id } })
    }
    if (url.pathname === '/api/documents/emitted') {
      counters.emitted++
      const dependency = session.dependency
      const documents = dependency === 'DTI' ? [{ ...node, parentId: 'dti-emitted',
        emittedOrigin: { dependency: 'DTI', evidence: 'gd:dependenciaOrigen', declared: true } }] : []
      return json({ source: 'alfresco', semantics: 'institutional-originals', dependency,
        folderId: dependency.toLowerCase() + '-emitted', documents, documentErrors: [], assignmentErrors: [],
        dispatchRecords: dependency === 'DTI' ? records.map(record => ({ ...record, persistence: 'alfresco' })) : [] })
    }
    if (url.pathname === '/api/documents/official-emissions' && request.method === 'POST') {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      const form = await new Response(Buffer.concat(chunks), { headers: { 'Content-Type': request.headers['content-type'] } }).formData()
      assert.equal(form.has('gd:numero'), false)
      assert.equal(form.has('documentCode'), false)
      const signature = JSON.stringify([form.get('title'), form.get('description'), form.get('priority'), await form.get('filedata').text()])
      counters.officialRequests++
      if (!officialFixture) {
        officialFixture = { requestKey: form.get('requestKey'), signature }
        counters.officialCreated++
        return json({ error: 'NUMBERING_RESULT_UNCERTAIN', uncertain: true }, 502)
      }
      assert.equal(form.get('requestKey'), officialFixture.requestKey, 'uncertain browser retry preserves original key')
      assert.equal(signature, officialFixture.signature)
      const entry = { ...node, id: 'official-response', parentId: 'dsa-emitted', createdByUser: { id: 'fixture_director_a' },
        properties: { 'cm:title': form.get('title'), 'gd:numero': '1', 'gd:codigoDocumental': 'DSA', 'gd:cicloDocumental': 2026 } }
      return json({ officialEmission: true, emittedEntry: entry, receivedEntry: entry }, 201)
    }
    if (url.pathname === '/api/documents/assignments/response' && request.method === 'POST') return json({ persistence: 'alfresco', documentId: id, response: { documentId: 'official-response' } })
    if (url.pathname === '/api/directory/office-inboxes') return json({ folders: { porAtender: 'dsa-attention', porConocimiento: 'dsa-knowledge' } })
    if (url.pathname === '/api/directory/dispatch-recipients') {
      counters.directory++
      const requiresUnit = session.functionalRole === 'direccion' && session.dependency === 'DSA'
      return json({ recipients: people, allowedRecipientRoles: session.dispatchRecipientRoles,
        ...(requiresUnit ? { requiresUnit, hierarchyRevision, blockedUnitCount: 1, units: [
          { ...firstUnit, head: people[0], specialists: [] },
          { ...targetUnit, head: people[1], specialists: [people[2]] },
        ] } : {}),
      })
    }
    if (url.pathname === '/api/documents/workload') {
      assert.equal(request.method, 'GET')
      if (session.functionalRole !== 'direccion') return json({ error: 'WORKLOAD_DIRECTION_REQUIRED' }, 403)
      const assignments = records.flatMap(r => r.recipients.map(a => ({
        id: a.id, userId: a.userId, userName: a.displayName, responsibleStatus: 'CURRENT', priority: r.priority,
        assignedAt: a.assignedAt || a.createdAt, status: a.status, recordedUnit: a.unit, deadlineSnapshot: a.deadlineSnapshot ?? null,
        document: { id, title: 'Oficio visible de prueba', name: node.name, mimeType: 'application/pdf', status: null },
      })))
      assignments.push({ ...assignments[0], id: 'former-assignment', userId: 'former', userName: 'Responsable anterior',
        deadlineSnapshot: null, responsibleStatus: 'NOT_CURRENT' })
      const receivedDocuments = { available: true, scope: 'POR_ATENDER', counts: { UNASSIGNED: 1, ACTIVE: 1, UNVERIFIABLE: 1, HISTORY: 1, CLOSED: 1 },
        items: [{ document: { id: 'fixture-unassigned', title: 'Recepción pendiente de prueba', name: node.name, mimeType: 'application/pdf' }, assignmentStatus: 'UNASSIGNED', receivedAt: null },
          { document: { id: 'fixture-unknown', title: 'Recepción no verificable' }, assignmentStatus: 'UNVERIFIABLE', receivedAt: null }] }
      return json({ source: 'alfresco', dependency: 'dsa', receivedDocuments, coverage: { status: workloadCoverage, pagesRead: 2, foldersCompleted: 1, foldersConfigured: 2 },
        people: [...people.map(person => ({ id: person.id, name: person.displayName, role: person.functionalRole, unit: person.unit })),
          { id: 'unassigned', name: 'Cuenta sin unidad', role: 'especialista', unit: null }], assignments })
    }
    if (url.pathname === '/api/documents/dispatches' && url.searchParams.has('requestKey')) {
      assert.equal(request.method, 'GET')
      assert.equal(url.searchParams.get('requestKey'), attemptedPayload.requestKey)
      if (reconciliationMode === 403) return json({ error: 'DOCUMENT_READ_NOT_ALLOWED' }, 403)
      if (reconciliationMode === 202) return json({ outcome: 'INDETERMINATE' })
      return json({ outcome: 'CONFIRMED', dispatch: records.at(-1), persistence: 'alfresco' })
    }
    if (url.pathname === '/api/documents/dispatches') {
      counters.assignments++
      return json({ persistence: 'alfresco', dispatches: session.functionalRole === 'direccion' ? records : records.filter((record) => record.recipients.some((assignment) => assignment.userId === session.alfresco.id)),
        sentDispatches: records.filter((record) => record.senderUserId === session.alfresco.id), documents: [node], documentErrors: [] })
    }
    if (url.pathname.endsWith('/children')) {
      counters.children++
      return json({ list: { entries: url.pathname.includes('dsa-attention') ? [{ entry: node }] : [], pagination: { hasMoreItems: false } } })
    }
    if (url.pathname.endsWith('/content')) { response.writeHead(200, { 'Content-Type': 'application/pdf' }); return response.end('%PDF-1.7\n%local browser fixture') }
    if (url.pathname === '/api/documents/proposal-reviews') {
      assert.equal(request.method, 'GET')
      return json({ persistence: 'alfresco', partial: true, reviews: [{ documentId: id, name: 'Propuesta dirigida a revisión' }] })
    }
    if (proposalWrites && url.pathname === '/api/documents/response-proposals') {
      return json({ persistence: 'alfresco', writesEnabled: true, proposals: [{
        processId: 'mock-process', status: 'AVAILABLE', title: 'Propuesta verificada', versionId: '1.0', versions: ['1.0'],
        state: proposalConfirmed ? 'APROBADA' : 'EN_REVISION_DIRECCION', revision: proposalConfirmed ? 5 : 4,
        actions: proposalConfirmed ? [] : ['RETURN', 'APPROVE'], ...(proposalConfirmed ? { approval: { versionId: '1.0' } } : {}),
      }] })
    }
    if (url.pathname.startsWith('/api/documents/response-proposals/decisions')) {
      assert.equal(request.method, 'POST')
      assert.equal(request.headers['x-csrf-token'], 'local-fixture-only')
      let raw = ''
      for await (const bytes of request) raw += bytes
      const input = JSON.parse(raw)
      if (!url.pathname.endsWith('reconcile')) {
        proposalDecisionPosts++
        assert.equal(input.action, 'APPROVE')
        assert.equal(input.expectedRevision, 4)
        assert.equal(input.expectedVersionId, '1.0')
        assert.match(input.requestKey, /^[0-9a-f-]{36}$/i)
        proposalAttempt = input
        proposalConfirmed = true
        return json({ error: 'REVIEW_RESULT_UNCERTAIN' }, 502)
      }
      assert.deepEqual(input, proposalAttempt)
      return json({ persistence: 'alfresco', process: { processId: 'mock-process', state: 'APROBADA', revision: 5, versionId: '1.0' } })
    }
    if (url.pathname === '/api/documents/response-proposals') return json({ persistence: 'alfresco', writesEnabled: false, proposals: [
      { processId: 'mock-process', status: 'AVAILABLE', title: 'Propuesta verificada', state: 'BORRADOR', revision: 1, versions: ['1.0'] },
      { status: 'INACCESSIBLE' }, { status: 'INVALID_VERSION' },
    ] })
    if (url.pathname === '/api/documents/proposal-version-content') { response.writeHead(200, { 'Content-Type': 'application/pdf' }); return response.end('%PDF-1.7\n%verified proposal fixture') }
    if (url.pathname === '/api/documents/response-candidates') return json({ documents: [] })
    if (url.pathname === '/api/documents/assignment-responses') return json({ responses: [], summary: { attended: counters.mockAttentions, pending: 3 - counters.mockAttentions, readyForClosureReview: false, formalClosureAllowed: false } })
    if (url.pathname === '/api/documents/assignments/attend' && request.method === 'POST') {
      let body = ''
      for await (const chunk of request) body += chunk
      const input = JSON.parse(body)
      const dispatch = records.find((record) => record.recipients.some((entry) => entry.id === input.assignmentId))
      const assignment = dispatch?.recipients.find((entry) => entry.id === input.assignmentId)
      if (!assignment || assignment.userId !== session.alfresco.id) return json({ error: 'ATTENTION_ASSIGNMENT_NOT_OWNED' }, 403)
      assignment.status = 'ATENDIDO'; assignment.attendedByUserId = assignment.userId; assignment.attendedAt = new Date().toISOString()
      counters.mockAttentions++
      const receipt = { dispatch, assignment, persistence: 'alfresco' }
      attentionReceipts.set(input.requestKey, { input, receipt })
      if (session.functionalRole === 'especialista') return json({ error: 'DISPATCH_WRITE_OUTCOME_UNKNOWN' }, 502)
      return json(receipt)
    }
    if (url.pathname === '/api/documents/assignments/attend' && request.method === 'GET') {
      const record = attentionReceipts.get(url.searchParams.get('requestKey'))
      if (!record) return json({ persistence: 'alfresco', outcome: 'INDETERMINATE' })
      assert.equal(url.searchParams.get('documentId'), record.input.documentId)
      assert.equal(url.searchParams.get('assignmentId'), record.input.assignmentId)
      assert.equal(record.receipt.assignment.userId, session.alfresco.id)
      return json({ ...record.receipt, outcome: 'CONFIRMED' })
    }
    if (url.pathname === '/api/documents/dispatch' && request.method === 'POST') {
      let body = ''
      for await (const chunk of request) body += chunk
      const input = JSON.parse(body)
      const created = record(input.requestKey, people.filter((person) => input.recipientUserIds.includes(person.id)))
      assert.equal(input.documentId, id)
      assert.equal(input.unitId, targetUnit.id)
      assert.equal(input.hierarchyRevision, hierarchyRevision)
      assert.deepEqual(input.recipientUserIds, [people[1].id, people[2].id])
      created.unitId = input.unitId
      for (const recipient of created.recipients) recipient.unitId = input.unitId
      if (!rejectedKey) {
        rejectedKey = input.requestKey
        return json({ outcome: 'REJECTED_BEFORE_WRITE', requestKey: rejectedKey, error: 'INVALID_DISPATCH_REQUEST' }, 400)
      }
      assert.notEqual(input.requestKey, rejectedKey, 'a corrected payload requires a fresh key')
      assert.equal(attemptedPayload, undefined, 'an unresolved intent must never post twice')
      attemptedPayload = input
      created.instruction = input.instruction
      created.priority = input.priority
      records.push(created)
      counters.mockDispatches++
      return directAck ? json({ persistence: 'alfresco', dispatch: created }, 201) : json({ error: 'UPSTREAM_TIMEOUT' }, 502)
    }
    return json({ error: 'UNEXPECTED_LOCAL_TEST_ROUTE' }, 404)
  }
  let local = decodeURIComponent(url.pathname).replace(/^\/prototipo-dsa-alfresco\/?/, '') || 'index.html'
  local = path.resolve(dist, local)
  if (!local.startsWith(dist + path.sep) || !fs.existsSync(local)) { response.writeHead(404); return response.end() }
  response.writeHead(200, { 'Content-Type': local.endsWith('.js') ? 'text/javascript' : local.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8' })
  fs.createReadStream(local).pipe(response)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}`
const browser = spawn(edge, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' })
let spawnError
browser.on('error', (error) => { spawnError = error })
let socket
const pending = new Map()
let sequence = 0
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(operation, description) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (spawnError) throw spawnError
    const result = await operation()
    if (result) return result
    await pause(100)
  }
  throw new Error(`Timeout: ${description}`)
}
function command(method, params = {}) {
  const id = ++sequence
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout ${method}`)) }, 8000)
    pending.set(id, { resolve: (value) => { clearTimeout(timer); resolve(value) }, reject })
    socket.send(JSON.stringify({ id, method, params }))
  })
}
async function evaluate(expression) {
  const response = await command('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (response.exceptionDetails) throw new Error(response.exceptionDetails.text)
  return response.result?.value
}
const clickText = (text) => evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()===${JSON.stringify(text)}); if(!b)throw Error('button missing');b.click();return true})()`)
async function waitAssigned(count) {
  return until(async () => (await evaluate("document.querySelectorAll('.document-assignment-markers [data-user-id]').length")) === count, `${count} assigned recipients`)
}
async function waitIdle() { return until(() => evaluate("Boolean(document.querySelector('.received-inbox__refresh button')) && !document.querySelector('.received-inbox__refresh button').disabled"), 'inbox refresh settled') }
try {
  const activePort = path.join(profile, 'DevToolsActivePort')
  await until(() => fs.existsSync(activePort), 'Edge debugger')
  const port = fs.readFileSync(activePort, 'utf8').split('\n')[0]
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  socket = new WebSocket(targets.find((target) => target.type === 'page').webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }) })
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data)
    if (message.id) { const item = pending.get(message.id); pending.delete(message.id); if (item) message.error ? item.reject(new Error(message.error.message)) : item.resolve(message.result) }
    // Prohibit every HTTP request outside the isolated local test server.
    if (message.method === 'Fetch.requestPaused') {
      const allowed = message.params.request.url.startsWith(origin + '/')
      command(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', { requestId: message.params.requestId, ...(allowed ? {} : { errorReason: 'BlockedByClient' }) }).catch(() => {})
    }
  })
  await command('Fetch.enable', { patterns: [{ urlPattern: 'http*' }] })
  await command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false })
  await command('Page.navigate', { url: origin + '/prototipo-dsa-alfresco/' })
  await until(() => evaluate("Boolean(document.querySelector('.sidebar__nav'))"), 'React application')
  await clickText('Ajustes')
  await until(() => evaluate("Boolean(document.querySelector('.settings-entry-card'))"), 'hierarchy settings menu')
  await evaluate("[...document.querySelectorAll('.settings-entry-card')].find(b => b.textContent.includes('Administrar mi oficina')).click()")
  await until(() => evaluate("Boolean(document.querySelector('.office-chart__unit'))"), 'Alfresco hierarchy rendering')
  for (const label of ['Unidad de ensayo', 'Especialista de ensayo', 'solo lectura']) {
    assert.ok(await evaluate('document.body.textContent.includes(' + JSON.stringify(label) + ')'), label)
  }
  assert.equal(await evaluate("document.querySelector('button[form=\"alfresco-create-unit-form\"]').disabled"), true)
  const creationFields = await evaluate("[...document.querySelectorAll('#alfresco-create-unit-form input, #alfresco-create-unit-form textarea, #alfresco-create-unit-form button')].map(control => control.disabled)")
  assert.deepEqual(creationFields, [true, true, true, true], 'the read-only creation form disables all its controls')
  const unitButtons = await evaluate("[...document.querySelectorAll('.office-chart__unit button')].map(button => ({ label: button.textContent.trim(), disabled: button.disabled }))")
  for (const label of ['Editar unidad', 'Asignar Jefe', 'Cambio de Jefe', 'Asignación', 'Reasignación']) {
    assert.ok(unitButtons.some(button => button.label.startsWith(label)), label)
  }
  assert.ok(unitButtons.every(button => button.disabled), 'unit editing and assignment controls follow the write capabilities')
  assert.equal(await evaluate("document.querySelectorAll('.office-chart__unit select:enabled').length"), 0)
  await until(() => evaluate("document.body.textContent.includes('Historial de movimientos')"), 'hierarchy history is available in read-only mode')
  hierarchyConfigurationMissing = true
  await clickText('Actualizar datos')
  await until(() => evaluate("document.body.textContent.includes('ALFRESCO_HIERARCHY_CONTAINER_NODE_ID')"), 'explicit hierarchy configuration error')
  assert.ok(await evaluate("document.body.textContent.includes('Falta completar la configuración lectora')"))
  assert.equal(await evaluate("document.querySelectorAll('.office-chart__unit').length"), 0, 'failed reads do not keep an apparently verified hierarchy')
  assert.equal(await evaluate("document.querySelector('button[form=\"alfresco-create-unit-form\"]').disabled"), true)
  hierarchyConfigurationMissing = false
  await clickText('Actualizar datos')
  await until(() => evaluate("Boolean(document.querySelector('.office-chart__unit'))"), 'hierarchy recovers through a fresh GET')
  await clickText('Documentos recibidos')
  await waitAssigned(1)
  await waitIdle()
  const before = counters.assignments
  await clickText('Actualizar bandeja')
  await until(() => counters.assignments > before, 'refresh queries assignments')
  await until(() => evaluate("!document.querySelector('.received-inbox__refresh button')?.disabled"), 'refresh complete')
  assert.equal(counters.assignments - before, 1, 'one assignment query per manual refresh')
  // Some browser origins expose getRandomValues but do not expose randomUUID.
  const previewErrors = []
  await command('Runtime.enable')
  socket.addEventListener('message', ({ data }) => {
    const event = JSON.parse(data)
    if (event.method === 'Runtime.exceptionThrown') previewErrors.push(event.params.exceptionDetails.exception?.description)
  })
  await evaluate("Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true })")
  await evaluate("document.querySelector('.received-inbox__subject').click()")
  await until(async () => {
    if (previewErrors.length) throw new Error(previewErrors.join('\n'))
    return evaluate("Boolean(document.querySelector('.dispatch-panel textarea'))")
  }, 'document selection must retain the React application')
  await clickText('Cerrar vista previa')
  const historical = records.shift()
  await clickText('Actualizar bandeja')
  await waitAssigned(0)
  await evaluate("document.querySelector('.received-inbox__subject').click()")
  await until(() => evaluate("Boolean(document.querySelector('.dispatch-panel textarea'))"), 'unassigned shared PDF opens')
  assert.deepEqual(previewErrors, [])
  await clickText('Cerrar vista previa')
  records.unshift(historical)
  await clickText('Actualizar bandeja')
  await waitAssigned(1)
  await evaluate("delete crypto.randomUUID")
  const beforeSelection = counters.assignments
  await until(() => evaluate("Boolean(document.querySelector('option[value=\"dispatch-unit\"]'))"), 'verified organizational destinations')
  await evaluate(`(()=>{const s=document.querySelector('select[aria-label^="Asignar responsable"]');s.value='dispatch-unit';s.dispatchEvent(new Event('change',{bubbles:true}));})()`)
  await until(() => evaluate("Boolean(document.querySelector('.dispatch-panel textarea'))"), 'dispatch confirmation form')
  assert.equal(counters.assignments, beforeSelection, 'opening the PDF does not scan assignments again')
  await until(() => evaluate("document.querySelector('.dispatch-panel')?.textContent.includes('Unidades excluidas del despacho por relaciones sin validar: 1.')"), 'localized hierarchy warning')
  assert.equal(await evaluate("document.querySelectorAll('.dispatch-panel__recipient').length"), 0)
  await evaluate("(() => { const s = document.querySelector('.dispatch-panel select'); s.selectedIndex = 2; s.dispatchEvent(new Event('change', { bubbles: true })); })()")
  await until(() => evaluate("document.querySelectorAll('.dispatch-panel__recipient strong').length === 2"), 'recipient list after unit selection')
  const candidates = await evaluate("[...document.querySelectorAll('.dispatch-panel__recipient strong')].map(x => x.textContent)")
  assert.deepEqual(candidates, [people[1].displayName, people[2].displayName])
  await evaluate(`(()=>{for(const label of document.querySelectorAll('.dispatch-panel__recipient')) label.querySelector('input').click(); const t=document.querySelector('.dispatch-panel textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'Prueba de integración local');t.dispatchEvent(new Event('input',{bubbles:true}));})()`)
  await clickText('Confirmar derivación')
  await until(() => evaluate("document.querySelector('.dispatch-panel')?.textContent.includes('No se pudo completar el despacho documental.') && !document.querySelector('.dispatch-panel [type=submit]').disabled"), 'definite rejection unlocks editing')
  await evaluate("(()=>{const t=document.querySelector('.dispatch-panel textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,t.value+' (corregida)');t.dispatchEvent(new Event('input',{bubbles:true}))})()")
  await clickText('Confirmar derivación')
  if (!directAck) {
    const pendingPanel = () => until(() => evaluate("document.querySelector('.dispatch-panel')?.textContent.includes('Resultado pendiente')"), 'pending confirmation')
    const checkLocked = async () => {
      await pendingPanel()
      assert.ok(await evaluate("Array.from(document.querySelectorAll('.dispatch-panel textarea,.dispatch-panel select,.dispatch-panel input,.dispatch-panel [type=submit]')).every(el=>el.matches(':disabled'))"))
      await evaluate("document.querySelector('.dispatch-panel').requestSubmit()")
      assert.equal(counters.mockDispatches, 1)
    }
    await checkLocked()
    await clickText('Cerrar vista previa')
    await evaluate("document.querySelector('.received-inbox__subject').click()")
    await checkLocked()
    await command('Page.reload', { ignoreCache: true })
    await until(() => evaluate("Boolean(document.querySelector('.sidebar__nav'))"), 'restore session')
    await clickText('Documentos recibidos')
    await waitAssigned(3)
    await evaluate("document.querySelector('.received-inbox__subject').click()")
    await checkLocked()
    for (const mode of [403, 202]) {
      reconciliationMode = mode
      await clickText('Verificar despacho')
      await until(() => evaluate("document.querySelector('.dispatch-panel')?.textContent.includes('No se pudo acreditar') && !document.querySelector('.dispatch-panel button[type=button]').disabled"), 'inconclusive GET')
      await checkLocked()
    }
    reconciliationMode = 200
    await clickText('Verificar despacho')
    await until(() => evaluate("document.querySelector('.dispatch-panel')?.textContent.includes('Derivación registrada:')"), 'confirmed independent GET')
  }
  await waitAssigned(3)
  assert.equal(counters.mockDispatches, 1)
  await clickText('Cerrar vista previa')
  const visual = await evaluate(`(()=>{const marker=document.querySelector('.document-assignment-markers');const row=marker.closest('tr');return {width:getComputedStyle(marker).width,background:getComputedStyle(row).backgroundImage,segments:[...marker.children].map(x=>({user:x.dataset.userId,color:getComputedStyle(x).backgroundColor,height:x.getBoundingClientRect().height}))}})()`)
  assert.equal(visual.width, '11px')
  assert.equal(new Set(visual.segments.map((segment) => segment.color)).size, 3)
  assert.ok(visual.background.includes('gradient'))
  assert.ok(Math.max(...visual.segments.map((segment) => segment.height)) - Math.min(...visual.segments.map((segment) => segment.height)) < 1)
  await clickText('Seguimiento')
  await until(() => evaluate("document.body.textContent.includes('Unidad de destino verificada')"), 'persisted unit visible in documentary tracking')
  assert.ok(await evaluate("document.body.textContent.includes('Unidad no registrada')"))
  await evaluate("document.querySelector('.document-table .document-link').click()")
  await until(() => evaluate("document.body.textContent.includes('Encargos activos') && document.body.textContent.includes('Historial de encargos')"), 'tracking detail separates active and historical assignments')
  const readDetail = section => evaluate(`(() => {
    const table = document.querySelector(${JSON.stringify(section)} + ' table')
    const columns = [...table.querySelectorAll('th')].map(cell => cell.textContent)
    const row = [...table.querySelectorAll('tbody tr')].find(item => item.textContent.includes('fixture_head_a')) || table.querySelector('tbody tr')
    return Object.fromEntries(columns.map((label, index) => [label, row.cells[index]?.textContent]))
  })()`)
  const documentDetails = await readDetail('[aria-label="Detalle de encargos"]')
  assert.notEqual(documentDetails['Fecha del despacho'], documentDetails['Fecha de asignación individual'])
  await clickText('Carga por responsable')
  await until(() => evaluate("document.querySelector('.director-workload')?.textContent.includes('4 encargos visibles')"), 'visible workload counts and partial coverage')
  assert.ok(await evaluate("document.querySelector('.director-workload')?.textContent.includes('Cobertura parcial')"))
  assert.ok(await evaluate("document.querySelector('.director-workload')?.textContent.includes('Carga no verificable')"))
  assert.ok(await evaluate("document.querySelector('.director-workload')?.textContent.includes('Responsable anterior')"))
  await evaluate("const select=document.querySelector('.workload-filters label:nth-child(2) select'); select.value='fixture_head_a'; select.dispatchEvent(new Event('change',{bubbles:true}))")
  await until(() => evaluate("document.querySelector('.director-workload').textContent.includes('Resultados coincidentes: 1')"), 'responsible filter counts the matching row')
  await evaluate("const unitSelect=document.querySelector('.workload-filters label:nth-child(1) select'); unitSelect.value='20000000-0000-4000-8000-000000000001'; unitSelect.dispatchEvent(new Event('change',{bubbles:true}))")
  await until(() => evaluate("document.querySelector('.director-workload').textContent.includes('Resultados coincidentes: 1')"), 'combined unit and responsible filters')
  assert.ok(await evaluate("document.querySelector('.director-workload').textContent.includes('Total activo: 4 encargos visibles')"))
  await evaluate("document.querySelector('.director-workload details summary').click()")
  await until(() => evaluate("document.querySelector('.director-workload details[open]').innerText.includes('Sin asignar')"), 'unassigned section remains available with active filters')
  assert.ok(await evaluate("document.querySelector('.director-workload details').innerText.includes('Estado de asignación no verificable: 1')"))
  assert.equal(await evaluate("[...document.querySelectorAll('.director-workload details tbody tr')].length"), 1)
  await clickText('Recepción pendiente de prueba')
  await until(() => evaluate("Boolean(document.querySelector('section[aria-label=\"Consulta del documento\"] iframe'))"), 'unassigned PDF opens in existing visor')
  await clickText('Cerrar consulta')
  assert.ok(await evaluate("document.querySelector('section[aria-label=\"Discrepancias de responsables\"]').textContent.includes('Total de discrepancias visibles: 1')"))
  await clickText('fixture_head_a')
  await until(() => evaluate("Boolean(document.querySelector('section[aria-label=\"Encargos del responsable\"]'))"), 'expand assignments')
  const workloadDetails = await readDetail('[aria-label="Encargos del responsable"]')
  for (const field of ['Fecha de asignación individual', 'Prioridad del encargo']) assert.equal(workloadDetails[field], documentDetails[field])
  await clickText('Oficio visible de prueba')
  await until(() => evaluate("Boolean(document.querySelector('section[aria-label=\"Consulta del documento\"] iframe'))"), 'authorized PDF preview from workload')
  await clickText('Cerrar consulta')
  workloadCoverage = 'INDETERMINATE'
  await clickText('Actualizar carga')
  await until(() => evaluate("document.querySelector('.director-workload')?.textContent.includes('Cobertura indeterminada')"), 'indeterminate coverage stays explicit after refresh')
  assert.ok(await evaluate("document.querySelector('.director-workload').textContent.includes('Carga no verificable')"))
  await clickText('Por documento')
  assert.ok(await evaluate("document.querySelector('[role=tabpanel]:not([hidden])').textContent.includes('Encargos activos')"))
  await clickText('Inicio')
  await clickText('Documentos recibidos')
  await waitAssigned(3)
  await waitIdle()
  await command('Page.reload', { ignoreCache: true })
  await until(() => evaluate("Boolean(document.querySelector('.sidebar__nav'))"), 'React after reload')
  await clickText('Documentos recibidos')
  await waitAssigned(3)
  await waitIdle()
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.document-assignment-markers i')].map(x=>getComputedStyle(x).backgroundColor)"), visual.segments.map((segment) => segment.color), 'colors survive a complete application reload')
  for (const [name, width, height] of [['desktop', 1440, 1000], ['mobile', 390, 844]]) {
    await command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 500 })
    if (width < 500) await until(() => evaluate("document.querySelector('.sidebar').getBoundingClientRect().right <= 1"), 'mobile drawer transition complete')
    await evaluate("window.scrollTo(0,0); document.querySelector('.table-scroll').scrollLeft=0")
    const layout = await command('Page.getLayoutMetrics')
    const shot = await command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true,
      clip: { x: 0, y: 0, width, height: Math.max(height, Math.ceil(layout.cssContentSize.height)), scale: 1 } })
    fs.writeFileSync(path.join(artifacts, `${name}.png`), Buffer.from(shot.data, 'base64'))
  }
  await command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false })
  await evaluate("document.querySelector('.received-inbox__subject').click()")
  await until(() => evaluate("Boolean([...document.querySelectorAll('button')].find(x=>x.textContent==='Responder con documento'))"), 'Dirección response action')
  await clickText('Consultar propuestas')
  await until(() => evaluate("document.body.textContent.includes('Propuesta verificada') && document.body.textContent.includes('Propuesta sin acceso autorizado.') && document.body.textContent.includes('Versión de propuesta inválida.')"), 'proposal statuses from repository')
  assert.equal(await evaluate("Array.from(document.querySelectorAll('section[aria-label=\"Propuestas de respuesta\"] button')).some(b => /crear|presentar|aprobar|emitir/i.test(b.textContent))"), false)
  await clickText('Ver versión 1.0')
  await until(() => evaluate("Boolean(document.querySelector('iframe[title=\"Versión de propuesta\"]'))"), 'authorized proposal version preview')
  await clickText('Cerrar propuesta')
  await clickText('Consultar revisiones pendientes')
  await until(() => evaluate("document.body.textContent.includes('Propuesta dirigida a revisión') && document.body.textContent.includes('Consulta parcial')"), 'review inbox exposes partial discovery')
  proposalWrites = true
  await clickText('Consultar propuestas')
  await until(() => evaluate("Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Aprobar versión')"), 'authorized proposal approval')
  await clickText('Aprobar versión')
  await clickText('Confirmar aprobar versión')
  await until(() => evaluate("document.body.textContent.includes('Resultado sin confirmar')"), 'uncertain proposal decision shown')
  assert.equal(await evaluate("Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Aprobar versión').disabled"), true)
  await clickText('Verificar operación pendiente')
  await until(() => evaluate("document.body.textContent.includes('Versión aprobada · 1.0')"), 'same proposal decision reconciled')
  assert.equal(proposalDecisionPosts, 1, 'the ambiguous proposal approval is never issued again')
  proposalWrites = false
  await clickText('Responder con documento')
  await until(() => evaluate("Boolean([...document.querySelectorAll('button')].find(x=>x.textContent==='Generar nueva emisión'))"), 'response selection')
  await clickText('Generar nueva emisión')
  await until(() => evaluate("document.body.textContent.includes('Respuesta al documento') && Boolean(document.querySelector('form'))"), 'existing emission form with original context')
  assert.equal(counters.mockAttentions, 0, 'opening a response draft cannot complete an obligation')
  await evaluate("const combo=document.querySelector('[role=combobox]'); combo.focus(); combo.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}))")
  await until(() => evaluate("Boolean(document.querySelector('.searchable-select__option'))"), 'recipient dependency options')
  await evaluate("document.querySelector('.searchable-select__option').click()")
  const selectOption = async (selector) => evaluate(`(() => {const el=document.querySelector(${JSON.stringify(selector)}); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(el,el.options[1].value); el.dispatchEvent(new Event('change',{bubbles:true}));})()`)
  await selectOption('select[name=documentType]')
  await selectOption('select[name=documentPeriod]')
  await selectOption('select[name=priority]')
  await evaluate("document.querySelector('[name=subject]').value='Respuesta oficial simulada'; document.querySelector('[name=description]').value='Prueba de emision sin atencion automatica'; const dt=new DataTransfer(); dt.items.add(new File(['%PDF-1.7\\nBrowser fixture'],'response.pdf',{type:'application/pdf'})); const file=document.querySelector('input[type=file]'); file.files=dt.files; file.dispatchEvent(new Event('change',{bubbles:true}))")
  await until(() => evaluate("!document.querySelector('[type=submit]').disabled"), 'PDF validation complete')
  await evaluate("document.querySelector('[type=submit]').click()")
  await until(() => evaluate("document.body.textContent.includes('Emision pendiente de conciliacion')"), 'uncertain official emission visible')
  await evaluate("document.querySelector('[type=submit]').click()")
  await until(() => counters.officialRequests === 2 && evaluate("document.body.textContent.includes('Respuesta emitida y vinculada')"), 'same-key official replay and response link')
  assert.equal(counters.officialCreated, 1)
  assert.equal(counters.mockAttentions, 0, 'formal emission and link never attend assignments automatically')
  for (const [userId, role, roleId, menu, capture] of [
    ['fixture_head_a', 'jefe-unidad', 'jefe-unidad-dsa', 'Documentos recibidos', 'attention-head'],
    ['specialist.fixture.1@example.invalid', 'especialista', 'especialista-dsa', 'Mis asignaciones', 'attention-staff'],
  ]) {
    Object.assign(session, { functionalRole: role, roleId, alfresco: { id: userId }, user: { id: userId, name: userId }, canIssueInstitutionalResponse: false,
      dispatchRecipientRoles: role === 'jefe-unidad' ? ['especialista'] : [] })
    session.canAttendAssignments = false
    session.dispatchWritesEnabled = role === 'jefe-unidad'
    await command('Page.reload', { ignoreCache: true })
    await until(() => evaluate("Boolean(document.querySelector('.sidebar__nav'))"), 'read-only assignment user application')
    await clickText(menu)
    const entryText = role === 'jefe-unidad' ? 'Abrir encargo / Derivar' : 'Abrir encargo'
    await until(() => evaluate(`[...document.querySelectorAll('button')].some(b => b.textContent === ${JSON.stringify(entryText)})`), 'discoverable assignment entry point')
    await clickText(entryText)
    await until(() => evaluate("[...document.querySelectorAll('button')].some(b => b.textContent === 'Marcar como atendido' && b.disabled)"), 'locked attention action visible')
    assert.ok(await evaluate("document.body.textContent.includes('El registro de atención está deshabilitado')"))
    assert.equal(await evaluate("document.activeElement?.id"), 'assignment-preview-title')
    const beforeBlocked = counters.mockAttentions
    await evaluate("[...document.querySelectorAll('button')].find(b=>b.textContent==='Marcar como atendido').click()")
    assert.equal(counters.mockAttentions, beforeBlocked)
    session.canAttendAssignments = true
    session.dispatchWritesEnabled = false
    await command('Page.reload', { ignoreCache: true })
    await until(() => evaluate("Boolean(document.querySelector('.sidebar__nav'))"), 'assignment user application')
    if (role === 'jefe-unidad') await evaluate("window.fixtureRealNow = Date.now; Date.now = () => Date.parse('2026-11-19T04:59:55.000Z')")
    await clickText(menu)
    await until(() => evaluate("Boolean(document.querySelector('.received-inbox__subject'))"), 'own assignment')
    if (role === 'jefe-unidad') {
      assert.ok(await evaluate("document.body.textContent.includes('Último día de atención')"))
      assert.ok(await evaluate("document.body.textContent.includes('Calendario laboral provisional')"))
      await evaluate("Date.now = () => Date.parse('2026-11-19T05:00:00.000Z')")
      await until(() => evaluate("document.body.textContent.includes('Plazo vencido')"), 'deadline changes at Lima midnight on the open page')
      await evaluate('Date.now = window.fixtureRealNow')
    }
    await evaluate("document.querySelector('.received-inbox__subject').click()")
    await until(() => evaluate("Boolean([...document.querySelectorAll('button')].find(x=>x.textContent==='Marcar como atendido' && !x.disabled))"), 'attention action')
    assert.equal(await evaluate("Boolean(document.querySelector('.dispatch-panel'))"), false, 'attention-only cannot open a dispatch form')
    assert.equal(await evaluate("[...document.querySelectorAll('button')].some(x=>x.textContent==='Responder con documento')"), true)
    await clickText('Responder con documento')
    await until(() => evaluate("Boolean(document.querySelector('select option[value=\"\"]'))"), 'official reuse selector')
    assert.equal(await evaluate("[...document.querySelectorAll('button')].some(x=>x.textContent==='Generar nueva emisión')"), false)
    assert.ok(await evaluate("document.body.textContent.includes('Dependencia de origen: DTI') && document.body.textContent.includes('Sin registro de emisión oficial en Alfresco') && document.body.textContent.includes('Despachado por: fixture_director_a')"))
    const beforeAttend = counters.mockAttentions
    await clickText('Marcar como atendido')
    if (role === 'especialista') {
      await until(() => evaluate("document.body.textContent.includes('La atención está pendiente de verificación')"), 'ambiguous attention held')
      await until(() => evaluate("[...document.querySelectorAll('button')].some(b => b.textContent === 'Marcar como atendido' && b.disabled)"), 'ambiguous attention disables duplicate writes')
      await command('Page.reload', { ignoreCache: true })
      await until(() => evaluate("Boolean(document.querySelector('.sidebar__nav'))"), 'reload after lost attention receipt')
      await clickText(menu)
      await until(() => evaluate("Boolean(document.querySelector('.received-inbox__subject'))"), 'assignment after ambiguous attention')
      await evaluate("document.querySelector('.received-inbox__subject').click()")
      await clickText('Verificar atención en Alfresco')
      await until(() => evaluate("document.body.textContent.includes('Asignación atendida. Las demás obligaciones conservan su estado.')"), 'read-only attention reconciliation')
      assert.equal(counters.mockAttentions, beforeAttend + 1)
    }
    await until(() => evaluate("document.body.textContent.includes('Mi asignación: ATENDIDO')"), 'completed own obligation')
    assert.ok(records.flatMap((record) => record.recipients).some((assignment) => assignment.userId !== userId && assignment.status === 'ASIGNADO'), 'other equivalent responsibilities remain pending')
    await command('Page.reload', { ignoreCache: true })
    await until(() => evaluate("Boolean(document.querySelector('.sidebar__nav'))"), 'history after application reload')
    await clickText(menu)
    await until(() => evaluate("Boolean(document.querySelector('.received-inbox__subject'))"), 'attended history retained')
    assert.ok(await evaluate("document.body.textContent.includes('ATENDIDO')"))
    const shot = await command('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(artifacts, `${capture}.png`), Buffer.from(shot.data, 'base64'))
  }
  Object.assign(session, { functionalRole: 'direccion', roleId: 'director-dti', dependency: 'DTI', alfresco: { id: 'fixture_director_b' }, user: { id: 'fixture_director_b', name: 'Direction DTI' },
    canIssueInstitutionalResponse: true, dispatchRecipientRoles: ['jefe-unidad', 'especialista'] })
  await evaluate("localStorage.removeItem('gestion-documental-dsa.alfresco-confirmed-documents.v1')")
  await command('Page.reload', { ignoreCache: true })
  await until(() => evaluate("Boolean(document.querySelector('.sidebar__nav'))"), 'DTI workspace')
  await clickText('Emitidos')
  await until(() => evaluate("Boolean(document.querySelector('.received-inbox__subject')) && !document.querySelector('.received-inbox__refresh button').disabled"), 'repository emitted document without browser cache')
  assert.ok(await evaluate("document.body.textContent.includes('Origen: DTI') && document.body.textContent.includes('Registro en Alfresco')"))
  const beforeEmittedRefresh = counters.emitted
  await clickText('Actualizar bandeja')
  await until(() => counters.emitted > beforeEmittedRefresh && evaluate("!document.querySelector('.received-inbox__refresh button').disabled"), 'emitted refresh')
  assert.equal(counters.emitted, beforeEmittedRefresh + 1)
  await evaluate("document.querySelector('.received-inbox__subject').click()")
  await until(() => evaluate("document.body.textContent.includes('UUID del original al que responder')"), 'reuse existing Emitidos UUID')
  await until(() => evaluate("document.body.textContent.includes('Registro de atención') && document.body.textContent.includes('Pendientes 1 · Atendidos 2 · Encargos visibles 3')"), 'issuer reads individual attention across dependencies')
  assert.equal(await evaluate("[...document.querySelectorAll('button')].find(b=>b.textContent==='Vincular este documento oficial como respuesta').disabled"), true)
  await clickText('Cerrar vista previa')
  Object.assign(session, { roleId: 'director-dsa', dependency: 'DSA', alfresco: { id: 'fixture_director_a' }, user: { id: 'fixture_director_a', name: 'Direction DSA' } })
  await command('Page.reload', { ignoreCache: true })
  await until(() => evaluate("Boolean(document.querySelector('.sidebar__nav'))"), 'DSA workspace')
  await clickText('Emitidos')
  await until(() => evaluate("document.body.textContent.includes('No hay documentos emitidos') && !document.querySelector('.received-inbox__refresh button').disabled"), 'DSA emitted stays empty for received DTI original')
  assert.equal(await evaluate("Boolean(document.querySelector('.received-inbox__subject'))"), false)
  await clickText('Documentos recibidos')
  await until(() => evaluate("Boolean(document.querySelector('.received-inbox__subject'))"), 'closure fixture inbox')
  await evaluate("document.querySelector('.received-inbox__subject').click()")
  await clickText('Evaluar cierre de mi intervención')
  await until(() => evaluate("document.body.textContent.includes('Cierre deshabilitado')"), 'closure disabled by backend')
  assert.equal(await evaluate("[...document.querySelectorAll('button')].some(b=>b.textContent==='Cerrar intervención')"), false)
  assert.equal(closurePosts, 0)
  closureEnabled = true // API fixture only. Does not configure backend or Alfresco.
  await clickText('Evaluar cierre de mi intervención')
  await until(() => evaluate("Boolean(document.querySelector('section[aria-label=\"Cierre de intervención\"] textarea'))"), 'explicit reason')
  await evaluate(`(()=>{const field=document.querySelector('section[aria-label="Cierre de intervención"] textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,'Constancia de prueba');field.dispatchEvent(new Event('input',{bubbles:true}));})()`)
  await until(() => evaluate("[...document.querySelectorAll('button')].some(b=>b.textContent==='Cerrar intervención'&&!b.disabled)"), 'explicit close available')
  await clickText('Cerrar intervención')
  await until(() => evaluate("document.body.textContent.includes('Hay un intento de cierre registrado')"), 'ambiguous closure retains its intent')
  await clickText('Cerrar vista previa')
  await evaluate("document.querySelector('.received-inbox__subject').click()")
  await clickText('Evaluar cierre de mi intervención')
  await until(() => evaluate("[...document.querySelectorAll('button')].some(b=>b.textContent==='Conciliar cierre pendiente'&&!b.disabled)"), 'original closure recoverable after reopening')
  assert.equal(await evaluate("[...document.querySelectorAll('button')].some(b=>b.textContent==='Cerrar intervención')"), false)
  await clickText('Conciliar cierre pendiente')
  await until(() => evaluate("document.body.textContent.includes('Intervención cerrada definitivamente.')"), 'verified closed UI')
  assert.equal(closureReconciliations, 1)
  assert.equal(closurePosts, 1)
  closureEnabled = false
  await clickText('Aprobar cierres')
  await until(() => evaluate("Boolean(document.querySelector('[role=tablist]'))"), 'closure discovery tabs')
  await until(() => evaluate("[...document.querySelectorAll('[role=tab]')].some(t=>t.textContent==='Pendientes (2)')"), 'verified category counts')
  await evaluate("[...document.querySelectorAll('[role=tab]')].find(t=>t.textContent.startsWith('Pendientes')).click()")
  await until(() => evaluate("document.querySelectorAll('section[aria-label=\"Aprobar cierres\"] tbody tr').length===2"), 'pending and indeterminate interventions')
  assert.ok(await evaluate("document.body.textContent.includes('Indeterminada') && document.body.textContent.includes('Pendiente de atención')"))
  await evaluate("[...document.querySelectorAll('[role=tab]')].find(t=>t.textContent.startsWith('Cerradas')).click()")
  await until(() => evaluate("Boolean(document.querySelector('section[aria-label=\"Aprobar cierres\"] tbody tr'))"), 'verified closed intervention')
  assert.equal(await evaluate("document.querySelectorAll('section[aria-label=\"Aprobar cierres\"] tbody tr').length"), 1)
  const closureReadsBeforeRefresh = counters.closureInbox
  await clickText('Actualizar bandeja')
  await until(() => counters.closureInbox > closureReadsBeforeRefresh, 'closure discovery refresh')
  await clickText('Abrir y evaluar')
  await until(() => evaluate("Boolean(document.querySelector('section[aria-label=\"Cierre de intervención\"]'))"), 'fresh per-document closure evaluation')
  assert.equal(closurePosts, 1, 'discovery and preview do not create closure writes')
  session.officialDraftsAvailable = true
  session.officialDraftWritesEnabled = true
  session.officialFormalizationEnabled = true
  await command('Page.reload', { ignoreCache: true })
  await until(() => evaluate("Boolean(document.querySelector('.sidebar__nav'))"), 'institutional draft capability')
  await clickText('Nuevo documento')
  await clickText('Consultar borradores')
  await until(() => evaluate("Boolean(document.querySelector('form[aria-label=\"Guardar borrador oficial\"]'))"), 'draft creation form')
  await evaluate(`(() => {
    const form=document.querySelector('form[aria-label="Guardar borrador oficial"]');
    form.querySelector('input[name="cm:title"]').value='Borrador de navegador';
    form.querySelector('select').value='Oficio';
    const transfer=new DataTransfer(); transfer.items.add(new File(['%PDF-1.7 fixture'],'draft.pdf',{type:'application/pdf'}));
    form.querySelector('input[type="file"]').files=transfer.files;
  })()`)
  await clickText('Guardar borrador sin número')
  await until(() => evaluate("document.body.textContent.includes('Borrador guardado')"), 'unnumbered browser draft')
  await clickText('Guardar otra versión')
  await evaluate(`(() => {
    const input=document.querySelector('input[name="versionPdf"]');
    const transfer=new DataTransfer(); transfer.items.add(new File(['%PDF-1.7 revised'],'revised.pdf',{type:'application/pdf'}));
    input.files=transfer.files;
  })()`)
  await clickText('Guardar versión')
  await until(() => evaluate("document.body.textContent.includes('Nueva versión guardada en el mismo borrador')"), 'versioned without changing UUID')
  await clickText('Formalizar y registrar en Emitidos')
  await evaluate(`(() => {
    const field=document.querySelector('form[aria-label="Formalizar borrador"] input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'2026 - II');
    field.dispatchEvent(new Event('input',{bubbles:true}));
  })()`)
  await clickText('Confirmar formalización')
  await until(() => evaluate("document.body.textContent.includes('Se conservó el UUID del borrador')"), 'same-node formalization')
  assert.equal(formalizations, 1)
  const report = { browser: 'Edge headless', application: 'real production bundle', api: 'isolated fixtures; no Alfresco requests',
    hierarchyChecks: ['Alfresco units and relations read-only', 'missing configuration names visible', 'failed reads remove stale structure', 'fresh GET recovery without administrative writes'],
    closureChecks: ['backend disabled hides close', 'explicit reason and CSRF', 'one mocked decision', 'prepared 502 retains original payload after reopening', 'reconcile the same intent', 'read-after-close refresh', 'closure discovery and refresh without known UUID', 'Aptas/Pendientes/Cerradas tabs', 'pending versus indeterminate', 'real receipt displayed for closed intervention'],
    checks: ['assigned labels by ID', 'refresh loads assignments once', 'selection does not rescan', 'post refresh', 'navigation', 'reload', '11px computed width', 'three distinct equal segments', 'desktop/mobile capture',
      'Dirección reuses existing emission form', 'draft does not attend', 'formal emission timeout reuses key and PDF', 'one formal UUID after retry', 'emission and link do not attend', 'Jefatura attends own assignment', 'Especialista attends own assignment', 'attended history survives reload', 'DTI original issuer separated from DSA dispatcher', 'official response issuance remains Direction-only', 'DTI Emitidos loads without browser cache', 'Emitidos refreshes repository', 'DSA never lists received DTI original as its own emission'],
    draftChecks: ['draft created without a number', 'formalization sends its existing UUID and exact version'],
    proposalChecks: ['available/inaccessible/invalid versions', 'verified version preview', 'no mutation buttons in read-only mode', 'uncertain approval reconciles without repeating the decision'], visual, counters }
  fs.writeFileSync(path.join(artifacts, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
} finally {
  if (socket?.readyState === WebSocket.OPEN) { await command('Browser.close').catch(() => {}); socket.close() }
  browser.kill()
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  // Delete only the dedicated temporary profile created by this script.
  if (!path.resolve(profile).startsWith(path.resolve(os.tmpdir()) + path.sep + 'dispatch-browser-')) throw new Error('Invalid temporary profile path')
  try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 }) } catch { /* Edge may retain temporary files briefly on Windows. */ }
}
