import { Component, useEffect, useState } from 'react'
import { PanelPage } from '../components/PanelPage'
import { AssignmentDialog } from '../components/AssignmentDialog'
import { Icon } from '../components/Icon'
import { DispatchPanel } from '../components/DispatchPanel'
import { DispatchAssignmentDetails } from '../components/DispatchTracking'
import { documentPriority, documentRecipientLabel, documentStatusLabel, officialDocumentTitle } from '../utils/documentViews'
import { DocumentBadges } from '../components/DocumentBadges'
import { MyDocumentDialog } from '../components/MyDocumentDialog'
import { eligibleDispatchRecipients } from '../utils/dispatchRecipients'
import { assignmentBackground, documentResponsibilities } from '../utils/dispatchPersistence'
import { responsibilityBadges } from '../utils/responsibleColors'
import { dispatchTrackingRows } from '../utils/dispatchTracking'
import { ResponsibilityIndicator } from '../components/ResponsibilityIndicator'
import { AttentionActions } from '../components/AttentionActions'
import { identityForDisplay } from '../utils/documentIdentity'
import { DocumentIdentityFields, DocumentIdentitySummary } from '../components/DocumentIdentitySummary'
import { RelatedResponses } from '../components/RelatedResponses'
import { ProposalReviewInbox, ResponseProposals } from '../components/ResponseProposals'
import { ResponseComposer } from '../components/ResponseComposer'
import { ClosurePanel } from '../components/ClosurePanel'

/* eslint-disable react/prop-types */
class PreviewBoundary extends Component {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    if (this.state.failed) return <div role="alert">No se pudo mostrar la vista previa. <button type="button" onClick={this.props.onClose}>Volver a la bandeja</button></div>
    return this.props.children
  }
}

function normalize(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('es').trim()
}
function priorityOf(document) {
  return documentPriority(document.priority)
}
function timestamp(value) {
  const time = value ? new Date(value).getTime() : NaN
  return Number.isFinite(time) ? time : 0
}
/* eslint-disable react/prop-types */
function DocumentDate({ value }) {
  if (!timestamp(value)) return <span className="received-inbox__muted">No registrada</span>
  const date = new Date(value)
  return <time dateTime={date.toISOString()} className="received-inbox__date">
    <span>{date.toLocaleDateString('es-PE', { day: '2-digit', month: 'short', year: 'numeric' })}</span>
    <small>{date.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' })}</small>
  </time>
}

export function DirectorPage({ title, description, allowAlfresco = false, inbox, mode = 'received', presentation, attentionIds = [], onPersonalAttentionChange, assignmentError = '', canDispatch = false, recipients = [], recipientRoles = [], recipientsLoading = false, recipientsError = '', onDispatch, dispatchRecords = [], dispatchDirectory = {}, openDocumentId = '', onDocumentPreviewClose, userId, csrfToken, canAttend = false, canReviewOwnAttention = canAttend, canIssueResponse = false, onAttentionChanged, onEmitResponse, showClosure = true, canLinkExisting = false, canLinkResponse = false, writeTrialDocumentId }) {
  const [selectedDocumentId, setSelectedDocumentId] = useState(openDocumentId)
  const [pendingRecipient, setPendingRecipient] = useState(null)
  const [query, setQuery] = useState('')
  const [priorityFilter, setPriorityFilter] = useState('all')
  const [sortOrder, setSortOrder] = useState('newest')
  useEffect(() => {
    if (openDocumentId) setSelectedDocumentId(openDocumentId)
  }, [openDocumentId])
  const isSent = mode === 'sent'
  const isPersonal = isSent && presentation === 'personal'
  const isAttention = mode === 'attention'
  const dispatchRecipients = canDispatch ? eligibleDispatchRecipients(recipients, recipientRoles) : []
  const chooseAssignee = (documentId, value) => {
    if (value === 'dispatch-unit' && canDispatch && dispatchDirectory.requiresUnit) {
      setPendingRecipient(null)
      setSelectedDocumentId(documentId)
      return
    }
    if (value.startsWith('dispatch:')) {
      if (dispatchDirectory.requiresUnit) return
      const recipientId = value.slice('dispatch:'.length)
      if (!dispatchRecipients.some((recipient) => recipient.id === recipientId)) return
      setPendingRecipient({ documentId, recipientId })
      setSelectedDocumentId(documentId)
      return // Choosing a candidate never sends a dispatch or changes personal attention.
    }
    setPendingRecipient(null)
    onPersonalAttentionChange?.(documentId, value === 'self')
  }
  if (!allowAlfresco) {
    return <PanelPage description={description} title={title}><p className="form-message" role="status">La consulta requiere una sesión autenticada con permiso de lectura.</p></PanelPage>
  }
  const documents = inbox.documents || []
  const search = normalize(query)
  const visibleDocuments = documents.filter((document) => {
    const matchesQuery = normalize([document.subject, document.description, document.attachmentName, document.sender, document.recipientName, document.recipientUnit,
      isPersonal ? document.documentNumber : ''].join(' ')).includes(search)
    return matchesQuery && (priorityFilter === 'all' || priorityOf(document).className === priorityFilter)
  }).sort((left, right) => {
    if (sortOrder === 'subject') return String(left.subject || left.attachmentName || '').localeCompare(String(right.subject || right.attachmentName || ''), 'es')
    if (sortOrder === 'priority') {
      const order = { urgent: 0, high: 1, normal: 2, unknown: 3 }
      const difference = order[priorityOf(left).className] - order[priorityOf(right).className]
      if (difference) return difference
    }
    return (timestamp(left.createdAt) - timestamp(right.createdAt)) * (sortOrder === 'oldest' ? 1 : -1)
  })
  const selectedDocument = documents.find((document) => document.id === selectedDocumentId)
  const visibleRecords = isSent ? (inbox.dispatchRecords || []) : dispatchRecords
  const selectedRecords = selectedDocument ? visibleRecords.filter(dispatch => dispatch.documentId === selectedDocument.id) : []
  const selectedDispatch = selectedRecords[0]
  const selectedAssignments = dispatchTrackingRows(selectedRecords)
  const incompleteAssignmentRead = isSent && inbox.assignmentErrors?.some(entry => entry.documentId === selectedDocument?.id)
  function closePreview() {
    setSelectedDocumentId('')
    setPendingRecipient(null)
    onDocumentPreviewClose?.()
  }
  function renderResponses(document, collapsible = false) {
    const ownAssignments = dispatchRecords.filter(record => record.documentId === document.id).flatMap(record => record.recipients || [])
      .filter(assignment => assignment.userId === userId)
    const link = isSent && canLinkExisting && document.createdByUserId === userId && !document.recipientDependencyId && !document.recipientName &&
      <ResponseComposer director={showClosure} key={`reuse:${document.id}`} existingResponseDocumentId={document.id} csrfToken={csrfToken}
        canLink={canLinkExisting} onLinked={() => window.dispatchEvent(new Event('uac:alfresco-document-created'))} />
    return <>
      {link && (collapsible ? <details className="my-document-dialog__section"><summary>Vincular documento oficial</summary>{link}</details> : link)}
      {!ownAssignments.length && <RelatedResponses collapsible={collapsible} showOriginals={isSent} key={document.id} documentId={document.id}
        canIssue={canIssueResponse} canLink={canLinkResponse} csrfToken={csrfToken} onChanged={onAttentionChanged} onEmit={onEmitResponse} />}
      {ownAssignments.map(assignment => <AttentionActions key={assignment.id} documentId={document.id} assignment={assignment} csrfToken={csrfToken}
        canAttend={canAttend} canReviewOwnAttention={canReviewOwnAttention} canIssue={canIssueResponse} canLink={canLinkResponse}
        onChanged={onAttentionChanged} onEmit={onEmitResponse} />)}
    </>
  }
  const emptyMessage = inbox.error
    ? 'No se pudo cargar la bandeja. Vuelve a actualizarla cuando se restablezca la conexión.'
    : inbox.loading ? 'Cargando documentos...'
      : documents.length ? 'No hay documentos que coincidan con tu búsqueda o prioridad.'
        : isAttention ? 'Todavía no seleccionaste documentos Para mí. Hazlo desde Documentos recibidos.'
          : isPersonal ? 'No hay documentos emitidos por tu usuario.'
            : isSent ? 'No hay documentos emitidos en esta bandeja de Alfresco.' : 'Todavía no hay documentos en esta bandeja.'
  const intro = isPersonal ? description : isSent ? 'Originales de Emitidos de tu dependencia, incluidos los históricos. Distribuir o derivar un documento recibido no cambia su origen.'
    : isAttention ? 'Solo los documentos que marcaste Para mí desde Documentos recibidos.'
      : 'Consulta los documentos recibidos y selecciona Para mí en los que vayas a atender.'
  return (
    <section className={isPersonal ? 'received-inbox my-documents' : 'received-inbox'} aria-labelledby="received-inbox-title">
      <header className="received-inbox__header">
        <div><p className="breadcrumb">Bandeja de trabajo</p><h1 id="received-inbox-title">{title}</h1>{intro && <p className="received-inbox__intro">{intro}</p>}</div>
        {(!isSent || inbox.refresh) && <div className="received-inbox__refresh"><button className="button-secondary" disabled={inbox.loading || inbox.refreshing} onClick={inbox.refresh} type="button">{inbox.refreshing ? 'Actualizando...' : 'Actualizar bandeja'}</button>{inbox.lastUpdated && <span className="received-inbox__muted">Actualizada: {new Date(inbox.lastUpdated).toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' })}</span>}</div>}
      </header>
      {!isSent && <ProposalReviewInbox csrfToken={csrfToken} />}
      {inbox.error && <p className="form-message form-message--error" role="alert">{inbox.error}</p>}
      {inbox.warning && <p className="form-message form-message--error" role="alert">{inbox.warning}</p>}
      {inbox.scopeNotice && <p className="form-message" role="status">{inbox.scopeNotice}</p>}
      {assignmentError && <p className="form-message form-message--error" role="alert">{assignmentError}</p>}
      {canDispatch && recipientsError && <p className="form-message form-message--error" role="alert">{recipientsError}</p>}
      <div className="received-inbox__filters" aria-label={isPersonal ? 'Organizar mis documentos' : 'Organizar documentos recibidos'}>
        <label className="form-field received-inbox__search"><span>Buscar documento</span><input onChange={(event) => setQuery(event.target.value)} placeholder={isSent ? 'Asunto, archivo o destinatario' : 'Asunto, archivo o remitente'} type="search" value={query} /></label>
        <label className="form-field"><span>Prioridad</span><select onChange={(event) => setPriorityFilter(event.target.value)} value={priorityFilter}><option value="all">Todas las prioridades</option><option value="normal">Normal</option><option value="high">Alta</option><option value="urgent">Urgente</option><option value="unknown">No registrada</option></select></label>
        <label className="form-field"><span>Ordenar por</span><select onChange={(event) => setSortOrder(event.target.value)} value={sortOrder}><option value="newest">Documento más reciente</option><option value="oldest">Documento más antiguo</option><option value="subject">Asunto: A–Z</option><option value="priority">Mayor prioridad primero</option></select></label>
      </div>
      <div className="received-inbox__list-heading"><p aria-live="polite">{visibleDocuments.length} {visibleDocuments.length === 1 ? 'documento' : 'documentos'}{search || priorityFilter !== 'all' ? ' de ' + documents.length : ''}</p><div className="received-inbox__legend" aria-label="Colores de prioridad">{['Normal', 'Alta', 'Urgente'].map(documentPriority).map((priority) => <span className={'inbox-priority-key inbox-priority-key--' + priority.className} key={priority.className}>{priority.label}</span>)}</div></div>
      <div className="table-scroll received-inbox__table-scroll" role="region" aria-label={title} tabIndex={0} aria-busy={inbox.loading || inbox.refreshing}>
        <table className={'document-table received-inbox__table' + (isSent ? ' received-inbox__table--sent' : '')}>
          <thead><tr><th scope="col">Documento</th><th scope="col">{isPersonal ? 'Destinatario' : isSent ? 'Destinatario registrado' : 'Identidad documental'}</th><th scope="col">{isPersonal ? 'Registro' : isSent ? 'Registro en Alfresco' : 'Fecha del documento'}</th>{!isSent && <th scope="col">Recepción</th>}<th scope="col">Prioridad</th>{isPersonal && <th scope="col">Estado</th>}{!isSent && <th scope="col">Asignar responsable</th>}<th scope="col">{isPersonal ? 'Detalle' : 'Acción'}</th></tr></thead>
          <tbody>{visibleDocuments.length === 0 ? <tr><td colSpan={isPersonal ? 6 : isSent ? 5 : 7} className="received-inbox__empty">{emptyMessage}</td></tr> : visibleDocuments.map((document) => {
            const subject = isPersonal ? officialDocumentTitle(document) : document.subject || document.attachmentName || 'Documento sin título'
            const records = visibleRecords.filter(record => record.documentId === document.id)
            const assignedUnits = responsibilityBadges(documentResponsibilities(records, document.id, true, { includeAttended: true }))
            const assignedUserIds = new Set(documentResponsibilities(records, document.id, true).map(recipient => recipient.userId))
            const attended = dispatchTrackingRows(records).filter(row => row.assignment.status === 'ATENDIDO')
            return <tr className={[selectedDocumentId === document.id ? 'document-table__row--selected' : '', assignedUnits.length ? 'document-table__row--assigned' : ''].filter(Boolean).join(' ')} style={assignedUnits.length ? { '--assignment-background': assignmentBackground(assignedUnits.map((unit) => unit.color)) } : undefined} key={document.id}>
              <td><div className="received-inbox__document"><ResponsibilityIndicator badges={assignedUnits} labelPrefix="Responsables registrados: " /><span className="received-inbox__file-icon"><Icon name="file" size={21} /></span><div><button className="document-link received-inbox__subject" onClick={() => setSelectedDocumentId(document.id)} type="button">{subject}</button>{!isPersonal && <><span className="table-secondary">{document.attachmentName}</span>{isSent && <><span className="table-secondary">Origen: {document.emittedOrigin?.dependency || 'No registrado'}{document.emittedOrigin?.evidence === 'institutional-primary-folder' ? ' (ubicacion primaria verificada)' : ''}</span><DocumentIdentityFields compact identity={document.documentIdentity} />{document.emissionDate && <span className="table-secondary">Fecha documental: {document.emissionDate}</span>}{document.contentWarning && <span className="form-message--error">PDF registrado sin contenido</span>}</>}{document.description && <p className="received-inbox__description">{document.description}</p>}
                {document.status && <p className="table-secondary">Estado del documento: {documentStatusLabel(document.status)}</p>}
                {attended.length > 0 && <ul className="document-attention-history" aria-label="Atenciones individuales">
                  {attended.map(({ id, responsible, assignment }) => <li key={id}><span className="assignment-state--attended">Atendido</span> <strong>{responsible}</strong> <DocumentDate value={assignment.attendedAt} /></li>)}
                </ul>}
                {document.closedInterventions?.map(({ dependency, at }) => <p className="table-secondary" key={dependency}>Cierre de intervención registrado en {dependency.toUpperCase()} <DocumentDate value={at} /></p>)} </>}
              </div></div></td>
              <td>{isPersonal ? documentRecipientLabel(document) : isSent ? <><span className="received-inbox__sender">{document.recipientName || 'No registrado'}</span><span className="table-secondary">{document.recipientUnit || document.recipientDependencyId?.toLocaleUpperCase('es')}</span></> : <DocumentIdentityFields compact identity={identityForDisplay(document, dispatchRecords.find((record) => record.documentId === document.id))} />}</td>
              <td><DocumentDate value={document.createdAt} /></td>{!isSent && <td><DocumentDate value={document.receivedAt} /></td>}
              <td><DocumentBadges document={document} /></td>{isPersonal && <td><DocumentBadges document={document} showStatus /></td>}
              {!isSent && <td><label className="form-field received-inbox__assignee"><select aria-label={'Asignar responsable a ' + subject} value={pendingRecipient?.documentId === document.id ? `dispatch:${pendingRecipient.recipientId}` : attentionIds.includes(document.id) ? 'self' : ''} disabled={!onPersonalAttentionChange && (!canDispatch || recipientsLoading || Boolean(recipientsError) || !(dispatchDirectory.requiresUnit ? dispatchDirectory.units?.length : dispatchRecipients.length))} onChange={(event) => chooseAssignee(document.id, event.target.value)}><option value="">{inbox.loading || inbox.refreshing ? 'Consultando asignaciones...' : assignedUserIds.size ? `${assignedUserIds.size} responsable${assignedUserIds.size === 1 ? ' asignado' : 's asignados'}` : 'Sin seleccionar'}</option><option disabled={!onPersonalAttentionChange} value="self">Para mí</option>{canDispatch && <optgroup disabled={inbox.loading || inbox.refreshing || Boolean(inbox.error) || recipientsLoading || Boolean(recipientsError)} label="Derivar a">{dispatchDirectory.requiresUnit ? <option value="dispatch-unit">Despachar por unidad</option> : dispatchRecipients.map((recipient) => <option key={recipient.id} value={`dispatch:${recipient.id}`} data-already-assigned={assignedUserIds.has(recipient.id) ? 'true' : undefined}>{recipient.displayName} · {recipient.functionalRole === 'jefe-unidad' ? 'Jefatura' : 'Especialista'}{assignedUserIds.has(recipient.id) ? ' \u2014 Ya asignado' : ''}</option>)}</optgroup>}</select><small>{canDispatch ? recipientsLoading ? 'Consultando destinatarios...' : 'Elige un destinatario y confirma en el formulario de derivación.' : onPersonalAttentionChange ? 'Selección personal' : 'No disponible'}</small></label></td>}
              <td><button className="button-secondary received-inbox__open" aria-label={(isPersonal ? 'Ver detalle: ' : 'Ver PDF: ') + subject} onClick={() => setSelectedDocumentId(document.id)} type="button">{isPersonal ? <><Icon name="eye" size={16} /> Ver detalle</> : 'Ver PDF'}</button></td>
            </tr>
          })}</tbody>
        </table>
      </div>
      <p className="received-inbox__data-note">{isSent ? 'Se muestran las emisiones y los encargos verificables de Alfresco.' : 'Tu selección Para mí se conserva en este navegador. La prioridad se muestra cuando el envío está registrado aquí. La fecha de recepción sigue pendiente de registro.'}</p>
      {selectedDocument && isPersonal && <MyDocumentDialog key={selectedDocument.id} document={selectedDocument} records={selectedRecords}
        onClose={closePreview} mayReadClosure={showClosure} responses={renderResponses(selectedDocument, true)}
        journeyActions={<>
          {incompleteAssignmentRead && <p role="status">No se pudo verificar el registro de encargos de este documento.</p>}
          {selectedAssignments.length > 0 && <details className="my-document-dialog__section"><summary>Encargos del documento</summary><DispatchAssignmentDetails rows={selectedAssignments} /></details>}
          {showClosure && <details className="my-document-dialog__section"><summary>Gestión de cierre</summary><ClosurePanel actorId={userId} documentId={selectedDocument.id} csrfToken={csrfToken} /></details>}
        </>} />}
      {selectedDocument && !isPersonal && <PreviewBoundary key={selectedDocument.id} onClose={closePreview}>
        <AssignmentDialog document={selectedDocument} dispatch={selectedDispatch || {}} onClose={closePreview} initialTab={pendingRecipient ? 'derive' : 'respond'}
          summary={<DocumentIdentitySummary identity={identityForDisplay(selectedDocument, selectedDispatch)} dispatch={selectedDispatch} />}
          panels={[
            (!isSent || canLinkExisting && selectedDocument.createdByUserId === userId && !selectedDocument.recipientDependencyId && !selectedDocument.recipientName || selectedAssignments.length > 0) && { key: 'respond', label: 'Responder', icon: 'file', content: <>
              {isSent && canLinkExisting && selectedDocument.createdByUserId === userId && !selectedDocument.recipientDependencyId && !selectedDocument.recipientName && <ResponseComposer director={showClosure} key={`reuse:${selectedDocument.id}`} existingResponseDocumentId={selectedDocument.id} csrfToken={csrfToken} canLink={canLinkExisting} onLinked={() => { window.dispatchEvent(new Event('uac:alfresco-document-created')) }} />}
              {!isSent && (canIssueResponse || canLinkResponse) && !selectedAssignments.some(row => row.assignment.userId === userId) &&
                <ResponseComposer documentId={selectedDocument.id} csrfToken={csrfToken} canLink={canLinkResponse}
                  onLinked={onAttentionChanged} onEmit={canIssueResponse ? onEmitResponse : undefined} />}
              {dispatchRecords.filter((record) => record.documentId === selectedDocument.id).flatMap((record) => record.recipients || []).filter((assignment) => assignment.userId === userId).map((assignment) => <AttentionActions key={assignment.id} documentId={selectedDocument.id} assignment={assignment} csrfToken={csrfToken} canAttend={canAttend} canReviewOwnAttention={canReviewOwnAttention} canIssue={canIssueResponse} canLink={canLinkResponse} onChanged={onAttentionChanged} onEmit={onEmitResponse} />)}
              {showClosure && (!isSent || selectedAssignments.length > 0) && <ClosurePanel autoEvaluate actorId={userId} documentId={selectedDocument.id} csrfToken={csrfToken} onChanged={inbox.refresh} />}
            </> },
            canDispatch && { key: 'derive', label: 'Derivar', icon: 'users', content: <>
              {canDispatch && (!isSent || selectedDocument.documentIdentity?.emissionStatus === 'recorded' && !incompleteAssignmentRead) &&
          (!writeTrialDocumentId || selectedDocument.id === writeTrialDocumentId) && <DispatchPanel actorId={userId} directory={dispatchDirectory} key={`${selectedDocument.id}:${pendingRecipient?.documentId === selectedDocument.id ? pendingRecipient.recipientId : ''}`} document={selectedDocument} error={recipientsError || inbox.error} loading={recipientsLoading} onDispatch={onDispatch} recipients={recipients} allowedRecipientRoles={recipientRoles} assignedUserIds={documentResponsibilities(visibleRecords, selectedDocument.id, true).map((recipient) => recipient.userId)} initialRecipientIds={pendingRecipient?.documentId === selectedDocument.id ? [pendingRecipient.recipientId] : []} />}
            </> },
            showClosure && (!isSent || selectedAssignments.length > 0) && { key: 'review', label: 'Revisar respuestas', icon: 'review', content: <>
              {selectedAssignments.length > 0 && <DispatchAssignmentDetails rows={selectedAssignments} />}
              <ResponseProposals autoLoad assignments={selectedAssignments} documentId={selectedDocument.id} csrfToken={csrfToken} />
            </> },
            { key: 'history', label: 'Historial', icon: 'archive', content: <>
              <RelatedResponses showProposals={false} showOriginals={isSent} documentId={selectedDocument.id} csrfToken={csrfToken} />
              {selectedDispatch && <div className="dispatch-summary"><strong>Registro del despacho: {selectedDispatch.status}</strong><p><b>Instrucción:</b> {selectedDispatch.instruction}</p><p><b>Fecha:</b> {new Date(selectedDispatch.createdAt).toLocaleString('es-PE')} · <b>Prioridad:</b> {selectedDispatch.priority}</p></div>}{incompleteAssignmentRead && <p role="alert">No se pudo verificar el registro de encargos de este documento.</p>}{selectedAssignments.length > 0 && <DispatchAssignmentDetails rows={selectedAssignments} />}{isSent && !incompleteAssignmentRead && !selectedAssignments.length && <p>Sin encargos verificables en tu ámbito de consulta.</p>}
            </> },
          ].filter(Boolean)} />
      </PreviewBoundary>}
    </section>
  )
}
