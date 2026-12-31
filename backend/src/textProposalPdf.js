// The existing proposal reader and approval receipts require a versioned PDF.
// Keep the exact text in cm:description and in the PDF's accessible text.
export function textProposalPdf(text) {
  const lines = text.split(/\r\n?|\n/).flatMap(line => {
    const chars = [...line.replaceAll('\t', '    ')]
    return chars.length ? Array.from({ length: Math.ceil(chars.length / 84) }, (_, index) => chars.slice(index * 84, index * 84 + 84).join('')) : ['']
  })
  const objects = ['', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>']
  const pages = []
  for (let index = 0; index < lines.length; index += 48) {
    const page = objects.length + 1
    pages.push(page)
    const stream = ['BT /F1 11 Tf 14 TL 48 785 Td', ...lines.slice(index, index + 48).map(line => {
      const visible = Buffer.from([...line].map(char => /^[\x20-\x7e\xa0-\xff]$/.test(char) ? char : '?').join(''), 'latin1').toString('hex')
      const exact = Buffer.from(line, 'utf16le').swap16().toString('hex')
      return `/Span << /ActualText <FEFF${exact}> >> BDC <${visible}> Tj EMC T*`
    }), 'ET'].join('\n')
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${page + 1} 0 R >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`)
  }
  objects[0] = '<< /Type /Catalog /Pages 2 0 R >>'
  objects[1] = `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map(id => `${id} 0 R`).join(' ')}] >>`
  let pdf = '%PDF-1.4\n'
  const offsets = ['0000000000 65535 f \n']
  for (const [index, object] of objects.entries()) {
    offsets.push(`${String(pdf.length).padStart(10, '0')} 00000 n \n`)
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
  }
  return Buffer.from(`${pdf}xref\n0 ${offsets.length}\n${offsets.join('')}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`)
}
