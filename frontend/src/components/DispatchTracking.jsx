/* eslint-disable react/prop-types */
import { useEffect, useId, useState } from 'react'
import { useDeadlineClock } from '../hooks/useDeadlineClock'
import { DeliveryDeadlineCells } from './DeliveryDeadlineCells'
import { DirectorWorkload } from './DirectorWorkload'
import { PanelPage } from './PanelPage'
import { Icon } from './Icon'
import { formatDocumentDate } from '../utils/documentFormat'
import { dispatchTrackingRows } from '../utils/dispatchTracking'
import { responsibleColor } from '../utils/responsibleColors'

function AssignmentTable({ rows, openDocument, showAssignmentMetadata = false, openDetails }) {
  const now = useDeadlineClock()
  return <div className="table-scroll"><table className="document-table tracking-table">
    <thead><tr>
      {openDocument && <th scope="col">Documento</th>}
      <th scope="col">Encargado</th><th scope="col">Fecha de llegada</th>
      <th scope="col">Fecha de despacho</th><th scope="col">Plazo</th>
      <th scope="col">Fecha limite</th><th scope="col">Detalle</th>
      {showAssignmentMetadata && <><th scope="col">Registro de atencion</th><th scope="col">Fecha de asignacion individual</th><th scope="col">Prioridad del encargo</th></>}
    </tr></thead>
    <tbody>{rows.map((row) => <tr key={row.id}>
      {openDocument && <td><button className="document-link" onClick={() => openDocument(row.documentId)} type="button">{row.documentName}</button></td>}
      <td><i aria-hidden="true" className="responsibility-dot" style={{ '--assignment-color': responsibleColor(row.assignment.userId) }} />{row.responsible}</td>
      <td>{row.receivedAt ? formatDocumentDate(row.receivedAt) : '\u2014'}</td>
      <td>{formatDocumentDate(row.date)}</td>
      <DeliveryDeadlineCells assignment={row.assignment} now={now} compact />
      <td><button aria-label="Ver detalle" className="tracking-details-button" onClick={() => openDetails?.(row)} title="Ver detalle" type="button"><Icon name="eye" size={17} /></button></td>
      {showAssignmentMetadata && <td>{row.assignment.status === 'ATENDIDO' ? <>{formatDocumentDate(row.assignment.attendedAt)}{row.assignment.attendedByUserId && <> · {row.assignment.attendedByUserId}</>}</> : '\u2014'}</td>}
      {showAssignmentMetadata && <><td>{formatDocumentDate(row.assignedAt)}</td><td>{row.priority || 'No registrada'}</td></>}
    </tr>)}</tbody>
  </table></div>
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
    {history.length ? <AssignmentTable rows={history} showAssignmentMetadata /> : <p>No hay encargos historicos.</p>}
  </section>
}

export function DispatchTracking({ title, description, documents, dispatchRecords, error, loading }) {
  const [selectedDocument, setSelectedDocument] = useState(null)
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
  const selectedRows = rows.filter((row) => row.documentId === selectedId)
  useEffect(() => {
    if (!selectedDocument) return undefined
    function closeOnEscape(event) { if (event.key === 'Escape') setSelectedDocument(null) }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [selectedDocument])
  return <PanelPage title={title} description={description}>
    <div className="tracking-tabs" role="tablist" aria-label="Vistas de seguimiento" onKeyDown={navigateTabs}>
      {tabs.map(([id, label]) => <button key={id} type="button" role="tab" id={tabId + id}
        aria-controls={tabId + id + '-panel'} aria-selected={tab === id} tabIndex={tab === id ? 0 : -1}
        className="button-secondary" onClick={() => setTab(id)}>{label}</button>)}
    </div>
    <div role="tabpanel" aria-labelledby={tabId + 'document'} id={tabId + 'document-panel'} hidden={tab !== 'document'}>
      {error ? <p className="form-message form-message--error" role="alert">{error}</p>
        : rows.length ? <AssignmentTable rows={rows} openDocument={setSelectedId} openDetails={setSelectedDocument} />
          : <p className="empty-state" role="status">{loading ? 'Consultando encargos...' : 'No hay encargos registrados para mostrar.'}</p>}
      {selectedRows.length > 0 && <section className="document-preview" aria-label="Detalle de encargos del documento">
        <div className="document-preview__header"><h2>{selectedRows[0].documentName}</h2>
          <button className="button-secondary" onClick={() => setSelectedId('')} type="button">Cerrar detalle</button></div>
        <DispatchAssignmentDetails rows={selectedRows} />
      </section>}
    </div>
    <div role="tabpanel" aria-labelledby={tabId + 'workload'} id={tabId + 'workload-panel'} hidden={tab !== 'workload'}>
      {tab === 'workload' && <DirectorWorkload />}
    </div>
    {selectedDocument && <div className="tracking-modal-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelectedDocument(null) }}>
      <section aria-labelledby="tracking-modal-title" aria-modal="true" className="tracking-modal" role="dialog">
        <header className="tracking-modal__header"><div><h2 id="tracking-modal-title">Detalle del documento</h2><p>{selectedDocument.documentName}</p></div>
          <button aria-label="Cerrar" className="tracking-modal__close" onClick={() => setSelectedDocument(null)} type="button"><Icon name="close" size={18} /></button>
        </header>
        <div className="tracking-modal__body" />
        <footer><button className="button-secondary" onClick={() => setSelectedDocument(null)} type="button">Cerrar</button></footer>
      </section>
    </div>}
  </PanelPage>
}
