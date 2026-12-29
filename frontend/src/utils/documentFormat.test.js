import test from 'node:test'
import assert from 'node:assert/strict'
import { formatDocumentDate, formatDocumentTimestamp } from './documentFormat.js'

test('formats timestamps in Peru time and preserves date-only records without inventing a time', () => {
  const timestamp = formatDocumentTimestamp('2026-12-29T15:30:00.000Z')
  assert.match(timestamp, /29\/12\/26/)
  assert.match(timestamp, /10:30/)
  assert.doesNotMatch(timestamp, /15:30/)
  assert.equal(formatDocumentTimestamp('2026-12-29'), formatDocumentDate('2026-12-29'))
  assert.doesNotMatch(formatDocumentTimestamp('2026-12-29'), /\d{1,2}:\d{2}/)
})
