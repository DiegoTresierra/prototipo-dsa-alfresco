import { documentPriority } from '../utils/documentViews'

/* eslint-disable react/prop-types */
const eventLabels = {
  'assignment-created': 'Encargo registrado',
  'deadline-near': 'Encargo próximo a vencer',
  'deadline-overdue': 'Encargo vencido',
  'assignment-attended': 'Encargo atendido',
}

function formatDetectedAt(value, type) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const day = new Intl.DateTimeFormat('es-PE', { timeZone: 'UTC', dateStyle: 'medium' }).format(new Date(`${value}T00:00:00Z`))
    return `${eventLabels[type] || 'Documento creado'} ${day}`
  }
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return 'Fecha no disponible'
  const label = eventLabels[type] || 'Documento creado'
  return `${label} ${date.toLocaleString('es-PE', { timeZone: 'America/Lima', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}`
}

function formatDeadline(deadline) {
  if (deadline?.dueDate) return new Intl.DateTimeFormat('es-PE', { timeZone: 'UTC', dateStyle: 'short' }).format(new Date(`${deadline.dueDate}T00:00:00Z`))
  if (deadline?.dueAt) return new Intl.DateTimeFormat('es-PE', { timeZone: 'America/Lima', dateStyle: 'short', timeStyle: 'short' }).format(new Date(deadline.dueAt))
  return ''
}

function deadlineStatusLabel(status) {
  return ({ EN_PLAZO: 'En plazo', ULTIMO_DIA: 'Último día', POR_VENCER: 'Por vencer', VENCIDO: 'Vencido', ATENDIDO: 'Atendido', ANULADO: 'Anulado', SIN_PLAZO_REGISTRADO: 'Sin plazo verificable' })[status] || 'Sin plazo verificable'
}

export function NotificationList({ notifications, onViewDocument, emptyMessage = 'No se detectaron documentos nuevos desde la última consulta guardada.' }) {
  if (notifications.length === 0) return <p className="notification-list__empty">{emptyMessage}</p>

  return (
    <ul aria-label="Documentos detectados recientemente" className="notification-list">
      {notifications.map((notification) => {
        const priority = documentPriority(notification.priority)
        const eventTitle = eventLabels[notification.type]
        const dueDate = formatDeadline(notification.deadline)
        return (
          <li className={`notification-item${notification.isRead ? ' notification-item--read' : ' notification-item--unread'}`} key={notification.id}>
            <div className="notification-item__top">
              <span className={`notification-item__state${notification.isRead ? ' notification-item__state--read' : ''}`}>{notification.isRead ? 'Revisado en este navegador' : 'Sin revisar'}</span>
              <span className={`inbox-priority inbox-priority--${priority.className}`}>{priority.label}</span>
            </div>
            <h3>{eventTitle ? `${eventTitle} · ` : 'Documento en bandeja · '}{notification.title || 'Documento sin título'}</h3>
            {notification.sender && <p className="notification-item__sender">De {notification.sender}</p>}
            {notification.deadline && <p className="notification-item__deadline">{deadlineStatusLabel(notification.deadline.status)}{dueDate ? ` · Fecha límite: ${dueDate}` : ''}</p>}
            <time className="notification-item__time" dateTime={notification.detectedAt}>{formatDetectedAt(notification.detectedAt, notification.type)}</time>
            <button className="notification-item__open" onClick={() => onViewDocument(notification)} type="button">Ver documento</button>
          </li>
        )
      })}
    </ul>
  )
}
