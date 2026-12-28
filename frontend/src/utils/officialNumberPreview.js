const normalize = value => String(value || '').trim().toLocaleUpperCase('es-PE')
const positiveInteger = value => {
  const text = String(value ?? '')
  if (!/^[1-9][0-9]*$/.test(text)) return null
  const number = Number(text)
  return Number.isSafeInteger(number) ? number : null
}

export function summarizeOfficialSeries(emitted, { documentCode, documentType, cycle, dependencyId }) {
  const targetCode = String(documentCode || '').trim()
  const targetType = normalize(documentType)
  const targetCycle = Number(cycle)
  if (!targetCode || !targetType || !Number.isSafeInteger(targetCycle) || targetCycle < 1 ||
      emitted?.source !== 'alfresco' || emitted.semantics !== 'institutional-originals' ||
      emitted.accessScope !== 'dependency' || !Array.isArray(emitted.documents) ||
      !Array.isArray(emitted.documentErrors) || emitted.documentErrors.length ||
      dependencyId && normalize(emitted.dependency) !== normalize(dependencyId)) return { status: 'pending' }

  let last = 0
  const usedNumbers = new Set()
  for (const document of emitted.documents) {
    const code = document?.documentIdentity?.officialIssuer?.documentCode || document?.issuerCode
    const recordCycle = positiveInteger(document?.documentYear)
    // The emitted endpoint includes all readable files in the dependency. A
    // different verified code or cycle cannot consume this series. Missing
    // identity data that could belong to it makes the projection incomplete.
    if (typeof code === 'string' && code && code !== targetCode) continue
    if (typeof code === 'string' && code === targetCode && recordCycle !== null && recordCycle !== targetCycle) continue
    if (document?.documentIdentity?.emissionStatus !== 'recorded' || code !== targetCode || recordCycle === null) {
      return { status: 'pending' }
    }
    const recordType = normalize(document.documentType)
    if (recordType && recordType !== targetType) continue
    const number = positiveInteger(document.originalConsecutive)
    if (number === null || usedNumbers.has(number)) return { status: 'pending' }
    usedNumbers.add(number)
    last = Math.max(last, number)
  }
  if (!Number.isSafeInteger(last + 1)) return { status: 'pending' }
  return { status: 'verified', last, next: last + 1 }
}

export function formatOfficialDocumentName({ documentType, number, cycle, code }) {
  const value = positiveInteger(number)
  const year = positiveInteger(cycle)
  if (!String(documentType || '').trim() || value === null || year === null || !String(code || '').trim()) return ''
  return `${String(documentType).trim().toLocaleUpperCase('es-PE')} N° ${String(value).padStart(4, '0')}-${year}-${String(code).trim()}`
}
