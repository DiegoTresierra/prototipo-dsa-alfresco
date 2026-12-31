import { useState } from 'react'
import { getLinkedResponses, getResponseOriginals } from '../api/alfresco'
import { PdfPreview } from './PdfPreview'
import { ResponseComposer } from './ResponseComposer'
import { ResponseProposals } from './ResponseProposals'

/* eslint-disable react/prop-types */
function ResponseSection({ collapsible, title, children }) {
  return collapsible ? <details className="my-document-dialog__section"><summary>{title}</summary>{children}</details> : children
}

export function RelatedResponses({ documentId, canIssue = false, canLink = false, csrfToken, onChanged, onEmit, showOriginals = false, collapsible = false, showProposals = true }) {
  const [result, setResult] = useState(null)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState(null)
  const [originals, setOriginals] = useState(null)
  const load = async () => {
    setBusy(true); setMessage('')
    try { setResult(await getLinkedResponses(documentId)) } catch (error) { setMessage(error.message) } finally { setBusy(false) }
  }
  return <section className={collapsible ? undefined : 'dispatch-summary'}>
    {(showProposals || canIssue || canLink) && <ResponseSection collapsible={collapsible} title="Propuestas y revisiones">
      {showProposals && <ResponseProposals key={documentId} documentId={documentId} csrfToken={csrfToken} />}
      {(canIssue || canLink) && <ResponseComposer documentId={documentId} csrfToken={csrfToken} canLink={canLink} onEmit={canIssue ? onEmit : undefined} onLinked={(result) => { onChanged?.(result); load() }} />}
    </ResponseSection>}
    <ResponseSection collapsible={collapsible} title="Respuestas relacionadas">
      <button type="button" className="button-secondary" disabled={busy} onClick={load}>Consultar respuestas relacionadas</button>
      {result && <div><p>{result.summary.attended} obligaciones atendidas · {result.summary.pending} pendientes. El cierre formal es independiente.</p>
        {result.finalResponses?.map(r => <section key={r.dependency}>
          <h4>Respuesta final de {r.dependency.toUpperCase()}</h4>
          {r.message && <p>{r.message}</p>}
          {r.messages.map((message, index) => <p key={index}>{message}</p>)}
        </section>)}
        {!result.responses.length && <p>No hay respuestas vinculadas.</p>}
        {result.responses.map(response => <div key={response.documentId}>
          <p>{collapsible ? response.node?.properties?.['cm:title'] || response.node?.name || 'Respuesta vinculada' : `Respuesta ${response.documentId}`}
            {' · '}Emisor institucional {response.emitterDependency?.toUpperCase()} · Usuario {response.emittedByUserId}</p>
          {response.available ? <button type="button" className="button-secondary" onClick={() => setPreview(response.node)}>Ver respuesta</button>
            : <p role="alert">Respuesta no disponible con los permisos actuales o relación no verificable.</p>}
        </div>)}
      </div>}
    </ResponseSection>
    {showOriginals && <ResponseSection collapsible={collapsible} title="Originales respondidos">
      <button type="button" className="button-secondary" disabled={busy} onClick={async () => {
        setBusy(true); setMessage('')
        try { setOriginals(await getResponseOriginals(documentId)) } catch (e) { setMessage(e.message) } finally { setBusy(false) }
      }}>Consultar originales respondidos</button>
      {originals && <div>{!originals.complete && <p role="alert">Hay relaciones que no pudieron verificarse. La consulta es parcial.</p>}
        {originals.originals.map(r => <div key={r.originalDocumentId}><p>{!collapsible && `Respuesta → original: ${r.originalDocumentId} · `}{r.node.properties?.['cm:title'] || r.node.name}</p>
          <button type="button" className="button-secondary" onClick={() => setPreview(r.node)}>Ver original respondido</button></div>)}
      </div>}
    </ResponseSection>}
    {message && <p role="alert">{message}</p>}
    {preview && <div><button type="button" className="button-secondary" onClick={() => setPreview(null)}>Cerrar respuesta</button><PdfPreview nodeId={preview.id} originalDocumentId={originals?.originals.some(r => r.originalDocumentId === preview.id) ? undefined : documentId} fileName={preview.name} declaredMimeType={preview.content?.mimeType} /></div>}
  </section>
}
