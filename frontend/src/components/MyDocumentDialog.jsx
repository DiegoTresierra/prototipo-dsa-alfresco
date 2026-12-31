import { useEffect, useId, useRef, useState } from 'react'
import { DocumentBadges } from './DocumentBadges'
import { DocumentTimeline } from './DocumentTimeline'
import { Icon } from './Icon'
import { PdfPreview } from './PdfPreview'
import { getClosureEvaluation } from '../api/alfresco'
import { formatDocumentTimestamp } from '../utils/documentFormat'
import { identityForDisplay } from '../utils/documentIdentity'
import { buildDocumentTimeline } from '../utils/documentTimeline'
import { documentRecipientLabel, officialDocumentTitle } from '../utils/documentViews'

const tabs = [['information', 'Información'], ['responses', 'Respuestas'], ['journey', 'Recorrido']]

/* eslint-disable react/prop-types */
function Fact({ label, children }) {
  return <div><dt>{label}</dt><dd>{children || 'No registrado'}</dd></div>
}

function DocumentJourney({ document, records, mayReadClosure, active, children }) {
  const [detail, setDetail] = useState(null)
  useEffect(() => {
    if (!active || !mayReadClosure || detail) return undefined
    let current = true
    getClosureEvaluation(document.id).then(evaluation => {
      if (current) setDetail({ evaluation })
    }).catch(() => { if (current) setDetail({ unavailable: true }) })
    return () => { current = false }
  }, [active, detail, document.id, mayReadClosure])
  const { events } = buildDocumentTimeline(document, records, detail?.evaluation, {
    requireCompleteScope: true, restrictToRecords: !mayReadClosure,
  })
  return <>
    {mayReadClosure && !detail && <p role="status">Consultando el registro documental…</p>}
    {detail?.unavailable && <p role="status">No se pudo verificar el cierre. Se muestran los eventos disponibles.</p>}
    {!mayReadClosure && <p>El recorrido muestra los registros accesibles para tu usuario.</p>}
    {!events.length && (!mayReadClosure || detail) && <p role="status">No hay eventos disponibles con los permisos actuales.</p>}
    <DocumentTimeline events={events} />
    {children}
  </>
}

export function MyDocumentDialog({ document, records, responses, journeyActions, mayReadClosure, onClose }) {
  const dialog = useRef(null)
  const id = useId()
  const [tab, setTab] = useState('information')
  const [pdfOpen, setPdfOpen] = useState(false)
  const title = officialDocumentTitle(document)
  const subject = document.subject !== document.attachmentName ? document.subject : ''
  const dispatch = records[0]
  const identity = identityForDisplay(document, dispatch)
  const issuer = identity?.officialIssuer

  useEffect(() => { if (!dialog.current.open) dialog.current.showModal() }, [])

  function navigateTabs(event) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const current = tabs.findIndex(([value]) => value === tab)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
      : (current + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length
    setTab(tabs[next][0])
    event.currentTarget.querySelectorAll('[role=tab]')[next].focus()
  }

  return <dialog ref={dialog} className="my-document-dialog" aria-labelledby={id + '-title'} onClose={onClose}>
    <header className="tracking-modal__header my-document-dialog__header">
      <div><h2 id={id + '-title'}>Detalle del documento</h2>
        <p>{title === document.attachmentName ? 'Denominación oficial no registrada' : title}</p></div>
      <button className="tracking-modal__close" aria-label="Cerrar detalle" type="button" autoFocus
        onClick={() => dialog.current.close()}><Icon name="close" size={18} /></button>
    </header>
    <div className="my-document-dialog__body">
      <section className="my-document-dialog__summary" aria-label="Resumen del documento">
        <dl className="my-documents__details">
          {subject && subject !== title && <Fact label="Asunto">{subject}</Fact>}
          <Fact label="Destinatario">{documentRecipientLabel(document)}</Fact>
          <Fact label="Dependencia emisora">{identity?.originalDependency || document.emittedOrigin?.dependency}</Fact>
          <Fact label="Registro">{document.createdAt && formatDocumentTimestamp(document.createdAt)}</Fact>
          <Fact label="Prioridad"><DocumentBadges document={document} /></Fact>
          <Fact label="Estado"><DocumentBadges document={document} showStatus /></Fact>
        </dl>
        <button type="button" className="button-primary" aria-expanded={pdfOpen} aria-controls={id + '-pdf'} onClick={() => setPdfOpen(!pdfOpen)}>
          <Icon name="file" size={17} /> {pdfOpen ? 'Ocultar PDF' : 'Ver PDF'}
        </button>
      </section>
      <div id={id + '-pdf'} hidden={!pdfOpen}>
        {pdfOpen && <PdfPreview nodeId={document.id} fileName={document.attachmentName} declaredMimeType={document.mimeType || document.attachmentType} />}
      </div>
      <div className="tracking-tabs my-document-dialog__tabs" role="tablist" aria-label="Secciones del detalle" onKeyDown={navigateTabs}>
        {tabs.map(([value, label]) => <button key={value} type="button" role="tab" id={`${id}-${value}`} aria-controls={`${id}-${value}-panel`}
          aria-selected={tab === value} tabIndex={tab === value ? 0 : -1} className="button-secondary" onClick={() => setTab(value)}>{label}</button>)}
      </div>
      <section role="tabpanel" id={id + '-information-panel'} aria-labelledby={id + '-information'} hidden={tab !== 'information'}>
        <dl className="my-documents__details">
          <Fact label="Fecha documental">{document.emissionDate && formatDocumentTimestamp(document.emissionDate)}</Fact>
          <Fact label="Autor documental">{identity?.author}</Fact>
          <Fact label="Usuario creador">{identity?.createdByName || identity?.createdByUserId}</Fact>
          <Fact label="Emisor oficial">{issuer?.userId}</Fact>
          <Fact label="Usuario que realizó el despacho">{dispatch?.senderUserId}</Fact>
        </dl>
        {document.description && <p>{document.description}</p>}
        {document.contentWarning && <p className="form-message--error">PDF registrado sin contenido</p>}
        <details className="my-document-dialog__section"><summary>Información técnica</summary>
          <dl className="my-documents__details"><Fact label="Archivo">{document.attachmentName}</Fact>
            <Fact label="Identificador de Alfresco">{document.id}</Fact>{issuer?.documentCode && <Fact label="Código emisor">{issuer.documentCode}</Fact>}
          </dl>
        </details>
      </section>
      <section role="tabpanel" id={id + '-responses-panel'} aria-labelledby={id + '-responses'} hidden={tab !== 'responses'}>{responses}</section>
      <section role="tabpanel" id={id + '-journey-panel'} aria-labelledby={id + '-journey'} hidden={tab !== 'journey'}>
        <DocumentJourney document={document} records={records} mayReadClosure={mayReadClosure} active={tab === 'journey'}>{journeyActions}</DocumentJourney>
      </section>
    </div>
  </dialog>
}
