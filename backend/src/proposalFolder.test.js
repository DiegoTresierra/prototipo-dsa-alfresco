import test from 'node:test'
import assert from 'node:assert/strict'
import { proposalOriginalFolders, resolveProposalFolder } from './proposalFolder.js'

const settings = () => ({
  officeInboxNodeIds: {
    AREA: { borradores: 'area-drafts', emitidos: 'area-emitted', porAtender: 'area-received' },
    NUEVA: { borradores: 'new-drafts', emitidos: 'new-emitted', porAtender: 'new-received' },
  },
  proposalFolderNodeIds: { AREA: 'area-drafts' },
})

test('existing and dynamic offices can use their own Borradores with or without a separate mapping', () => {
  const config = settings()
  assert.equal(resolveProposalFolder(config, 'area'), 'area-drafts')
  assert.equal(resolveProposalFolder(config, 'NUEVA'), 'new-drafts')
  assert.deepEqual(proposalOriginalFolders(config, 'AREA'), ['area-emitted', 'area-received'])
})

test('legacy dedicated folders still work, but received, emitted and cross-office folders are rejected', () => {
  const config = settings()
  config.proposalFolderNodeIds.AREA = 'dedicated-legacy-folder'
  assert.equal(resolveProposalFolder(config, 'AREA'), 'dedicated-legacy-folder')
  for (const invalid of ['area-received', 'area-emitted', 'new-drafts', 'new-emitted']) {
    config.proposalFolderNodeIds.AREA = invalid
    assert.equal(resolveProposalFolder(config, 'AREA'), null)
  }
  config.proposalFolderNodeIds.AREA = 'new-drafts'
  assert.equal(resolveProposalFolder(config, 'NUEVA'), null)
  assert.equal(resolveProposalFolder(config, 'UNREGISTERED'), null)
})
