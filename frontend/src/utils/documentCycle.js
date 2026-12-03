export function getDocumentCycleYear(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Lima',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  }).formatToParts(date)

  const value = type => Number(
    parts.find(part => part.type === type)?.value
  )

  const year = value('year')

  return String(
    value('month') === 1 && value('day') === 1
      ? year - 1
      : year
  )
}