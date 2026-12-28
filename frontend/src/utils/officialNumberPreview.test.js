import assert from 'node:assert/strict'
import test from 'node:test'
import { formatOfficialDocumentName, summarizeOfficialSeries } from './officialNumberPreview.js'

const emitted = documents => ({ source: 'alfresco', semantics: 'institutional-originals', accessScope: 'dependency',
  dependency: 'DSA', documentErrors: [], documents })
const record = (id, { code = 'DSA', type = 'Oficio', cycle = 2026, number = '4' } = {}) => ({
  id, documentIdentity: { emissionStatus: 'recorded', officialIssuer: { documentCode: code } },
  issuerCode: code, documentType: type, documentYear: cycle, originalConsecutive: number,
})

test('series preview uses only the verified emitter, type and cycle and treats legacy untyped records as a floor', () => {
  const result = summarizeOfficialSeries(emitted([
    record('matching', { number: '7' }),
    record('other-type', { type: 'Memorando', number: '90' }),
    record('other-code', { code: 'DSA-UNIT', number: '200' }),
    record('other-cycle', { cycle: 2025, number: '500' }),
    { ...record('legacy-floor', { number: '12' }), documentType: '' },
  ]), { documentCode: 'DSA', documentType: 'Oficio', cycle: 2026, dependencyId: 'dsa' })
  assert.deepEqual(result, { status: 'verified', last: 12, next: 13 })
})

test('complete empty series previews zero and one, while incomplete coverage remains pending', () => {
  assert.deepEqual(summarizeOfficialSeries(emitted([]), { documentCode: 'DSA', documentType: 'Oficio', cycle: 2026, dependencyId: 'DSA' }),
    { status: 'verified', last: 0, next: 1 })
  assert.deepEqual(summarizeOfficialSeries({ ...emitted([]), accessScope: 'own' },
    { documentCode: 'DSA', documentType: 'Oficio', cycle: 2026, dependencyId: 'DSA' }), { status: 'pending' })
  assert.deepEqual(summarizeOfficialSeries({ ...emitted([]), documentErrors: [{ error: 'READ_FAILED' }] },
    { documentCode: 'DSA', documentType: 'Oficio', cycle: 2026, dependencyId: 'DSA' }), { status: 'pending' })
})

test('ambiguous records and malformed series evidence never produce a guessed preview', () => {
  const input = { documentCode: 'DSA', documentType: 'Oficio', cycle: 2026, dependencyId: 'DSA' }
  assert.deepEqual(summarizeOfficialSeries(emitted([record('one', { number: '4' }), record('two', { number: '4' })]), input), { status: 'pending' })
  assert.deepEqual(summarizeOfficialSeries(emitted([record('malformed', { number: '0' })]), input), { status: 'pending' })
  assert.deepEqual(summarizeOfficialSeries(emitted([{ ...record('unknown'), documentIdentity: { emissionStatus: 'unverified' } }]), input), { status: 'pending' })
})

test('official document name is formatted from confirmed values and zero pads the estimate', () => {
  assert.equal(formatOfficialDocumentName({ documentType: 'Oficio', number: 1, cycle: 2026, code: 'DSA' }), 'OFICIO N° 0001-2026-DSA')
  assert.equal(formatOfficialDocumentName({ documentType: 'Oficio', number: 10000, cycle: 2026, code: 'DSA' }), 'OFICIO N° 10000-2026-DSA')
  assert.equal(formatOfficialDocumentName({ documentType: 'Oficio', number: 1, cycle: 2026, code: '' }), '')
})
