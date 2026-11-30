/* eslint-disable react/prop-types */
import { useEffect, useMemo, useState } from 'react'
import { getDirectorWorkload } from '../api/alfresco'
import { useDeadlineClock } from '../hooks/useDeadlineClock'
import { formatDocumentDate } from '../utils/documentFormat'
import { filterWorkload, summarizeWorkload, workloadCount, workloadDeadlineLabels } from '../utils/directorWorkload'
import { DeliveryDeadlineCells } from './DeliveryDeadlineCells'
import { PdfPreview } from './PdfPreview'

const initialFilters = { unit: '', responsible: '', deadline: '' }
const roleLabels = { 'jefe-unidad': 'Jefatura de Unidad', especialista: 'Especialista' }
const coverageLabels = {
  COMPLETE: 'Cobertura completa acreditada.',
  PARTIAL: 'Cobertura parcial. Algunas fuentes o documentos no pudieron verificarse.',
  INDETERMINATE: 'Cobertura indeterminada. Los encargos visibles no acreditan la carga total.',
}

function WorkloadDetails({ assignments, now, onOpen, showResponsible = false }) {
  return <div className="table-scroll"><table className="document-table">
    <thead><tr>
      <th scope="col">Documento</th>{showResponsible && <th scope="col">Responsable registrado</th>}
      <th scope="col">Prioridad del encargo</th><th scope="col">Fecha de asignación individual</th>
      <th scope="col">Estado individual</th><th scope="col">Unidad al asignar</th>
      <th scope="col">Fecha límite</th><th scope="col">Plazo</th>
    </tr></thead>
    <tbody>{assignments.map(assignment => <tr key={assignment.id}>
      <td><button type="button" className="document-link" onClick={() => onOpen(assignment.document)}>{assignment.document.title}</button>
        {assignment.document.status && <span className="table-secondary">Estado documental: {assignment.document.status}</span>}</td>
      {showResponsible && <td>{assignment.userName}<small className="table-secondary">
        {assignment.responsibleStatus === 'ROLE_CHANGED' ? 'Rol vigente distinto' : 'Sin relación vigente'}
      </small></td>}
      <td>{assignment.priority}</td><td>{formatDocumentDate(assignment.assignedAt)}</td>
      <td>{assignment.status === 'ASIGNADO' ? 'Asignado' : 'Despachado'}</td>
      <td>{assignment.recordedUnit?.name || 'Unidad no registrada'}</td>
      <DeliveryDeadlineCells assignment={assignment} now={now} />
    </tr>)}</tbody>
  </table></div>
}

function UnassignedDocuments({ received, onOpen }) {
  if (!received?.available) return <p role="status">No se pudo verificar el ámbito de Por atender para identificar documentos sin asignar.</p>
  const { counts, items } = received
  const candidates = items.filter(item => item.assignmentStatus === 'UNASSIGNED')
  return <details>
    <summary>Documentos sin asignar · {counts.UNASSIGNED} visibles</summary>
    <p>PDF de Por atender sin encargos registrados de esta dependencia y con evidencia suficiente. Este conteo corresponde a los documentos visibles.</p>
    {counts.UNVERIFIABLE > 0 && <p role="status">Estado de asignación no verificable: {counts.UNVERIFIABLE} documentos visibles. Quedan fuera del conteo de Sin asignar.</p>}
    {(counts.HISTORY > 0 || counts.CLOSED > 0) && <p>Fuera de esta lista: {counts.HISTORY} con historial sin encargos activos y {counts.CLOSED} con intervención cerrada.</p>}
    {candidates.length ? <div className="table-scroll"><table className="document-table">
      <thead><tr><th scope="col">Documento</th><th scope="col">Fecha de recepción</th><th scope="col">Estado de asignación</th></tr></thead>
      <tbody>{candidates.map(({ document, receivedAt }) => <tr key={document.id}>
        <td><button type="button" className="document-link" onClick={() => onOpen(document)}>{document.title}</button></td>
        <td>{receivedAt ? formatDocumentDate(receivedAt) : 'No registrada'}</td>
        <td>Sin asignar · verificado</td>
      </tr>)}</tbody>
    </table></div> : <p className="empty-state">No hay documentos visibles clasificados como Sin asignar.</p>}
  </details>
}

function WorkloadResult({ data }) {
  const now = useDeadlineClock()
  const [filters, setFilters] = useState(initialFilters)
  const [personId, setPersonId] = useState('')
  const [document, setDocument] = useState(null)
  const summary = useMemo(() => summarizeWorkload(data, now), [data, now])
  const { discrepancies } = summary
  const groups = useMemo(() => filterWorkload(summary.groups, filters), [summary, filters])
  const selected = groups.find(person => person.id === personId)
  const filtered = Object.values(filters).some(Boolean)
  const matching = groups.reduce((sum, person) => sum + person.assignments.length, 0)
  const units = [...new Map(data.people.filter(person => person.unit).map(person => [person.unit.id, person.unit.name])).entries()]
  const people = data.people
  const coverage = data.coverage.status
  function choose(key, value) {
    setFilters(current => ({ ...current, [key]: value }))
    setPersonId('')
    setDocument(null)
  }
  return <>
    <p role="status" className="form-message">{coverageLabels[coverage]} <strong>Total activo: {workloadCount(summary.visible, coverage)}</strong></p>
    {coverage === 'PARTIAL' && <p className="table-secondary">
      Páginas leídas: {data.coverage.pagesRead}. Carpetas completadas: {data.coverage.foldersCompleted} de {data.coverage.foldersConfigured}.
    </p>}
    {data.coverage.unverifiedHierarchyAssignments > 0 && <p role="status" className="form-message">
      Relaciones de jerarquía sin validar: {data.coverage.unverifiedHierarchyAssignments}. Los encargos visibles conservan su titular original.
    </p>}
    <dl className="workload-filters" aria-label="Desglose global de encargos activos visibles">
      {Object.entries(workloadDeadlineLabels).map(([status, label]) => <div key={status}>
        <dt>{label}</dt><dd>{summary.counts[status] ?? 0} visibles</dd>
      </div>)}
    </dl>
    <UnassignedDocuments received={data.receivedDocuments} onOpen={setDocument} />
    <div className="workload-filters" aria-label="Filtros de responsables vigentes">
      <label className="form-field">Unidad vigente<select value={filters.unit} onChange={event => choose('unit', event.target.value)}>
        <option value="">Todas</option>{units.map(([id, name]) => <option key={id} value={id}>{name || 'Unidad sin nombre'}</option>)}
        <option value="unassigned">Sin unidad vigente</option>
      </select></label>
      <label className="form-field">Responsable<select value={filters.responsible} onChange={event => choose('responsible', event.target.value)}>
        <option value="">Todos</option>{people.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      </select></label>
      <label className="form-field">Estado de plazo<select value={filters.deadline} onChange={event => choose('deadline', event.target.value)}>
        <option value="">Todos</option>{Object.entries(workloadDeadlineLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select></label>
    </div>
    {filtered && <p role="status">Resultados coincidentes: {matching}</p>}
    {(filtered ? !matching : !summary.visible) && <p className="empty-state" role="status">{filtered ? 'No hay encargos visibles para los filtros seleccionados.' : 'No hay encargos visibles en esta consulta.'}</p>}
    {groups.length > 0 && <div className="table-scroll"><table className="document-table">
      <thead><tr><th scope="col">Responsable</th><th scope="col">Unidad vigente</th><th scope="col">Carga activa visible</th>
        {Object.entries(workloadDeadlineLabels).map(([id, label]) => <th scope="col" key={id}>{label}</th>)}
      </tr></thead>
      <tbody>{groups.map(person => <tr key={person.id}>
        <td>{person.assignments.length ? <button type="button" className="document-link" aria-expanded={personId === person.id}
          onClick={() => setPersonId(current => current === person.id ? '' : person.id)}>{person.name}</button> : person.name}
          <small className="table-secondary">{roleLabels[person.role]}</small></td>
        <td>{person.unit?.name || 'Sin unidad vigente'}</td>
        <td>{workloadCount(person.visible, coverage)}</td>
        {Object.keys(workloadDeadlineLabels).map(status => <td key={status}>{person.counts[status] ?? (coverage === 'COMPLETE' ? 0 : '—')}</td>)}
      </tr>)}</tbody>
    </table></div>}
    {selected?.assignments.length > 0 && <section aria-label="Encargos del responsable">
      <h3>Encargos de {selected.name}</h3><WorkloadDetails assignments={selected.assignments} now={now} onOpen={setDocument} />
    </section>}
    {discrepancies.length > 0 && <section aria-label="Discrepancias de responsables">
      <h3>Discrepancias de responsables</h3>
      <p>Total de discrepancias visibles: {discrepancies.length}</p>
      <p>Estos encargos conservan su responsable original. Se detectó un cambio de rol o no consta una relación vigente.</p>
      <WorkloadDetails assignments={discrepancies} now={now} onOpen={setDocument} showResponsible />
    </section>}
    {document && <section className="document-preview" aria-label="Consulta del documento">
      <div className="document-preview__header"><h3>{document.title}</h3>
        <button type="button" className="button-secondary" onClick={() => setDocument(null)}>Cerrar consulta</button></div>
      <PdfPreview nodeId={document.id} fileName={document.name || 'documento.pdf'} declaredMimeType={document.mimeType} />
    </section>}
  </>
}

export function DirectorWorkload() {
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState(null)
  const current = result?.revision === revision ? result : null
  useEffect(() => {
    const controller = new AbortController()
    getDirectorWorkload({ signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setResult({ revision, data })
    }).catch(error => {
      if (!controller.signal.aborted) setResult({ revision, error: error.message })
    })
    return () => controller.abort()
  }, [revision])
  return <div className="director-workload">
    <button type="button" className="button-secondary" disabled={!current} onClick={() => setRevision(value => value + 1)}>Actualizar carga</button>
    {!current && <p role="status">Consultando encargos y jerarquía…</p>}
    {current?.error && <p role="alert" className="form-message form-message--error">Carga no verificable. {current.error}</p>}
    {current?.data && <WorkloadResult data={current.data} />}
  </div>
}
