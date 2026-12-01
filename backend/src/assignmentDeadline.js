import { RESPONSE_TIME_LIMITS } from './responseTimesService.js'

export const DEADLINE_PRIORITIES = Object.freeze({ Normal: 'NORMAL', Alta: 'ALTA', Urgente: 'URGENTE' })
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const NEAR_DEADLINE_REMAINING_RATIO = 0.2
const lima = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Lima', year: 'numeric', month: '2-digit', day: '2-digit' })
const datePattern = /^\d{4}-\d{2}-\d{2}$/
const businessDays = 'LIMA_BUSINESS_DAYS_V1'
const commonKeys = ['priority', 'value', 'unit', 'startedAt', 'configRevision', 'configSource']
const configError = () => Object.assign(new Error('ASSIGNMENT_DEADLINE_CONFIGURATION_INVALID'), { status: 503 })

function isDate(value) {
  if (typeof value !== 'string' || !datePattern.test(value)) return false
  const time = Date.parse(value)
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
}

function businessDueDate(startedAt, value) {
  // Advance abstract calendar dates in UTC. Only the assignment instant is converted to Lima.
  let day = Date.parse(lima.format(new Date(startedAt)))
  while (value > 0) {
    day += DAY
    const date = new Date(day)
    if (date.getUTCDay() >= 1 && date.getUTCDay() <= 5) value--
  }
  return new Date(day).toISOString().slice(0, 10)
}

export function isValidDeadlineSnapshot(snapshot, priority) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot) ||
      !Object.values(DEADLINE_PRIORITIES).includes(snapshot.priority) ||
      (priority !== undefined && snapshot.priority !== DEADLINE_PRIORITIES[priority]) ||
      !Number.isSafeInteger(snapshot.value) || snapshot.value < 1 || !(snapshot.value <= RESPONSE_TIME_LIMITS[snapshot.unit]) ||
      typeof snapshot.startedAt !== 'string' || !Number.isFinite(Date.parse(snapshot.startedAt)) ||
      (snapshot.configRevision !== null && typeof snapshot.configRevision !== 'string') ||
      !['DEFAULT', 'ALFRESCO'].includes(snapshot.configSource)) return false
  const keys = Object.keys(snapshot)
  if (snapshot.method === businessDays) {
    return snapshot.unit === 'DIAS' && keys.every(key => [...commonKeys, 'method', 'dueDate', 'calendar'].includes(key)) &&
      isDate(snapshot.dueDate) && snapshot.calendar === 'PROVISIONAL' &&
      snapshot.dueDate === businessDueDate(snapshot.startedAt, snapshot.value)
  }
  // Existing elapsed-time snapshots, including older DIAS, keep their original dueAt.
  const duration = snapshot.value * (snapshot.unit === 'HORAS' ? HOUR : DAY)
  return keys.every(key => [...commonKeys, 'dueAt', 'initialDurationMs'].includes(key)) &&
    snapshot.initialDurationMs === duration && Date.parse(snapshot.dueAt) === Date.parse(snapshot.startedAt) + duration
}

export function createDeadlineSnapshot({ priority, startedAt, settings }) {
  const normalizedPriority = DEADLINE_PRIORITIES[priority]
  const configured = settings?.values?.find(entry => entry.priority === normalizedPriority)
  if (!normalizedPriority || !configured || !Number.isSafeInteger(configured.value) || configured.value < 1 ||
      !(configured.value <= RESPONSE_TIME_LIMITS[configured.unit]) || !Number.isFinite(Date.parse(startedAt))) throw configError()
  const { value, unit } = configured
  const base = { priority: normalizedPriority, value, unit, startedAt,
    configRevision: settings.revision ?? null, configSource: settings.source }
  if (unit === 'HORAS') {
    const initialDurationMs = value * HOUR
    return { ...base, initialDurationMs, dueAt: new Date(Date.parse(startedAt) + initialDurationMs).toISOString() }
  }
  return { ...base, method: businessDays, dueDate: businessDueDate(startedAt, value), calendar: 'PROVISIONAL' }
}

export function evaluateAssignmentDeadline(assignment, now = Date.now()) {
  const snapshot = assignment?.deadlineSnapshot
  const finalStatus = ['ATENDIDO', 'ANULADO'].includes(assignment?.status) ? assignment.status : null
  if (!isValidDeadlineSnapshot(snapshot)) return { status: finalStatus || 'SIN_PLAZO_REGISTRADO' }
  if (snapshot.method === businessDays) {
    const today = lima.format(now)
    return { dueDate: snapshot.dueDate, calendarSource: snapshot.calendar,
      status: finalStatus || (today > snapshot.dueDate ? 'VENCIDO' : today === snapshot.dueDate ? 'ULTIMO_DIA' : 'EN_PLAZO') }
  }
  const remainingMs = Date.parse(snapshot.dueAt) - now
  return { dueAt: snapshot.dueAt, legacyDays: snapshot.unit === 'DIAS',
    status: finalStatus || (remainingMs <= 0 ? 'VENCIDO' : remainingMs <= snapshot.initialDurationMs * NEAR_DEADLINE_REMAINING_RATIO ? 'POR_VENCER' : 'EN_PLAZO') }
}

// Attach a read-only, backend-evaluated deadline projection to API records.
// The persisted deadlineSnapshot is left untouched for audit and legacy compatibility.
export function projectDispatchDeadlines(dispatches, now = Date.now()) {
  return (dispatches || []).map(dispatch => ({
    ...dispatch,
    recipients: (dispatch.recipients || []).map(assignment => ({
      ...assignment,
      deadline: evaluateAssignmentDeadline(assignment, now),
    })),
  }))
}
