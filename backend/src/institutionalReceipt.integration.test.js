import { institutionalAcknowledgements as ack } from './institutionalPolicy.js'
import { withOfficeScope } from './officeScope.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { officialFixture } from './testFixtures/officialEmission.js'
import { createOfficialEmissionService } from './officialEmissionService.js'
import { createAlfrescoDispatchRepository } from './alfrescoDispatchRepository.js'
import { acquirePilotLease } from './dispatchPilot.js'
import { createClosureAuthority } from './closureAuthority.js'
import { createClosurePlacement } from './closurePlacement.js'
import { createAlfrescoClosureStore } from './alfrescoClosureStore.js'
import { createAlfrescoOrdinaryClosureEngine } from './ordinaryClosureEngine.js'
import { responseTimesDefaults } from './responseTimesService.js'
import { authorizeNodeRead } from './documentReadPolicy.js'
import { listInstitutionalEmitted } from './emittedDocuments.js'

const enabled = ['DSA', 'DTI']
const seed = 42
for (const [source, destination] of [['DTI', 'DSA'], ['DSA', 'DTI'], ['TST', enabled[((Math.imul(seed, 1664525) + 1013904223) >>> 16) % enabled.length]], ['DTI', 'TST']]) {
  test(`${source} to ${destination}: one official PDF, secondary receipt, delegation, attention and closure with recipient node ACL denied`, async t => {
    const f = officialFixture(t)
    f.service.release()
    f.conditions.noNodeRecipientRead = true
    const { settings } = f
    const third = [source, destination].includes('TST')
    if (third) {
      settings.officeGroupIds.TST = settings.groupMappings.dependencies.TST = 'GROUP_GD_TST'
      settings.officeInboxNodeIds.TST = { emitidos: 'TST-emitted', porAtender: 'TST-attention', porConocimiento: 'TST-knowledge' }
      for (const id of Object.values(settings.officeInboxNodeIds.TST)) {
        f.nodes.set(id, { id, isFolder: true, allowableOperations: ['create'] })
        f.children.set(id, [])
      }
    }
    return withOfficeScope({ officeInboxNodeIds: settings.officeInboxNodeIds }, () => exercise(f, settings, third))
  })

  async function exercise(f, settings, third) {
    const scope = destination.toLowerCase()
    const office = settings.officeInboxNodeIds[destination]
    office.cerrados = destination + '-closed'
    f.children.set(office.cerrados, [])
    f.nodes.set(office.cerrados, { id: office.cerrados, isFolder: true, nodeType: 'cm:folder' })
    for (const folders of Object.values(settings.officeInboxNodeIds)) {
      for (const id of Object.values(folders)) f.nodes.get(id).nodeType = 'cm:folder'
    }
    Object.assign(settings.dispatchPilot, { writeProfile: 'continuous-emission',
      attentionWritesEnabled: true, responseLinkWritesEnabled: true, leasePath: settings.officialEmission.leasePath })
    settings.officialEmission.legacyNumberingHolds = []
    settings.documentWriteAcceptance = { allowedEmissionCodes: new Set([source, destination]), readOnlyDocumentIds: new Set(),
      folderIds: new Set(Object.values(settings.officeInboxNodeIds).flatMap(Object.values)) }
    settings.documentClosure = { writesEnabled: true, environment: 'dev', expectedTarget: settings.alfrescoTarget,
      acknowledgement: 'owner-authorized-dev-scoped-document-closure' }
    if (third) {
      Object.assign(settings.dispatchPilot, { environment: 'institutional', externalWritersFenced: true,
        environments: { institutional: { enabled: true, expectedTarget: settings.alfrescoTarget, acknowledgement: ack.documents } } })
      settings.officialEmission.acknowledgement = ack.emission
      Object.assign(settings.documentClosure, { environment: 'institutional', acknowledgement: ack.closure })
    }
    const release = acquirePilotLease(settings)
    const receiver = f.session(destination)
    const head = { ...f.session(destination, 'head'), functionalRole: 'jefe-unidad' }
    const specialist = { ...f.session(destination, 'specialist'), functionalRole: 'especialista' }
    const stranger = { ...f.session(destination, 'unassigned'), functionalRole: 'especialista' }
    const actorRoles = new Map([receiver, head, specialist, stranger].map(actor => [actor.authorization, actor.functionalRole]))
    const technical = 'Basic ' + Buffer.from('fixture_distribution:test-only').toString('base64')
    const changes = []
    let documentId
    let responseId
    let linked = false
    const methods = []
    const transport = async (url, options = {}) => {
      const parsed = new URL(url)
      assert.equal(parsed.origin, settings.alfrescoTarget)
      assert.equal(parsed.hostname, 'official.invalid')
      const pathname = parsed.pathname
      const method = options.method || 'GET'
      methods.push(method)
      const authorization = options.headers?.Authorization
      if (actorRoles.has(authorization) && pathname.endsWith('/groups')) {
        const entries = [settings.groupMappings.dependencies[destination], settings.groupMappings.functions[actorRoles.get(authorization)]]
          .map(id => ({ entry: { id } }))
        return Response.json({ list: { entries, pagination: { skipCount: 0, count: 2, totalItems: 2, hasMoreItems: false } } })
      }
      if (pathname.endsWith('/classes/gd_tramite')) {
        return Response.json({ properties: {
          'gd:asignaciones': { dataType: 'd:text', multiValued: false, indexed: false },
          'gd:responsablesActuales': { dataType: 'd:text', multiValued: true },
          'gd:dependenciasResponsablesActuales': { dataType: 'd:text', multiValued: true },
        } })
      }
      if (pathname.endsWith('/classes/cm_referencing')) {
        return Response.json({ associations: { 'cm:references': { target: { class: 'cm:content' } } } })
      }
      if (responseId && pathname.endsWith('/nodes/' + responseId + '/targets')) {
        if (method === 'POST') {
          assert.equal(authorization, technical)
          assert.deepEqual(JSON.parse(options.body), { targetId: documentId, assocType: 'cm:references' })
          assert.equal(linked, false)
          linked = true
          return Response.json({}, { status: 201 })
        }
        const entries = linked && authorization === technical ? [{ entry: { id: documentId, association: { assocType: 'cm:references' } } }] : []
        return Response.json({ list: { entries, pagination: { skipCount: 0, count: entries.length, totalItems: entries.length, hasMoreItems: false } } })
      }
      const nodePath = '/nodes/' + documentId
      if (documentId && method === 'GET' && actorRoles.has(authorization)) {
        if ([nodePath, nodePath + '/parents', nodePath + '/content'].some(path => pathname.endsWith(path))) return Response.json({}, { status: 403 })
        const listingFolder = pathname.match(/\/nodes\/([^/]+)\/children$/)?.[1]
        if (listingFolder && f.children.get(listingFolder)?.includes(documentId)) {
          return Response.json({ list: { entries: [], pagination: { hasMoreItems: false } } })
        }
      }
      if (documentId && pathname.endsWith(nodePath + '/parents')) {
        const entries = [...f.children].filter(([, ids]) => ids.includes(documentId)).map(([id]) => ({ entry: {
          id, association: { assocType: 'cm:contains', isPrimary: f.nodes.get(documentId).parentId === id },
        } }))
        return Response.json({ list: { entries, pagination: { skipCount: 0, count: entries.length, totalItems: entries.length, hasMoreItems: false } } })
      }
      if (method === 'PUT') {
        if (responseId && pathname.endsWith('/nodes/' + responseId)) {
          assert.equal(authorization, receiver.authorization)
          f.nodes.get(responseId).aspectNames = JSON.parse(options.body).aspectNames
          return Response.json({ entry: f.nodes.get(responseId) })
        }
        assert.equal(authorization, technical)
        assert.ok(pathname.endsWith(nodePath))
        const body = JSON.parse(options.body)
        assert.equal(body.permissions, undefined)
        const node = f.nodes.get(documentId)
        Object.assign(node.properties, body.properties)
        if (body.aspectNames) node.aspectNames = body.aspectNames
        changes.push('envelope')
        return Response.json({ entry: node })
      }
      if (method === 'DELETE') {
        assert.equal(authorization, technical)
        assert.ok(pathname.endsWith('/nodes/' + office.porAtender + '/secondary-children/' + documentId))
        assert.equal(parsed.searchParams.get('assocType'), 'cm:contains')
        assert.deepEqual(f.children.get(office.cerrados), [documentId])
        f.children.set(office.porAtender, [])
        changes.push('unlink-reception')
        return new Response(null, { status: 204 })
      }
      return f.fetch(url, options)
    }
    const repository = createAlfrescoDispatchRepository(settings, transport, {
      readResponseTimes: async dependency => {
        assert.equal(dependency, scope)
        const defaults = responseTimesDefaults(dependency)
        return destination === 'DTI' ? { ...defaults, source: 'ALFRESCO', revision: 'fixture-persisted-times',
          values: defaults.values.map(value => value.priority === 'ALTA' ? { ...value, value: 36, unit: 'HORAS' } : value) } : defaults
      },
    })
    const emission = createOfficialEmissionService(settings, transport, () => f.clock.now, repository.withDocument)
    f.beforeCleanup(() => { emission.release(); release() })
    const sender = f.session(source)
    const input = { ...f.input('bidirectional-circuit', source), recipientDependency: destination, deliveryMode: 'INTER_OFFICE' }
    const issued = await emission.issue(sender, input)
    documentId = issued.emittedEntry.id
    const { parentId, permissions } = structuredClone(f.nodes.get(documentId))
    assert.equal(issued.receivedEntry.id, documentId)
    assert.equal(issued.number, 1)
    const replay = await emission.issue(sender, input)
    assert.equal(replay.emittedEntry.id, documentId)
    assert.equal(replay.number, issued.number)
    assert.equal(f.calls.filter(call => call.method === 'POST' && call.path.endsWith('/children')).length, 1)
    assert.equal(await repository.readInstitutionalReceipt(documentId, sender), null)
    assert.equal(await repository.readInstitutionalReceipt(documentId, head), null)
    assert.equal((await repository.readInstitutionalReceipt(documentId, receiver)).folderId, office.porAtender)
    f.conditions.adminService = true
    assert.equal(await repository.readInstitutionalReceipt(documentId, receiver), null)
    f.conditions.adminService = false
    const request = (actor, recipient, originAssignmentId = null) => ({
      documentId, requestKey: originAssignmentId ? 'delegate' : 'dispatch', senderUserId: actor.alfresco.id, originAssignmentId,
      senderRole: actor.functionalRole, senderDependency: scope, instruction: 'Atender', priority: 'Alta',
      recipients: [{ id: recipient.alfresco.id, functionalRole: recipient.functionalRole, dependency: scope }],
    })
    const dispatch = (input, actor) => repository.withDocument(documentId, () => repository.createDispatch(input, actor))
    const rootInput = request(receiver, head)
    const root = await dispatch(rootInput, receiver)
    assert.equal(root.documentId, documentId)
    assert.equal(root.recipients[0].userId, head.alfresco.id)
    const persisted = f.nodes.get(documentId).properties
    assert.equal(JSON.parse(persisted['gd:asignaciones']).dispatches[0].id, root.id)
    assert.deepEqual(persisted['gd:responsablesActuales'], [head.alfresco.id])
    assert.deepEqual(persisted['gd:dependenciasResponsablesActuales'], [scope])
    const readsStart = methods.length
    const refreshed = await repository.loadInbox(receiver)
    assert.deepEqual(refreshed.discoveryErrors, [])
    assert.deepEqual(refreshed.dispatches.map(record => record.id), [root.id])
    const reopened = createAlfrescoDispatchRepository(settings, transport)
    const headInbox = await reopened.loadInbox(head, { includeReceivedAssignmentState: true })
    assert.deepEqual(headInbox.discoveryErrors, [])
    assert.deepEqual(headInbox.dispatches.map(record => record.id), [root.id])
    assert.equal(headInbox.actorNodes.get(documentId).id, documentId)
    assert.equal(headInbox.actorNodes.get(documentId).permissions, undefined)
    const readContext = { session: head, settings, fetchImpl: transport, listDispatches: () => headInbox.dispatches,
      actorNodes: headInbox.actorNodes, institutionalMemberships: headInbox.institutionalMemberships }
    assert.equal(await authorizeNodeRead(readContext, documentId), true)
    assert.equal(readContext.nodes.get(documentId).id, documentId)
    const unassigned = await reopened.loadInbox(stranger, { includeReceivedAssignmentState: true })
    assert.deepEqual(unassigned.dispatches, [])
    assert.equal(unassigned.actorNodes.has(documentId), false)
    assert.deepEqual([...new Set(methods.slice(readsStart))], ['GET'])
    const deadline = root.recipients[0].deadlineSnapshot
    assert.equal(deadline.priority, 'ALTA')
    if (destination !== 'DTI') {
      assert.equal(deadline.configSource, 'DEFAULT')
      assert.equal(deadline.value, 3)
      assert.equal(deadline.method, 'LIMA_BUSINESS_DAYS_V1')
    } else {
      assert.equal(deadline.configSource, 'ALFRESCO')
      assert.equal(deadline.configRevision, 'fixture-persisted-times')
      assert.equal(Date.parse(deadline.dueAt) - Date.parse(deadline.startedAt), 36 * 3600000)
    }
    assert.equal((await dispatch(rootInput, receiver)).id, root.id)
    const delegated = await dispatch(request(head, specialist, root.recipients[0].id), head)
    const response = await emission.issue(receiver, { ...f.input('reply', destination), ...(third ? { recipientDependency: source, deliveryMode: 'INTER_OFFICE' } : { recipientDependency: '', receiptCategory: '' }) })
    responseId = response.emittedEntry.id
    if (third) {
      assert.equal(response.number, 1)
      assert.notEqual(documentId, responseId)
      assert.equal(response.receivedEntry.id, responseId)
      assert.equal((await repository.readInstitutionalReceipt(responseId, sender)).folderId, settings.officeInboxNodeIds[source].porAtender)
      assert.equal(await repository.readInstitutionalReceipt(documentId, f.session(enabled.find(code => ![source, destination].includes(code)))), null)
      assert.deepEqual(f.children.get(settings.officeInboxNodeIds[destination].emitidos), [responseId])
    }
    const replyLink = { documentId, responseDocumentId: responseId, requestKey: 'link-reply' }
    if (third) {
      await assert.rejects(repository.linkResponse(replyLink, receiver), /RESPONSE_NOT_AVAILABLE/)
    } else {
      await repository.linkResponse(replyLink, receiver)
      await repository.linkResponse(replyLink, receiver)
      assert.equal((await repository.relatedResponses(documentId, receiver)).responses[0].available, true)
    }
    const attendance = { documentId, assignmentId: delegated.recipients[0].id, requestKey: 'attend', responseDocumentId: null }
    await assert.rejects(repository.attendAssignment(attendance, stranger), { status: 403 })
    assert.deepEqual((await reopened.loadInbox(specialist)).dispatches.map(record => record.id), [delegated.id])
    assert.equal((await repository.attendAssignment(attendance, specialist)).assignment.status, 'ATENDIDO')
    assert.equal((await repository.reconcileAttention(attendance, specialist)).outcome, 'CONFIRMED')
    await repository.attendAssignment({ ...attendance, assignmentId: root.recipients[0].id, requestKey: 'attend-head' }, head)
    const readOriginal = async () => (await listInstitutionalEmitted(settings, sender, transport)).documents.find(node => node.id === documentId)
    assert.equal((await readOriginal()).closedInterventions, undefined)
    const store = createAlfrescoClosureStore(settings, { withDocument: repository.withDocument, fetchImpl: transport })
    const engine = createAlfrescoOrdinaryClosureEngine(settings, { store, fetchImpl: transport,
      institutionalProvider: createClosureAuthority(settings, transport), placement: createClosurePlacement(settings, transport) })
    const envelope = JSON.parse(f.nodes.get(documentId).properties['gd:asignaciones'])
    const decision = { documentId, scope: { type: 'dependency', dependency: scope }, expectedEnvelopeRevision: envelope.revision,
      requestKey: 'close', reason: 'Fixture de cierre' }
    const { process } = await engine.decide(decision, receiver)
    assert.equal(process.state, 'CERRADA')
    assert.equal((await engine.reconcile(decision, receiver)).repeated, true)
    assert.equal(await repository.readInstitutionalReceipt(documentId, receiver), null)
    assert.deepEqual(f.children.get(office.cerrados), [documentId])
    assert.deepEqual(f.children.get(parentId), [documentId])
    const closedOriginal = await readOriginal()
    assert.equal(closedOriginal.id, documentId)
    assert.equal(closedOriginal.parentId, parentId)
    assert.deepEqual(closedOriginal.closedInterventions, [{ dependency: scope, at: process.at, actorUserId: receiver.alfresco.id }])
    const closedEnvelope = JSON.parse(f.nodes.get(documentId).properties['gd:asignaciones'])
    for (const key of ['dispatches', 'history', 'responses']) assert.deepEqual(closedEnvelope[key], envelope[key])
    assert.deepEqual(f.nodes.get(documentId).permissions, permissions)
    assert.equal(f.nodes.get(documentId).properties['gd:estado'], undefined)
    assert.equal(changes.filter(change => change === 'unlink-reception').length, 1)
  }
}
