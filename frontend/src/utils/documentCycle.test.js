import test from 'node:test'
import assert from 'node:assert/strict'
import { getDocumentCycleYear } from './documentCycle.js'

test('Lima keeps the previous cycle through Jan 1 and starts the new cycle at midnight Jan 2', () => {
  assert.equal(getDocumentCycleYear(new Date('2027-01-01T04:59:59Z')), '2026')
  assert.equal(getDocumentCycleYear(new Date('2027-01-02T04:59:59Z')), '2026')
  assert.equal(getDocumentCycleYear(new Date('2027-01-02T05:00:00Z')), '2027')
})
