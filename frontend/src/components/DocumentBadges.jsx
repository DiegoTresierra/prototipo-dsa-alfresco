import { documentPriority, documentStatusLabel } from '../utils/documentViews'

/* eslint-disable react/prop-types */
export function DocumentBadges({ document, showStatus = false }) {
  if (showStatus) return <span className="status-label">{documentStatusLabel(document.status)}</span>
  const priority = documentPriority(document.priority)
  return <span className={'inbox-priority inbox-priority--' + priority.className} title={document.prioritySource === 'browser'
    ? 'Prioridad seleccionada al enviar, guardada en este navegador' : undefined}>{priority.label}</span>
}
