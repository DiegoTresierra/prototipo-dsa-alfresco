import test from 'node:test'
import assert from 'node:assert/strict'
import { publicNodeProperty, publishedResponses, responseOptions, verifyFinalResponse } from './finalResponse.js'

const envelope = {
  responses: [{ documentId: 'summary', emitterDependency: 'dsa', emittedByUserId: 'director' }],
  dispatches: [{ recipients: [{ id: 'a', status: 'ATENDIDO', dependency: 'dsa', responses: [
    { documentId: 'superseded', contentSha256: 'previous', supersededBy: 'current', emitterDependency: 'dsa' },
    { documentId: 'current', contentSha256: 'approved', emitterDependency: 'dsa', emittedByUserId: 'author' },
  ] }] }],
  reviewProcesses: [{ id: 'p', assignmentId: 'a', authorUserId: 'author', dependency: 'dsa', state: 'APROBADA',
    snapshot: { versionId: '1.1', contentSha256: 'approved' },
    events: [{ id: 'e', action: 'ELEVATE', actorUserId: 'head', reason: 'Resumen',
      review: { snapshot: { versionId: '1.1' }, hideMessage: true } }] }],
}
const verify = value => verifyFinalResponse(value, envelope, 'dsa', 'director', async () => 'private')
const finalResponse = { message: '', documentIds: ['summary'], messages: [{ id: 'e', text: 'Resumen' }] }

test('only the approved current document and allowed messages are selectable', async () => {
  const options = responseOptions(envelope, 'dsa', 'director')
  assert.deepEqual(options.documents.map(d => d.id), ['summary', 'current'])
  assert.deepEqual(options.messages.map(m => m.id), ['e'])
  await verify(finalResponse)
  await verify({ message: 'Atendido', messages: [], documentIds: [] })
  for (const change of [{ documentIds: [] }, { documentIds: ['current'] }, { documentIds: ['summary', 'superseded'] },
    { messages: [{ id: 'p', text: 'private' }] }, { messages: [{ id: 'e', text: 'edited' }] }]) {
    await assert.rejects(verify({ ...finalResponse, ...change }), /INVALID_FINAL_RESPONSE/)
  }
})
test('publication requires committed closure and omits internal messages and hidden documents', () => {
  const op = { processId: 'c', dependency: 'dsa', phase: 'PREPARED', executionMode: 'ALFRESCO', finalResponse }
  const source = { closureOperations: [op], closureProcesses: [{ id: 'c', state: 'CERRADA' }] }
  assert.deepEqual(publishedResponses(source), [])
  op.phase = 'COMMITTED'
  const [published] = publishedResponses(source)
  assert.deepEqual(published.documentIds, ['summary'])
  assert.deepEqual(published.messages, ['Resumen'])
})

test('a node response cannot leak the internal review journal through raw Alfresco properties', () => {
  const properties = { 'gd:asignaciones': JSON.stringify({ schemaVersion: 1, documentId: 'd', ...envelope, officialEmissions: [] }) }
  const out = JSON.parse(JSON.stringify({ properties }, publicNodeProperty))
  assert.deepEqual(JSON.parse(out.properties['gd:asignaciones']), { schemaVersion: 1, documentId: 'd', officialEmissions: [] })
})
