/* eslint-disable react/prop-types */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../components/Icon'
import { adminAuditResultLabels, filterAdminAuditOperations, formatAdminAuditDateTime, groupAdminAuditOperations } from '../utils/adminGeneralAudit'
import { handleAdminAuditDialogCancel, syncAdminAuditDialog } from '../utils/adminGeneralAuditDialog'
import './AdminGeneralAudit.css'

const resultClass = {
  completed: 'is-completed', 'in-progress': 'is-in-progress', observations: 'has-observations',
  failed: 'is-failed', rejected: 'is-rejected', verify: 'needs-verification',
}

function StageMark({ issue, phase, eventResult }) {
  const kind = phase === 'COMPLETADA' ? 'completed' : phase === 'RECHAZADA' || ['FALLIDA', 'FAILED', 'ERROR'].includes(phase) || ['FALLIDA', 'FAILED', 'ERROR', 'RECHAZADA'].includes(eventResult)
    ? 'failed' : issue ? 'issue' : 'recorded'
  return <span aria-hidden="true" className={`admin-audit__stage-mark is-${kind}`}>
    {kind === 'completed' ? <svg viewBox="0 0 16 16"><path d="m3 8 3.2 3.2L13 4.5" /></svg>
      : kind === 'failed' ? <svg viewBox="0 0 16 16"><path d="m4 4 8 8m0-8-8 8" /></svg>
        : kind === 'issue' ? <svg viewBox="0 0 16 16"><path d="M8 2.5v6m0 3v.1" /></svg>
          : <span />}
  </span>
}

export function AdminAuditOperationDetail({ operation, closeButtonRef, onClose }) {
  const start = formatAdminAuditDateTime(operation.startAt)
  const end = operation.endAt === null ? null : formatAdminAuditDateTime(operation.endAt)
  return <>
    <header className="admin-audit__modal-header">
      <div><p className="admin-audit__eyebrow">Historial administrativo</p><h2 id="admin-audit-detail-title">{operation.operation}</h2></div>
      <span className={`admin-audit__badge ${resultClass[operation.result]}`}>{adminAuditResultLabels[operation.result]}</span>
      <button ref={closeButtonRef} aria-label="Cerrar detalle" className="admin-audit__modal-x" onClick={onClose} title="Cerrar" type="button"><Icon name="close" size={18} /></button>
    </header>
    <div className="admin-audit__modal-body">
      <dl className="admin-audit__summary">
        <div><dt>Responsable</dt><dd>{operation.actor}</dd></div>
        <div><dt>Oficina</dt><dd>{operation.office}</dd></div>
        {operation.affectedUsers.map(person => <div key={person.id}><dt>Usuario afectado</dt><dd>{person.name}</dd></div>)}
        <div><dt>Inicio</dt><dd><time>{start.date} · {start.time}</time></dd></div>
        {end && <div><dt>Finalización</dt><dd><time>{end.date} · {end.time}</time></dd></div>}
      </dl>

      <section aria-labelledby="admin-audit-process-title" className="admin-audit__section">
        <h3 id="admin-audit-process-title">Proceso de la operación</h3>
        <ol className="admin-audit__timeline">
          {operation.stages.map(stage => {
            const date = formatAdminAuditDateTime(stage.timestamp)
            const hasIssue = Boolean(stage.observation)
            const stageFailed = stage.phase === 'FALLIDA' || stage.phase === 'FAILED' || stage.phase === 'ERROR' || ['FALLIDA', 'FAILED', 'ERROR'].includes(stage.eventResult)
            const stageRejected = stage.phase === 'RECHAZADA' || stage.eventResult === 'RECHAZADA'
            const stageResult = stage.phase === 'COMPLETADA' ? 'Completada' : stageRejected ? 'Rechazada' : stageFailed ? 'Fallida'
              : hasIssue ? 'Con observaciones' : 'Registrada'
            return <li className="admin-audit__stage" key={stage.id}>
              <StageMark eventResult={stage.eventResult} issue={hasIssue} phase={stage.phase} />
              <div className="admin-audit__stage-content">
                <div className="admin-audit__stage-heading"><strong>{stage.name}</strong><span className={`admin-audit__stage-result ${hasIssue && !stageFailed && !stageRejected ? 'has-observations' : stage.phase === 'COMPLETADA' ? 'is-completed' : stageFailed || stageRejected ? 'is-failed' : ''}`}>{stageResult}</span></div>
                <time className="admin-audit__stage-date">{date.date} · {date.time}</time>
                {stage.observation && <p>{stage.observation}</p>}
              </div>
            </li>
          })}
        </ol>
      </section>

      {operation.changes.length > 0 && <section aria-labelledby="admin-audit-changes-title" className="admin-audit__section">
        <h3 id="admin-audit-changes-title">Valores anteriores y nuevos</h3>
        <div className="admin-audit__change-list">
          <div className="admin-audit__change-head"><span /><strong>Anterior</strong><strong>Nuevo</strong></div>
          {operation.changes.map(change => <div className="admin-audit__change" key={change.label}>
            <strong>{change.label}</strong><span>{change.before}</span><span>{change.after}</span>
          </div>)}
        </div>
      </section>}

      {operation.observations.length > 0 && <section aria-labelledby="admin-audit-observations-title" className="admin-audit__section admin-audit__observations">
        <h3 id="admin-audit-observations-title">Observaciones</h3>
        <ul>{operation.observations.map((item, index) => <li key={`${item.phase}-${index}`}>
          {item.phase && <strong>{item.phase === 'RECHAZADA' ? 'Solicitud rechazada' : item.phase === 'ASIGNACION_PENDIENTE' ? 'Asignación pendiente' : item.phase === 'ALTA_NO_CONFIRMADA' ? 'Alta sin confirmar' : item.phase === 'PARCIAL' ? 'Etapa incompleta' : 'Revisión necesaria'}: </strong>}{item.message}
        </li>)}</ul>
      </section>}
    </div>
    <footer className="admin-audit__modal-footer"><button className="button-secondary" onClick={onClose} type="button">Cerrar</button></footer>
  </>
}

export function AdminGeneralAudit({ events = [], activeOperations = [], users = [], offices = [], loading = false, available = true, error = '' }) {
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState('')
  const dialogRef = useRef(null)
  const closeButtonRef = useRef(null)
  const operations = useMemo(() => groupAdminAuditOperations(events, { activeOperations, users, offices }), [events, activeOperations, users, offices])
  const visibleOperations = useMemo(() => filterAdminAuditOperations(operations, query), [operations, query])
  const selected = operations.find(operation => operation.id === selectedId) || null

  useEffect(() => {
    const dialog = dialogRef.current
    syncAdminAuditDialog(dialog, Boolean(selected), () => closeButtonRef.current?.focus())
  }, [selected])

  function closeDetail() {
    setSelectedId('')
  }

  return <section aria-label="Historial administrativo" className="admin-audit">
    <label className="admin-audit__search"><span className="admin-general-page__visually-hidden">Buscar operación, responsable, oficina o usuario afectado</span>
      <input onChange={event => setQuery(event.target.value)} placeholder="Buscar operación, responsable u oficina" type="search" value={query} />
    </label>
    {error && <p className="form-message form-message--error" role="alert">{error}</p>}
    {!error && loading && <p className="admin-audit__message" role="status">Consultando historial…</p>}
    {!error && !loading && !available && <p className="admin-audit__message" role="status">El historial no está disponible en este momento.</p>}
    {available && <div className="table-scroll admin-audit__table-wrap"><table className="document-table admin-audit__table">
      <thead><tr><th>Fecha</th><th>Operación</th><th>Responsable</th><th>Oficina</th><th>Resultado</th><th>Detalle</th></tr></thead>
      <tbody>{visibleOperations.map(operation => {
        const date = formatAdminAuditDateTime(operation.startAt)
        return <tr key={operation.id}>
          <td><span className="admin-audit__date">{date.date}</span><small className="admin-audit__time">{date.time}</small></td>
          <td>{operation.operation}</td><td>{operation.actor}</td><td>{operation.office}</td>
          <td><span className={`admin-audit__badge ${resultClass[operation.result]}`}>{adminAuditResultLabels[operation.result]}</span></td>
          <td className="admin-audit__action"><button aria-label="Ver detalle" className="admin-audit__view" onClick={() => setSelectedId(operation.id)} title="Ver detalle" type="button"><Icon name="eye" size={18} /></button></td>
        </tr>
      })}
      {!visibleOperations.length && <tr><td className="admin-audit__empty" colSpan={6}>{operations.length ? 'No hay operaciones que coincidan con la búsqueda.' : 'No hay operaciones administrativas registradas.'}</td></tr>}
      </tbody>
    </table></div>}
    <dialog aria-labelledby="admin-audit-detail-title" className="admin-audit__modal" onCancel={event => handleAdminAuditDialogCancel(event, closeDetail)} onClose={closeDetail} ref={dialogRef}>
      {selected && <AdminAuditOperationDetail closeButtonRef={closeButtonRef} onClose={closeDetail} operation={selected} />}
    </dialog>
  </section>
}
