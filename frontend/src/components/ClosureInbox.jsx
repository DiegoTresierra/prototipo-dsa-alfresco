import { useState } from 'react'
import { getClosureInbox } from '../api/alfresco'
import { useAssignmentInbox } from '../hooks/useAssignmentInbox'
import { ClosurePanel } from './ClosurePanel'
import './ClosureInbox.css'
import { RelatedResponses } from './RelatedResponses'
import { AssignmentDialog } from './AssignmentDialog'
import { ResponseProposals } from './ResponseProposals'

/* eslint-disable react/prop-types */
export function ClosureInbox({ actorId, allowed, csrfToken, scopeKey }) {
  const inbox = useAssignmentInbox({ active: allowed, allowed, loadInbox: getClosureInbox, scopeKey })
  return <ClosureInboxView actorId={actorId} inbox={inbox} allowed={allowed} csrfToken={csrfToken} />
}

const sections = { review: 'Por revisar', closed: 'Cerrados', waiting: 'En atención' }
function sectionOf({ closure }) {
  if (closure.category === 'CERRADAS') return 'closed'
  return closure.work?.stage || (closure.category === 'APTAS' ? 'review' : 'waiting')
}

function statusOf(c) {
  if (c.category === 'CERRADAS') return 'Cerrado'
  if (c.uncertain || c.evaluationFailed || c.pendingOperation) return 'Requiere verificación'
  if (c.work?.pending) return 'Faltan respuestas'
  if (c.work?.reviewing) return 'Revisar respuestas'
  if (c.work?.total === 0) return 'Sin encargos activos'
  if (c.placementBlockReason || c.evaluation.blockingReasons.length) return 'Revisar requisitos'
  return 'Encargos atendidos'
}

const date = value => value && Number.isFinite(Date.parse(value))
  ? new Date(value).toLocaleDateString('es-PE', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'

export function ClosureInboxView({ actorId, inbox, allowed, csrfToken, initialCategory = 'review' }) {
  const [selectedId, setSelectedId] = useState('')
  const [section, setSection] = useState(initialCategory)
  const [query, setQuery] = useState('')
  const complete = inbox.complete === true && !inbox.error && !inbox.loading && !inbox.refreshing
  const documents = inbox.documents || []
  const selected = documents.find(d => d.id === selectedId)
  const closed = section === 'closed'
  const normalize = value => value.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  const search = normalize(query.trim())
  const visible = documents.filter(d => sectionOf(d) === section && normalize(
    [d.subject, d.documentNumber, d.attachmentName, ...d.closure.responsibleUserIds].join(' ')).includes(search))
    .sort((a, b) => String(b.closure.closedAt || b.createdAt || '').localeCompare(String(a.closure.closedAt || a.createdAt || '')))
  if (!allowed) return <p role="alert">Esta bandeja requiere permisos de Dirección.</p>
  return <section className="received-inbox closure-inbox" aria-label="Cierres">
    <header className="received-inbox__header">
      <div><p className="breadcrumb">Gestión documental</p><h1>Cierres</h1>
        <p className="received-inbox__intro">Revisa las respuestas de tu dependencia y consulta los cierres registrados.</p>
      </div>
      <button type="button" className="button-secondary" disabled={inbox.loading || inbox.refreshing} onClick={inbox.refresh}>
        {inbox.refreshing ? 'Actualizando…' : 'Actualizar bandeja'}
      </button>
    </header>
    <div className="closure-toolbar">
      <div className="closure-sections" role="group" aria-label="Estado de los documentos">
        {Object.entries(sections).map(([id, label]) => <button type="button" aria-pressed={section === id} key={id}
          onClick={() => { setSection(id); setSelectedId(''); setQuery('') }}>
          {label}{complete && <span>{documents.filter(d => sectionOf(d) === id).length}</span>}
        </button>)}
      </div>
      <input type="search" aria-label="Buscar en la sección" placeholder="Asunto, número o responsable" value={query} onChange={e => setQuery(e.target.value)} />
    </div>
    {inbox.loading && <p role="status">Consultando documentos y encargos…</p>}
    {inbox.error && <p role="alert">No se pudo actualizar la bandeja. {inbox.error}</p>}
    {!inbox.loading && !inbox.error && !inbox.refreshing && !complete && <p role="alert">Información parcial. Algunos documentos no se pudieron verificar.</p>}
    {visible.length > 0 && <div className="table-scroll"><table className="document-table">
      <thead><tr><th>Documento</th><th>Responsables</th><th>{closed ? 'Cerrado por' : 'Encargos'}</th>
        <th>{closed ? 'Fecha de cierre' : 'Estado'}</th><th>Acción</th></tr></thead>
      <tbody>{visible.map(d => {
        const c = d.closure
        const summary = c.evaluation.summary
        const attended = c.work?.attended ?? summary?.attended
        const total = c.work?.total ?? summary?.exigible
        return <tr key={c.key}>
          <td><strong>{d.subject || d.attachmentName}</strong>
            <small>{d.documentNumber || (d.subject !== d.attachmentName ? d.attachmentName : '')}</small>
            {!closed && <small>{date(d.createdAt)}</small>}</td>
          <td>{c.responsibleUserIds.join(', ') || 'Sin asignación'}</td>
          <td>{closed ? c.closedBy : total ? <>{attended} de {total} atendidos
            {c.work?.reviewing > 0 && <small>{c.work.reviewing} por aprobar</small>}</> : '—'}</td>
          <td>{closed ? date(c.closedAt) : <span className="closure-status">{statusOf(c)}</span>}</td>
          <td><button className="button-secondary" type="button" disabled={Boolean(inbox.error)} onClick={() => setSelectedId(d.id)}>
            {closed ? 'Ver cierre' : section === 'review' ? 'Revisar' : 'Ver detalle'}
          </button></td>
        </tr>
      })}</tbody>
    </table></div>}
    {!visible.length && !complete && !inbox.loading && !inbox.refreshing && !inbox.error && <p className="closure-empty">No hay coincidencias entre los documentos verificados. Actualiza la bandeja para reintentar la consulta.</p>}
    {!visible.length && complete && <p className="closure-empty">{search ? 'No hay resultados para esta búsqueda.' :
      closed ? 'No hay documentos cerrados.' : section === 'review' ? 'No hay documentos pendientes de revisión por Dirección.' : 'No hay documentos en atención.'}</p>}
    {selected && !inbox.error && <AssignmentDialog key={selected.closure.key} document={selected}
      onClose={() => setSelectedId('')} initialTab={selected.closure.work?.reviewing ? 'review' : 'close'}
      summary={<div className="assignment-dialog__summary"><strong>{statusOf(selected.closure)}</strong>
        <p>{selected.closure.responsibleUserIds.join(', ') || 'Sin responsables asignados'}</p></div>}
      panels={[
        { key: 'close', label: 'Cierre', icon: 'review', content: <ClosurePanel actorId={actorId} documentId={selected.id}
          csrfToken={csrfToken} onChanged={inbox.refresh} autoEvaluate readOnly={inbox.loading || inbox.refreshing} /> },
        !selected.closure.closed && { key: 'review', label: 'Revisar respuestas', icon: 'users', content: <ResponseProposals autoLoad documentId={selected.id} csrfToken={csrfToken} /> },
        { key: 'history', label: 'Historial', icon: 'archive', content: <RelatedResponses showProposals={false} documentId={selected.id} csrfToken={csrfToken} /> },
      ].filter(Boolean)} />}
  </section>
}
