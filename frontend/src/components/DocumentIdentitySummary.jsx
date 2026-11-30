/* eslint-disable react/prop-types */
const emissionNotice = {
  'not-recorded': 'Sin registro de emisión oficial en Alfresco',
  unverified: 'Metadatos de emisión pendientes de verificar',
  unavailable: 'Información de emisión no disponible',
}
export function DocumentIdentityFields({ identity, compact = false }) {
  const issuer = identity?.officialIssuer
  const Field = compact ? 'span' : 'p'
  const className = compact ? 'table-secondary' : undefined
  return <>
    <Field className={className}>Creado por: {identity?.createdByName || identity?.createdByUserId || 'No disponible'}</Field>
    {identity?.author && <Field className={className}>Autor documental: {identity.author}</Field>}
    {issuer ? <Field className={className}>Emisor oficial: {issuer.userId} · {issuer.documentCode}</Field>
      : <Field className={className}>{emissionNotice[identity?.emissionStatus] ?? emissionNotice.unavailable}</Field>}
    {identity?.originalDependency && <Field className={className}>{issuer ? 'Dependencia emisora' : 'Dependencia de origen'}: {identity.originalDependency}</Field>}
    {!compact && identity?.formalSender && identity.formalSender !== issuer?.userId && <Field>Remitente registrado: {identity.formalSender}</Field>}
  </>
}

export function DocumentIdentitySummary({ identity, dispatch }) {
  return <div className="dispatch-summary">
    <DocumentIdentityFields identity={identity} />
    {Boolean(identity?.emittedFolderEvidence?.length) && <p>Ubicación verificada en Emitidos: {identity.emittedFolderEvidence.join(', ')}.</p>}
    {dispatch && <p><b>Despachado por:</b> {dispatch.senderUserId} · {dispatch.senderDependency?.toUpperCase()}</p>}
  </div>
}
