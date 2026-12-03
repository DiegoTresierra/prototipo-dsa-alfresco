/* eslint-disable react/prop-types */
import { DispatchTracking } from '../components/DispatchTracking'
import { PanelPage } from '../components/PanelPage'
import { DirectorPage } from './DirectorPage'
import { HierarchyManagementPage } from './HierarchyManagementPage'
import { formatDocumentDate } from '../utils/documentFormat'
import { ownSentDocuments } from '../utils/documentViews'

function DirectorHome({ office, sent, received, emittedError }) {
  const recent = [...sent, ...received]
    .filter((document, index, all) => all.findIndex((entry) => entry.id === document.id) === index)
    .sort((left, right) => new Date(right.createdAt || 0) - new Date(left.createdAt || 0))
    .slice(0, 6)

  return (
    <PanelPage description={`Resumen de actividad documental de ${office.office}.`} title="Inicio">
      {emittedError && <p className="form-message form-message--error" role="alert">{emittedError}</p>}
      <div aria-label="Indicadores documentales de Alfresco" className="director-summary">
        {[
          ['Emitidos', sent.length],
          ['Documentos recibidos', received.length],
          ['Pendientes', '—'],
          ['Atendidos', '—'],
        ].map(([label, value]) => (
          <article className="director-summary__item" key={label}><h2>{label}</h2><p>{value}</p></article>
        ))}
      </div>
      <section className="director-activity" aria-labelledby="director-activity-title">
        <h2 id="director-activity-title">Actividad reciente</h2>
        {recent.length === 0 ? <div className="empty-state">No hay documentos confirmados por Alfresco para mostrar.</div> : (
          <div className="table-scroll">
            <table className="document-table director-activity__table">
              <thead><tr><th>Archivo</th><th>Asunto</th><th>Creado por</th><th>Fecha</th><th>Estado</th></tr></thead>
              <tbody>{recent.map((document) => (
                <tr key={document.id}>
                  <td>{document.attachmentName || '—'}</td><td>{document.subject || '—'}</td>
                  <td>{document.sender || '—'}</td><td>{formatDocumentDate(document.createdAt || document.emissionDate)}</td>
                  <td><span className="status-label">{document.status || 'Sin estado en Alfresco'}</span></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </section>
    </PanelPage>
  )
}

export function DirectorWorkspacePage({ title, description, activePanel, office, localScopeId, allowAlfresco = false, inbox, emittedInbox, csrfToken, canLinkExisting = false, dispatchRecords = [], dispatchError = '' }) {
  const sent = emittedInbox?.documents || []
  const received = inbox?.documents || []

  if (activePanel === 'inicio') return <DirectorHome office={office} received={received} sent={sent} emittedError={emittedInbox?.error || emittedInbox?.warning} />
  if (activePanel === 'gestion-jerarquia') return <HierarchyManagementPage csrfToken={csrfToken} localScopeId={localScopeId} office={office} />
  if (['documentos-recibidos', 'para-conocimiento', 'para-atencion'].includes(activePanel)) {
    return <DirectorPage allowAlfresco={allowAlfresco} description={description} inbox={inbox} title={title} />
  }

  if (activePanel === 'documentos-enviados' || activePanel === 'mis-documentos') {
    return <DirectorPage key={activePanel} title={title} description={description} allowAlfresco={allowAlfresco} mode="sent" userId={office.userId} csrfToken={csrfToken} canLinkExisting={canLinkExisting} inbox={{ ...emittedInbox,
      documents: activePanel === 'mis-documentos' ? ownSentDocuments(sent, office.userId) : sent,
      error: emittedInbox?.error || emittedInbox?.warning || '',
    }} />
  }

  if (activePanel === 'seguimiento') {
    const related = [...new Map([...sent, ...received].map((document) => [document.id, document])).values()]
    const emittedRecords = emittedInbox?.dispatchRecords || []
    const emittedIds = new Set(emittedRecords.map(record => record.id))
    const registered = [...dispatchRecords.filter(record => !emittedIds.has(record.id)), ...emittedRecords]
    return <DispatchTracking description="Consulta los encargos registrados sobre los documentos de tu dependencia." documents={related}
      dispatchRecords={registered} error={dispatchError || inbox?.error || (!allowAlfresco ? 'La consulta requiere permiso de lectura.' : '')}
      loading={inbox?.loading} title={title} />
  }

  return <PanelPage description={description} title={title}><p className="empty-state">Esta operacion requiere un flujo y estados configurados en Alfresco.</p></PanelPage>
}
