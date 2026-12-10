/* eslint-disable react/prop-types */
import { useDeadlineClock } from '../hooks/useDeadlineClock'
import { DeliveryDeadlineCells } from './DeliveryDeadlineCells'
import { useId, useState } from 'react'
import { DirectorWorkload } from './DirectorWorkload'
import { PanelPage } from './PanelPage'
import { formatDocumentDate } from '../utils/documentFormat'
import { dispatchTrackingRows } from '../utils/dispatchTracking'

function AssignmentTable({ rows, openDocument, showAssignmentMetadata = false }) {
  const now = useDeadlineClock()
  return <div className="table-scroll">
    <table className="document-table">
      <thead><tr>
        {openDocument && <th scope="col">Documento</th>}
        <th scope="col">Unidad asignada</th>
        <th scope="col">Responsable</th>
        <th scope="col">Estado del encargo</th>
        <th scope="col">Fecha del despacho</th>
        {showAssignmentMetadata && <th scope="col">Registro de atención</th>}
        {showAssignmentMetadata && <><th scope="col">Fecha de asignación individual</th><th scope="col">Prioridad del encargo</th></>}
        <th scope="col">Fecha límite</th>
        <th scope="col">Plazo</th>
      </tr></thead>
      <tbody>{rows.map((row) => <tr key={row.id}>
        {openDocument && <td><button className="document-link" onClick={() => openDocument(row.documentId)} type="button">{row.documentName}</button></td>}
        <td title={row.unitId || undefined}>{row.unitName}</td>
        <td>{row.responsible}</td>
        <td><span className="status-label">{row.status}</span></td>
        <td>{formatDocumentDate(row.date)}</td>
        {showAssignmentMetadata && <td>{row.assignment.status === 'ATENDIDO' ? <>{formatDocumentDate(row.assignment.attendedAt)}{row.assignment.attendedByUserId && <> · {row.assignment.attendedByUserId}</>}</> : '—'}</td>}
        {showAssignmentMetadata && <><td>{formatDocumentDate(row.assignedAt)}</td><td>{row.priority || 'No registrada'}</td></>}
        <DeliveryDeadlineCells assignment={row.assignment} now={now} />
      </tr>)}</tbody>
    </table>
  </div>
}

export function DispatchAssignmentDetails({ rows }) {
  const active = rows.filter((row) => row.active)
  const history = rows.filter((row) => !row.active)
  const attended = history.filter(row => row.assignment.status === 'ATENDIDO').length
  return <section className="dispatch-summary" aria-label="Detalle de encargos">
    <p>Pendientes {active.length} · Atendidos {attended} · Encargos visibles {rows.length}</p>
    <h3>Encargos activos</h3>
    {active.length ? <AssignmentTable rows={active} showAssignmentMetadata /> : <p>No hay encargos activos.</p>}
    <h3>Historial de encargos</h3>
    {history.length ? <AssignmentTable rows={history} showAssignmentMetadata /> : <p>No hay encargos históricos.</p>}
  </section>
}

export function DispatchTracking({ title, description, documents, dispatchRecords, error, loading }) {
  const [selectedId, setSelectedId] = useState('')
  const [tab, setTab] = useState('document')
  const tabId = useId()
  const tabs = [['document', 'Por documento'], ['workload', 'Carga por responsable']]
  function navigateTabs(event) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : Number(tab === 'document')
    setTab(tabs[index][0])
    event.currentTarget.querySelectorAll('[role=tab]')[index].focus()
  }
  const rows = error ? [] : dispatchTrackingRows(dispatchRecords, documents)
  const selected = rows.filter((row) => row.documentId === selectedId)
  return <PanelPage title={title} description={description}>
    <div className="tracking-tabs" role="tablist" aria-label="Vistas de seguimiento" onKeyDown={navigateTabs}>
      {tabs.map(([id, label]) => <button key={id} type="button" role="tab" id={tabId + id}
        aria-controls={tabId + id + '-panel'} aria-selected={tab === id} tabIndex={tab === id ? 0 : -1}
        className="button-secondary" onClick={() => setTab(id)}>{label}</button>)}
    </div>
    <div role="tabpanel" aria-labelledby={tabId + 'document'} id={tabId + 'document-panel'} hidden={tab !== 'document'}>
    {error ? <p className="form-message form-message--error" role="alert">{error}</p>
      : rows.length ? <AssignmentTable rows={rows} openDocument={setSelectedId} />
        : <p className="empty-state" role="status">{loading ? 'Consultando encargos…' : 'No hay encargos registrados para mostrar.'}</p>}
    {selected.length > 0 && <section className="document-preview" aria-label="Detalle del documento">
      <div className="document-preview__header">
        <h2>{selected[0].documentName}</h2>
        <button className="button-secondary" onClick={() => setSelectedId('')} type="button">Cerrar detalle</button>
      </div>
      <DispatchAssignmentDetails rows={selected} />
    </section>}
    </div>
    <div role="tabpanel" aria-labelledby={tabId + 'workload'} id={tabId + 'workload-panel'} hidden={tab !== 'workload'}>
      {tab === 'workload' && <DirectorWorkload />}
    </div>
  </PanelPage>
}
