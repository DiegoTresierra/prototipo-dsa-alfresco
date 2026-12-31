import { useEffect, useId, useRef, useState } from 'react'
import { PdfPreview } from './PdfPreview'
import { Icon } from './Icon'
import { formatDocumentTimestamp } from '../utils/documentFormat'
import { deliveryDeadline, formatDeliveryDeadline } from '../utils/deliveryDeadline'
import { formatOfficialDocumentName } from '../utils/officialNumberPreview'
import { identityForDisplay } from '../utils/documentIdentity'
import './AssignmentDialog.css'

const assignmentTabs = [['respond', 'Responder', 'review'], ['derive', 'Reasignar', 'users']]
const statusLabels = { ASIGNADO: 'Asignado', DESPACHADO: 'Despachado', ATENDIDO: 'Atendido' }

/* eslint-disable react/prop-types */
export function AssignmentDialog({ document, dispatch = {}, assignment = {}, now, onClose, respond, derive, panels, summary, initialTab }) {
  const dialog = useRef(null)
  const id = useId()
  const tabs = panels ? panels.map(({ key, label, icon }) => [key, label, icon]) : assignmentTabs
  const [selected, setTab] = useState(initialTab || tabs[0][0])
  const tab = tabs.some(([key]) => key === selected) ? selected : tabs[0][0]
  const identity = identityForDisplay(document, dispatch)
  const number = document.documentNumber || (identity?.emissionStatus === 'recorded'
    ? formatOfficialDocumentName({ documentType: document.documentType, number: document.originalConsecutive,
      cycle: document.documentYear, code: document.issuerCode }) : '')
  const title = number || document.subject || document.attachmentName
  const deadline = deliveryDeadline(assignment, now)
  const due = deadline.dueDate || deadline.dueAt
  const assigned = assignment.assignedAt || assignment.createdAt || dispatch.createdAt

  useEffect(() => { if (!dialog.current.open) dialog.current.showModal() }, [])

  function navigate(event) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 :
      (tabs.findIndex(([key]) => key === tab) + (event.key === 'ArrowLeft' ? -1 : 1) + tabs.length) % tabs.length
    setTab(tabs[index][0])
    event.currentTarget.querySelectorAll('[role=tab]')[index].focus()
  }

  return <dialog ref={dialog} className="assignment-dialog" aria-labelledby={id + '-title'} onClose={onClose}>
    <div className="assignment-dialog__layout">
      <header className="tracking-modal__header assignment-dialog__heading">
        <div><h2 id={id + '-title'}>{title}</h2>{document.subject && document.subject !== title && <p>{document.subject}</p>}</div>
        <button className="assignment-dialog__close" type="button" aria-label="Cerrar vista" title="Cerrar vista"
          onClick={() => dialog.current.close()}><Icon name="close" /></button>
      </header>
      <div className="assignment-dialog__columns">
        <section className="assignment-dialog__pdf" aria-label="PDF original">
          <PdfPreview fitWidth declaredMimeType={document.mimeType} fileName={document.attachmentName} nodeId={document.id} />
        </section>
        <section className="assignment-dialog__work" aria-label="Gestión del encargo">
          {panels ? summary : <><section className="assignment-dialog__summary" aria-labelledby={id + '-summary'}>
            <h3 id={id + '-summary'}>Información del encargo</h3>
            <dl className="tracking-document-facts assignment-dialog__facts">
            <div><dt>Estado del encargo</dt><dd><span className="assignment-dialog__status">{statusLabels[assignment.status] || assignment.status}</span></dd></div>
            <div><dt>Derivado por</dt><dd>{dispatch.senderUserId || 'No registrado'}</dd></div>
            <div><dt>Dependencia de origen de la derivación</dt><dd>{dispatch.senderDependency?.toUpperCase() || 'No registrada'}</dd></div>
            <div><dt>Dependencia emisora</dt><dd>{identity?.originalDependency || 'No verificada'}</dd></div>
            <div><dt>Fecha y hora de asignación</dt><dd>{assigned ? <time dateTime={assigned}>{formatDocumentTimestamp(assigned)}</time> : 'No registrada'}</dd></div>
            <div><dt>Prioridad</dt><dd>{dispatch.priority || 'No registrada'}</dd></div>
            <div><dt>Fecha límite</dt><dd>{due ? <time dateTime={due}>{formatDeliveryDeadline(deadline)}</time> : 'No definida'}</dd></div>
            </dl>
          </section>
          <section className="assignment-dialog__instruction"><h3>Instrucción de atención</h3><p>{dispatch.instruction || 'No registrada'}</p></section></>}
          <div className="tracking-tabs assignment-dialog__tabs" role="tablist" aria-label="Acciones del encargo" onKeyDown={navigate}>
            {tabs.map(([key, label, icon]) => <button key={key} id={id + '-' + key + '-tab'} type="button" className="button-secondary"
              role="tab" aria-selected={tab === key} aria-controls={id + '-' + key} tabIndex={tab === key ? 0 : -1}
              onClick={() => setTab(key)}><Icon name={icon} size={18} />{label}</button>)}
          </div>
          {panels ? panels.map(({ key, content }) => <section key={key} role="tabpanel" id={id + '-' + key}
            aria-labelledby={id + '-' + key + '-tab'} hidden={tab !== key}>{content}</section>) : <>
          <section role="tabpanel" id={id + '-respond'} aria-labelledby={id + '-respond-tab'} hidden={tab !== 'respond'}>
            {respond}
          </section>
          <section role="tabpanel" id={id + '-derive'} aria-labelledby={id + '-derive-tab'} hidden={tab !== 'derive'}>
            {derive ? <><p>La derivación agrega encargos a destinatarios autorizados y conserva tu encargo original.</p>{derive}</>
              : <p>La derivación de este encargo no está disponible con sus permisos o estado actuales.</p>}
          </section></>}
        </section>
      </div>
    </div>
  </dialog>
}
