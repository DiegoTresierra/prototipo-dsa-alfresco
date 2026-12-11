import test from 'node:test'
import assert from 'node:assert/strict'
import { createOfficialDrafts } from './officialDrafts.js'
import { createOfficialEmissionService } from './officialEmissionService.js'
import { createAlfrescoDispatchRepository } from './alfrescoDispatchRepository.js'
import { officialFixture } from './testFixtures/officialEmission.js'

test('authored draft has no number, formalizes in place, and reconciles a lost metadata PUT', async t => {
  const f = officialFixture(t)
  f.service.release()
  const folderId = 'private-drafts', id = 'draft-fixture'
  f.settings.officialEmission.draftFolders = { DSA: folderId }
  f.settings.officialEmission.directTypes = { DSA: ['OFICIO'] }
  const session = f.session()
  let stored, createCount = 0, stampCount = 0, loseStamp = true
  const file = Buffer.from('%PDF-1.7 draft fixture')
  const updatedFile = Buffer.from('%PDF-1.7 revised fixture')
  let versionComment, versionPuts = 0
  const acl = { isInheritanceEnabled: true, inherited: [{ authorityId: 'GROUP_DTI', name: 'Consumer', accessStatus: 'ALLOWED' }] }
  const json = (value, status) => Response.json(value, { status })
  const fetch = async (url, options) => {
    const parsed = new URL(url), base = parsed.pathname.split('/nodes/')[1]
    assert.equal(parsed.hostname, 'official.invalid')
    if (base === folderId && options.method === 'GET') {
      if (parsed.searchParams.has('relativePath')) return stored ? json({ entry: stored }) : json({}, 404)
      return json({ entry: { id: folderId, isFolder: true, allowableOperations: ['create'] } })
    }
    if (base === folderId + '/children' && options.method === 'POST') {
      createCount++
      const form = options.body
      assert.equal(form.get('gd:numero'), null)
      assert.equal(form.get('overwrite'), 'false')
      assert.deepEqual(Buffer.from(await form.get('filedata').arrayBuffer()), file)
      stored = { id, name: form.get('name'), isFile: true, nodeType: 'cm:content', parentId: folderId, createdByUser: session.alfresco,
        aspectNames: JSON.parse(form.get('aspectnames')), permissions: acl, allowableOperations: ['update'],
        content: { mimeType: 'application/pdf', sizeInBytes: file.length }, properties: {
          'cm:title': form.get('cm:title'), 'cm:description': form.get('cm:description'), 'gd:tipoDocumental': form.get('gd:tipoDocumental'),
          'cm:versionLabel': '1.0', 'cm:autoVersion': true, 'cm:autoVersionOnUpdateProps': false,
        } }
      f.nodes.set(id, stored)
      return json({ entry: stored }, 201)
    }
    if (base === id + '/content' && options.method === 'PUT') {
      versionPuts++
      assert.deepEqual(options.body, updatedFile)
      versionComment = parsed.searchParams.get('versionComment')
      stored.properties['cm:versionLabel'] = '1.1'
      throw new Error('simulated version timeout after write')
    }
    if (base === id + '/versions/1.1') return json({ entry: { id: '1.1', versionComment } })
    if (base === id + '/versions/1.0/content') return new Response(file)
    if (base === id + '/versions/1.1/content') return new Response(updatedFile)
    if (base === id + '/content') return new Response(versionComment ? updatedFile : file)
    if (base === id && options.method === 'PUT') {
      stampCount++
      const body = JSON.parse(options.body)
      assert.deepEqual(Object.keys(body).sort(), ['aspectNames', 'properties'])
      Object.assign(stored.properties, body.properties)
      stored.aspectNames = body.aspectNames
      if (loseStamp) { loseStamp = false; throw new Error('simulated timeout after stamp') }
      return json({ entry: stored })
    }
    if (base === 'DSA-emitted/children' && options.method === 'GET') {
      const response = await f.fetch(url, options)
      const data = await response.json()
      for (const { entry } of data.list.entries) if (entry.id === id) entry.association.isPrimary = false
      return json(data)
    }
    return f.fetch(url, options)
  }
  const { withDocument: queue } = createAlfrescoDispatchRepository(f.settings, fetch)
  const fsDrafts = createOfficialDrafts(f.settings, fetch, queue)
  const form = new FormData()
  form.set('filedata', new Blob([file], { type: 'application/pdf' }), 'fixture.pdf')
  form.set('cm:title', 'Borrador de ensayo')
  form.set('documentType', 'OFICIO')
  const requested = new Response(form)
  const raw = Buffer.from(await requested.arrayBuffer())
  const create = () => fsDrafts.create(session, 'draft-key', raw, requested.headers.get('content-type'))
  const draft = await create()
  assert.equal(draft.id, id)
  assert.equal((await create()).id, id)
  assert.equal(stored.properties['gd:numero'], undefined)
  assert.equal(createCount, 1)

  const revision = { id, expectedVersion: '1.0', requestKey: 'version-key', bytes: updatedFile }
  assert.equal((await fsDrafts.revise(session, revision)).versionId, '1.1')
  assert.equal((await fsDrafts.revise(session, revision)).versionId, '1.1')
  assert.equal(versionPuts, 1)
  const service = createOfficialEmissionService(f.settings, fetch, () => f.clock.now, queue)
  f.beforeCleanup(() => service.release())
  const input = { documentId: id, expectedVersionId: '1.1', requestKey: 'formalize-fixture', documentPeriod: '2026 - II', priority: 'Normal', recipientDependency: 'DTI', receiptCategory: 'por-atender' }
  await assert.rejects(service.formalizeDraft(f.session('DSA', 'other'), input), /OFFICIAL_DRAFT_SCOPE_DENIED/)
  await assert.rejects(service.formalizeDraft(session, { ...input, expectedVersionId: '2.0' }), /OFFICIAL_DRAFT_POLICY_OR_VERSION_CHANGED/)
  f.settings.officialEmission.directTypes.DSA = []
  await assert.rejects(service.formalizeDraft(session, input), /OFFICIAL_DRAFT_POLICY_OR_VERSION_CHANGED/)
  f.settings.officialEmission.directTypes.DSA = ['OFICIO']
  let releaseDispatch
  const holdDispatch = new Promise(resolve => { releaseDispatch = resolve })
  let entered
  const dispatchEntered = new Promise(resolve => { entered = resolve })
  const dispatchTurn = queue(id.toUpperCase(), async () => { entered(); await holdDispatch })
  await dispatchEntered
  const issuing = service.formalizeDraft(session, input)
  const uncertain = assert.rejects(issuing, /NUMBERING_RESULT_UNCERTAIN/)
  try {
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(stampCount, 0)
  } finally {
    releaseDispatch()
  }
  await dispatchTurn
  await uncertain
  assert.equal(stored.properties['gd:numero'], '1')
  assert.ok(!f.children.get('DSA-emitted').includes(id))
  const result = await service.formalizeDraft(session, input)
  assert.equal(result.emittedEntry.id, id)
  assert.equal(result.receivedEntry.id, id)
  assert.deepEqual(f.children.get('DTI-attention'), [id])
  assert.equal(stampCount, 1)
  assert.equal(createCount, 1)
  assert.equal(result.emittedEntry.parentId, folderId)
  assert.equal(result.emittedEntry.properties['cm:versionLabel'], '1.1')
  assert.deepEqual(result.emittedEntry.permissions, acl)
  await assert.rejects(service.formalizeDraft(session, { ...input, priority: 'Urgente' }), /NUMBERING_RETRY_CONFLICT/)
  assert.deepEqual(f.children.get('DSA-emitted'), [id])
})
