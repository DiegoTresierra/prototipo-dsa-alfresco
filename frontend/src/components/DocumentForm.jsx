import { useEffect, useRef, useState } from 'react'
import { listDocumentTypes, listEligibleDocumentRecipients, listOfficialRecipientDirectory } from '../api/alfresco'
import { documentPriorities } from '../data/emisorCatalog'
import { PdfPreview } from './PdfPreview'
import { SearchableSelect } from './SearchableSelect'
import { directorReceiptOptions, getDocumentSubmissionError, isDirectorRole } from '../utils/documentValidation'
import { getDocumentCycleYear } from '../utils/documentCycle'

const maxFileSize = 20 * 1024 * 1024
const createToken = () => globalThis.crypto.randomUUID()
function extensionOf(name) { return name.split('.').pop()?.toLowerCase() || '' }
function sizeLabel(size) { return size < 1024 * 1024 ? Math.max(1, Math.round(size / 1024)) + ' KB' : (size / (1024 * 1024)).toFixed(2) + ' MB' }

async function validatePdf(file) {
  if (extensionOf(file.name) !== 'pdf') return 'Selecciona un archivo PDF.'
  if (file.type && file.type.toLowerCase() !== 'application/pdf') return 'El tipo MIME del archivo no es PDF.'
  if (!file.size || file.size > maxFileSize) return 'El archivo debe tener contenido y no superar 20 MB.'
  const signature = new Uint8Array(await file.slice(0, 5).arrayBuffer())
  return String.fromCharCode(...signature) === '%PDF-' ? '' : 'El contenido no tiene una firma PDF válida.'
}

/* eslint-disable react/prop-types */
export function DocumentForm({ onSubmit, user, allowAlfrescoUpload = false, directorDeliveryRetryAvailable = false, allowGenericCreation = true, panelLabel = 'Panel de Dirección' }) {
  const issuer = user
  const pendingStorageKey = `uac.pending-delivery.${issuer.userId}`
  const [restoredDelivery] = useState(() => {
    try {
      const stored = JSON.parse(window.sessionStorage.getItem(pendingStorageKey))
      return stored?.uncertain === true ? stored : null
    } catch { return null }
  })
  const directorRole = isDirectorRole(issuer.roleId)
  const canIssue = directorRole || /^(jefe[-_]unidad|especialista)(-|$)/.test(issuer.roleId || '')
  const [useGenericCreation, setUseGenericCreation] = useState(restoredDelivery?.official === false)
  const canChooseMode = canIssue && allowGenericCreation && issuer.genericCreationAvailable === true
  const isOfficial = canIssue && !(canChooseMode && useGenericCreation)
  const isDirector = directorRole && isOfficial
  const restoredParameters = restoredDelivery?.officialParameters || {}
  const [dependencyId, setDependencyId] = useState(restoredParameters.recipientDependencyId || '')
  const [selectedPositionId, setSelectedPositionId] = useState(restoredParameters.recipientPositionId || '')
  const [documentType, setDocumentType] = useState(restoredParameters.documentType || '')
  const [reservedNumber, setReservedNumber] = useState('')
  const [confirmedNumbering, setConfirmedNumbering] = useState(null)
  const [recipients, setRecipients] = useState([])
  const [documentTypes, setDocumentTypes] = useState([])
  const [documentTypesError, setDocumentTypesError] = useState('')
  const [recipientsLoading, setRecipientsLoading] = useState(!isOfficial)
  const [recipientsError, setRecipientsError] = useState('')
  const [formError, setFormError] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [distributionConfirmed, setDistributionConfirmed] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [uncertainSubmission, setUncertainSubmission] = useState(Boolean(restoredDelivery))
  const [resultDocumentId, setResultDocumentId] = useState('')
  const [emissionDate, setEmissionDate] = useState('')
  const [successWarning, setSuccessWarning] = useState('')
  const [mainDocument, setMainDocument] = useState(null)
  const [validatingPdf, setValidatingPdf] = useState(false)
  const [officialDependencies, setOfficialDependencies] = useState([])
  const [specificRecipients, setSpecificRecipients] = useState([])
  const [specificRecipientId, setSpecificRecipientId] = useState(restoredParameters.specificRecipientUserId || '')
  const lock = useRef(false)
  const pendingDelivery = useRef(restoredDelivery)
  const [pendingNodeId, setPendingNodeId] = useState(restoredDelivery?.existingNodeId || '')
  const [recoveryNodeId, setRecoveryNodeId] = useState('')
  const rememberPending = (payload, nodeId = '') => {
    try {
      const previous = JSON.parse(window.sessionStorage.getItem(pendingStorageKey) || 'null')
      const requestKey = payload.submissionToken || payload.requestKey || ''
      const originalParameters = previous?.official && previous.requestKey === requestKey ? previous.officialParameters : null
      window.sessionStorage.setItem(pendingStorageKey, JSON.stringify({
        uncertain: true,
        official: payload.officialEmission === true,
        officialDistributionPending: payload.officialDistributionPending === true,
        requestKey,
        officialParameters: payload.officialEmission ? originalParameters || Object.fromEntries(['recipientDependencyId', 'recipientUnitId', 'recipientPositionId', 'recipientUserId', 'recipientRole', 'specificRecipientUserId', 'deliveryMode', 'documentType', 'documentPeriod', 'subject', 'description', 'priority'].map((key) => [key, payload[key]])) : undefined,
        existingNodeId: nodeId,
        recipientDependencyId: payload.recipientDependencyId,
        receiptCategory: payload.receiptCategory,
      }))
    } catch { /* The visible ID still permits manual reconciliation. */ }
  }
  const clearPending = () => {
    try { window.sessionStorage.removeItem(pendingStorageKey) } catch { /* storage may be unavailable */ }
  }
  const token = useRef(restoredDelivery?.requestKey || createToken())
  const officialPending = isOfficial && (pendingDelivery.current?.officialEmission === true || restoredDelivery?.official === true)
  const previousSelection = pendingDelivery.current?.officialParameters || pendingDelivery.current
  const previousOfficeReceipt = previousSelection?.deliveryMode === 'INTER_OFFICE' ||
    previousSelection?.recipientRole === 'direccion' && !previousSelection.specificRecipientUserId
  const officialDistributionPending = Boolean(pendingNodeId && (pendingDelivery.current?.officialDistributionPending ||
    officialPending && previousOfficeReceipt))
  const inputRef = useRef(null)
  const documentYear = getDocumentCycleYear()
  const documentPeriod =
    uncertainSubmission &&
    typeof restoredParameters.documentPeriod === 'string' &&
    restoredParameters.documentPeriod.trim()
      ? restoredParameters.documentPeriod
      : documentYear
  const recipientDependencies = isDirector
    ? directorReceiptOptions(officialDependencies, issuer.distributionDependencies || [])
    : [...new Set(recipients.map(recipient => recipient.dependency))]
      .map(code => ({ id: code, name: code.toUpperCase(), available: true }))
  const officialDisabled = isOfficial && issuer.officialWritesEnabled !== true && !(uncertainSubmission && !officialPending)
  const genericUnavailable = !isOfficial && issuer.genericCreationAvailable === false
  const selectedDependency = recipientDependencies.find(dependency => dependency.id === dependencyId)
  const dependencyRecipients = recipients.filter(recipient => recipient.dependency === dependencyId)
  const selectedRecipient = dependencyRecipients.find(recipient => recipient.id === selectedPositionId) || null
  const recipientUnit = selectedRecipient?.unit || null
  const directionPosition = selectedRecipient
    ? { id: selectedRecipient.id, title: selectedRecipient.functionalRole, recipientName: selectedRecipient.displayName }
    : null
  const availableSpecialists = specificRecipients.filter(person => person.deliveryAvailable &&
    (selectedRecipient?.functionalRole === 'direccion' ||
      selectedRecipient?.functionalRole === 'jefe-unidad' && person.unit?.id === recipientUnit?.id &&
      person.supervisor?.id === selectedRecipient.id))

  const counter = { last: '', next: reservedNumber }
  const counterError = ''

  useEffect(() => {
    let active = true
    listDocumentTypes()
      .then((entries) => { if (active) setDocumentTypes(entries) })
      .catch((error) => { if (active) setDocumentTypesError(error.message) })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (isOfficial && !isDirector) return undefined
    let active = true
    const load = isDirector ? listOfficialRecipientDirectory() : listEligibleDocumentRecipients()
    load.then(entries => {
      if (!active) return
      if (isDirector) setOfficialDependencies(entries.dependencies)
      else setRecipients(entries)
    }).catch(error => { if (active) setRecipientsError(error.message) })
      .finally(() => { if (active) setRecipientsLoading(false) })
    return () => { active = false }
  }, [isOfficial, isDirector])

  useEffect(() => {
    if (!isDirector || !dependencyId) return undefined
    let active = true
    setRecipientsLoading(true)
    setRecipientsError('')
    setRecipients([])
    setSpecificRecipients([])
    listOfficialRecipientDirectory(dependencyId)
      .then(directory => {
        if (!active) return
        setRecipients(directory.principals.map(person => ({
          ...person, dependency: person.dependency.toLowerCase(), functionalRole: person.role,
        })))
        setSpecificRecipients(directory.specialists)
      })
      .catch(error => { if (active) setRecipientsError(error.message) })
      .finally(() => { if (active) setRecipientsLoading(false) })
    return () => { active = false }
  }, [isDirector, dependencyId])

  const selectCreationMode = (event) => {
    unlockAfterEdit()
    setUseGenericCreation(event.target.value === 'generic')
    setDependencyId('')
    setSelectedPositionId('')
    setSpecificRecipientId('')
    setRecipients([])
    setSpecificRecipients([])
    setRecipientsError('')
    setFormError('')
    setRecipientsLoading(true)
  }

  const unlockAfterEdit = () => {
    if (lock.current && !uncertainSubmission) {
      lock.current = false
      token.current = createToken()
      setSubmitted(false)
      setDistributionConfirmed(false)
      setResultDocumentId('')
      setEmissionDate('')
      setSuccessWarning('')
      setReservedNumber('')
      setConfirmedNumbering(null)
    }
  }

  const choosePdf = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    unlockAfterEdit()
    setValidatingPdf(true)
    setMainDocument(null)
    try {
      const error = await validatePdf(file)
      if (error) {
        setFormError(error)
        return
      }
      setMainDocument(file)
      setFormError('')
    } catch {
      setFormError('No se pudo leer el PDF seleccionado. Vuelve a seleccionarlo.')
    } finally {
      setValidatingPdf(false)
    }
  }



  const handleSubmit = async (event) => {
    event.preventDefault()
    if (!allowAlfrescoUpload || officialDisabled || genericUnavailable) {
      setFormError('El envío no está disponible en este momento.')
      return
    }
    if (submitting || validatingPdf) return
    if (officialDistributionPending) {
      await retryDelivery(pendingNodeId)
      return
    }
    // A pending delivery must reuse its node, even when the restored form is empty.
    if (uncertainSubmission && !officialPending) {
      if (isDirector && !directorDeliveryRetryAvailable) {
        setFormError('El reintento de distribución está deshabilitado hasta verificar el destino y sus permisos.')
        return
      }
      const nodeId = pendingNodeId || recoveryNodeId.trim()
      if (!isDirector || !/^[a-zA-Z0-9-]+$/.test(nodeId)) {
        setFormError('El envío anterior quedó pendiente. Introduce el ID del PDF que está en Emitidos para reintentar su distribución sin volver a cargarlo.')
        return
      }
      await retryDelivery(nodeId)
      return
    }
    if (lock.current || !event.currentTarget.reportValidity()) return
    if (dependencyId && !selectedDependency && !uncertainSubmission) {
      setFormError('La dependencia seleccionada ya no está disponible. Revisa el destino antes de continuar.')
      return
    }
    const values = new FormData(event.currentTarget)
    const validationError = getDocumentSubmissionError({
      fields: { documentType, documentPeriod, priority: values.get('priority'), subject: values.get('subject'), description: values.get('description') },
      officialEmission: isOfficial, issuer, dependency: selectedDependency, unit: recipientUnit, position: directionPosition,
      recipient: selectedRecipient || (uncertainSubmission ? { deliveryAvailable: true } : null), counter: { ...counter, next: counter.next || 'pending' }, counterError, counterPending: !reservedNumber, mainDocument,
    })
    if (validationError) {
      setFormError(validationError)
      return
    }
    lock.current = true
    setSubmitting(true)
    setFormError('')
    let result
    try {
      const previous = pendingDelivery.current?.officialParameters || pendingDelivery.current || restoredParameters
      const recipientUserId = uncertainSubmission ? previous.recipientUserId || '' : selectedRecipient?.id || ''
      const payload = {
        submissionToken: token.current,
        officialEmission: isOfficial,
        reconcileOnly: uncertainSubmission && officialPending,
        destinationId: selectedDependency?.id || '',
        destination: selectedDependency?.name || '',
        recipientDependencyId: selectedDependency?.id || (uncertainSubmission ? dependencyId : ''),
        recipientUserId,
        recipientName: directionPosition?.recipientName || '',
        recipientRole: recipientUserId ? (uncertainSubmission ? previous.recipientRole : directionPosition?.title) || '' : '',
        recipientUnit: recipientUnit?.name || '',
        recipientUnitId: recipientUserId ? (uncertainSubmission ? previous.recipientUnitId : recipientUnit?.id) || '' : '',
        deliveryMode: uncertainSubmission ? previous.deliveryMode || '' :
          !recipientUserId && isDirector && selectedDependency?.officeReceiptAvailable ? 'INTER_OFFICE' : '',
        specificRecipientUserId: recipientUserId ? (uncertainSubmission ? previous.specificRecipientUserId : specificRecipientId) || '' : '',
        recipientPositionId: directionPosition?.id || '',
        recipientInboxNodeId: selectedRecipient?.inboxNodeId || '',
        receiptCategory: isDirector && (selectedDependency || uncertainSubmission && dependencyId) ? 'por-atender' : '',
        documentType,
        documentPeriod,
        originalConsecutive: '',
        documentYear,
        issuingAcronym: issuer.acronym,
        issuerCode: issuer.issuerCode,
        issuerUnitAcronym: issuer.unitAcronym,
        sender: issuer.name,
        senderPosition: issuer.position,
        originatingDependency: issuer.office,
        originatingUnit: issuer.unitName,
        subject: String(values.get('subject')).trim(),
        priority: values.get('priority'),
        description: String(values.get('description')).trim(),
        attachmentName: mainDocument.name,
        attachmentSize: mainDocument.size,
        attachmentType: 'application/pdf',
        mainDocument: { name: mainDocument.name, format: 'PDF', mimeType: 'application/pdf', size: mainDocument.size },
        mainDocumentFile: mainDocument,
      }
      pendingDelivery.current = payload
      // Preserve an uncertain operation before the request, including reloads in flight.
      rememberPending(payload)
      result = await onSubmit(payload)
    } catch (error) {
      result = { ok: false, error: error.message || 'No se pudo completar el envío a Alfresco.' }
    }
    setSubmitting(false)
    if (!result?.ok) {
      if (result?.emittedNodeId) setPendingNodeId(result.emittedNodeId)
      if (result?.uncertain || (uncertainSubmission && officialPending)) {
        setUncertainSubmission(true)
        if (isOfficial) lock.current = false
        rememberPending(pendingDelivery.current, result.emittedNodeId)
      }
      else {
        lock.current = false
        clearPending()
      }
      setFormError(result?.error || 'Alfresco no confirmó la creación del documento.')
      return
    }
    setReservedNumber(result.document.originalConsecutive || '')
    setConfirmedNumbering({ code: result.document.issuerCode, cycle: result.document.documentYear, number: result.document.originalConsecutive })
    setResultDocumentId(result.document.id)
    setEmissionDate(result.document.emissionDate || '')
    if (result.distributionPending) {
      pendingDelivery.current = { ...pendingDelivery.current, officialDistributionPending: true }
      setPendingNodeId(result.document.id)
      rememberPending(pendingDelivery.current, result.document.id)
      setUncertainSubmission(true)
      setFormError(result.distributionError || '')
      return
    }
    setUncertainSubmission(false)
    setSuccessWarning(result.warning || '')
    setDistributionConfirmed(result.distributionConfirmed === true)
    setSubmitted(true)
    clearPending()
  }

  const retryDelivery = async (nodeId = pendingNodeId) => {
    if (!allowAlfrescoUpload || (!officialDistributionPending && !directorDeliveryRetryAvailable) || submitting || !nodeId || !pendingDelivery.current) return
    const payload = pendingDelivery.current
    if (!payload.recipientDependencyId || !payload.receiptCategory) {
      setFormError('No se conservó el destino del envío anterior. Es necesario revisar ese envío antes de distribuirlo.')
      return
    }
    setPendingNodeId(nodeId)
    rememberPending(payload, nodeId)
    setSubmitting(true)
    try {
      const result = await onSubmit({ ...payload, existingNodeId: nodeId, officialDistributionPending,
        officialEmission: officialDistributionPending || Boolean(payload.officialEmission) })
      if (!result?.ok || result.distributionPending) {
        setFormError(result?.distributionError || result?.error || 'No se pudo confirmar la distribución. El PDF conserva su ID.')
        return
      }
      if (officialDistributionPending) {
        setReservedNumber(result.document.originalConsecutive || '')
        setConfirmedNumbering({ code: result.document.issuerCode, cycle: result.document.documentYear, number: result.document.originalConsecutive })
      }
      setResultDocumentId(result.document.id)
      setEmissionDate(result.document.emissionDate || '')
      setSuccessWarning(result.warning || '')
      setDistributionConfirmed(result.distributionConfirmed === true)
      setSubmitted(true)
      setUncertainSubmission(false)
      setPendingNodeId('')
      setFormError('')
      clearPending()
    } catch {
      setFormError('No se pudo confirmar la distribución. Puedes reintentar usando el mismo ID.')
    } finally {
      setSubmitting(false)
    }
  }

  const options = recipientDependencies.map(dependency => ({ id: dependency.id, label: dependency.name, disabled: !dependency.available }))
  const numberPreview = confirmedNumbering?.number && confirmedNumbering.code && confirmedNumbering.cycle
    ? `${documentType.toLocaleUpperCase('es')} N.° ${confirmedNumbering.number}-${confirmedNumbering.cycle}-${confirmedNumbering.code}`
    : 'Se confirma con los datos registrados por Alfresco al emitir'

  return (
    <section aria-labelledby="document-form-title" className="document-form-page">
      <p className="breadcrumb">{panelLabel}</p>
      <h1 id="document-form-title">Nuevo documento</h1>
      <form className="document-form" noValidate onChange={unlockAfterEdit} onSubmit={handleSubmit}>
        {canChooseMode && <label className="form-field"><span>Modo de registro</span>
          <select value={isOfficial ? 'official' : 'generic'} onChange={selectCreationMode} disabled={uncertainSubmission || submitting}>
            <option value="official">Emisión oficial</option>
            <option value="generic">Carga a una bandeja personal</option>
          </select>
        </label>}
        {isOfficial ? <p className="form-message">La emisión propia usa un código institucional comprobado en Alfresco. Sin destinatario, el original permanece en Emitidos. El número se confirma al emitir.</p>
          : <p className="form-message">La carga personal registra el PDF sin asignarle un correlativo oficial.</p>}
        <p className="form-message">Anexos y antecedentes aún no están habilitados.</p>
        {(isDirector || !isOfficial) && <fieldset className="form-section"><legend>I. Destinatario</legend><div className="form-grid form-grid--recipient">
          <SearchableSelect label="Dependencia destinataria" disabled={uncertainSubmission || submitting} onChange={(value) => { unlockAfterEdit(); setDependencyId(value); setSelectedPositionId(''); setSpecificRecipientId('') }} options={options} placeholder="Sin destinatario (opcional)" required={!isOfficial} value={dependencyId} />
          <label className="form-field"><span>Cuenta destinataria</span><select disabled={!dependencyId || recipientsLoading || uncertainSubmission} onChange={(event) => { unlockAfterEdit(); setSelectedPositionId(event.target.value); setSpecificRecipientId('') }} required={Boolean(dependencyId) && !uncertainSubmission && !isDirector} value={selectedPositionId}><option value="">{isDirector ? 'Bandeja de la dirección' : 'Selecciona una cuenta verificada'}</option>{dependencyRecipients.map(recipient => <option disabled={isDirector ? !recipient.deliveryAvailable : !recipient.inboxNodeId} key={recipient.id} value={recipient.id}>{recipient.displayName} · {recipient.functionalRole}</option>)}</select></label>
          {isDirector && availableSpecialists.length > 0 && <label className="form-field"><span>Especialista destinatario (opcional)</span><select value={specificRecipientId} disabled={uncertainSubmission} onChange={event => { unlockAfterEdit(); setSpecificRecipientId(event.target.value) }}><option value="">Sin especialista adicional</option>{availableSpecialists.map(person => <option key={person.id} value={person.id}>{person.displayName}</option>)}</select></label>}

          <aside className="position-description" aria-live="polite"><h2>Destinatario seleccionado</h2><p><strong>{directionPosition?.recipientName || selectedDependency?.name || 'Selecciona una dependencia'}</strong></p><p>{directionPosition?.title || ''}</p>{!isDirector && <p>Unidad y código institucional pendientes de verificación. La relación se verifica en Alfresco.</p>}</aside>
          {isDirector && !options.length && <p className="form-message" role="status">Sin dependencias destinatarias configuradas para distribución.</p>}
          {recipientsError && <p className="form-message form-message--error" role="alert">{recipientsError}</p>}
          {!isDirector && !recipientsLoading && !recipientsError && recipients.length === 0 && <p className="form-message" role="status">No hay destinatarios habilitados con bandeja configurada.</p>}
        </div></fieldset>}

        <fieldset className="form-section"><legend>II. Identificación documental</legend><div className="form-grid">
          <label className="form-field"><span>Tipo documental <b aria-hidden="true">*</b></span><select name="documentType" onChange={(event) => { unlockAfterEdit(); setDocumentType(event.target.value) }} disabled={!documentTypes.length} required value={documentType}><option value="">Selecciona un tipo</option>{documentTypes.map((type) => <option key={type.value} value={type.value}>{type.label}</option>)}</select>{documentTypesError && <small role="alert">{documentTypesError}</small>}</label>
          <label className="form-field">
  <span>Año documental</span>
  <input
    type="text"
    name="documentPeriod"
    value={documentPeriod}
    readOnly
  />
  <small>Calculado automáticamente según el ciclo institucional.</small>
</label>
          <label className="form-field"><span>Último correlativo institucional</span><input readOnly value={counter.last || 'Se consulta al confirmar'} /></label>
          <label className="form-field"><span>Correlativo a emitir</span><input readOnly value={counter.next} placeholder="Se asignará al confirmar" /></label>
          <label className="form-field"><span>Ciclo documental</span><input readOnly value={confirmedNumbering?.cycle || 'Se determina al emitir'} /></label>
          <label className="form-field"><span>Sigla de oficina emisora</span><input readOnly value={issuer.acronym} /></label>
          <label className="form-field"><span>Código del emisor</span><input placeholder="Pendiente de asignación" readOnly value={issuer.issuerCode || ''} /></label>
          <label className="form-field form-field--full"><span>Vista previa del número documental</span><output className="document-number-preview">{numberPreview}</output></label>
        </div>{counterError && <p className="form-message form-message--error" role="alert">{counterError}</p>}</fieldset>

        <fieldset className="form-section"><legend>III. Información del remitente</legend><div className="form-grid">
          <label className="form-field"><span>Remitente</span><input readOnly value={issuer.name} /></label>
          <label className="form-field"><span>Cargo</span><input readOnly value={issuer.position} /></label>
          <label className="form-field form-field--full"><span>Oficina de origen</span><input readOnly value={issuer.office} /></label>
          {!isDirector && <label className="form-field form-field--full"><span>Unidad de origen</span><input readOnly value={issuer.unitName || ''} /></label>}
        </div></fieldset>

        <fieldset className="form-section"><legend>IV. Información del documento</legend><div className="form-grid">
          <label className="form-field form-field--full"><span>Asunto <b aria-hidden="true">*</b></span><input autoComplete="off" defaultValue={restoredParameters.subject || ''} maxLength="180" name="subject" required /></label>
          <div className="form-field"><span>Fecha de emisión</span><output className="read-only-value">{emissionDate ? new Date(emissionDate).toLocaleString('es-PE') : 'Se asignará al confirmar el envío.'}</output></div>
          <label className="form-field"><span>Prioridad {isOfficial && <b aria-hidden="true">*</b>}</span><select defaultValue={restoredParameters.priority || ''} name="priority" required={isOfficial}><option value="">Selecciona una prioridad</option>{documentPriorities.map((priority) => <option key={priority} value={priority}>{priority}</option>)}</select></label>
          <label className="form-field form-field--full"><span>Descripción <b aria-hidden="true">*</b></span><textarea defaultValue={restoredParameters.description || ''} maxLength="2000" name="description" required rows="4" /></label>
        </div></fieldset>

        <fieldset className="form-section"><legend>Documento principal</legend><div className="file-section">
          <input accept="application/pdf,.pdf" hidden onChange={choosePdf} ref={inputRef} type="file" />
          <button className="button-secondary" onClick={() => inputRef.current?.click()} type="button">{mainDocument ? 'Sustituir documento' : 'Subir documento'}</button>
          {mainDocument && <div className="selected-file"><strong>{mainDocument.name}</strong><span>PDF · {sizeLabel(mainDocument.size)}</span></div>}
          <div className="main-document-preview"><PdfPreview blob={mainDocument} declaredMimeType={mainDocument?.type} emptyMessage="Selecciona un PDF para ver la vista previa." fileName={mainDocument?.name || 'documento.pdf'} /></div>
        </div></fieldset>


        {formError && <p className="form-message form-message--error" role="alert">{formError}</p>}
        {submitted && <p className="form-message" role="status">{distributionConfirmed ? 'Emisión y distribución confirmadas.' : 'Documento enviado correctamente.'} ID Alfresco: {resultDocumentId}</p>}
        {successWarning && <p className="form-message form-message--error" role="status">{successWarning}</p>}
        {uncertainSubmission && !officialPending && isDirector && <p className="form-message" role="status">Hay un envío anterior pendiente. Puedes reintentar su distribución usando el mismo PDF de Emitidos, sin completar nuevamente el formulario.</p>}
        {uncertainSubmission && !isOfficial && <p className="form-message" role="alert">Carga genérica pendiente de verificación en la carpeta destinataria. No vuelvas a cargar el PDF antes de revisar el resultado. ID Alfresco: {pendingNodeId || 'no confirmado'}</p>}
        {uncertainSubmission && !officialPending && !pendingNodeId && isDirector && <label className="form-field"><span>ID del PDF que ya está en Emitidos</span><input autoComplete="off" onChange={(event) => setRecoveryNodeId(event.target.value)} placeholder="Pega el ID Alfresco del documento existente" value={recoveryNodeId} /></label>}
        {uncertainSubmission && officialPending && !officialDistributionPending && <p className="form-message" role="alert">Emision pendiente de conciliacion. Conserva la misma clave y vuelve a seleccionar el mismo PDF y los mismos datos. No crees otra emision. Clave: {token.current}</p>}
        {pendingNodeId && isDirector && <p className="form-message" role="status">Documento creado, distribución pendiente. ID Alfresco: {pendingNodeId}</p>}
        {uncertainSubmission && !officialPending && isDirector && !directorDeliveryRetryAvailable && <p className="form-message" role="status">El reintento de distribución está deshabilitado hasta verificar el destino y sus permisos.</p>}
        {officialDisabled && <p className="form-message" role="status">La emisión oficial está deshabilitada.</p>}
        {genericUnavailable && <p className="form-message" role="status">La creación dirigida requiere una bandeja personal configurada para el destinatario.</p>}
        <div className="form-actions"><button className="button-primary" disabled={!allowAlfrescoUpload || officialDisabled || genericUnavailable || uncertainSubmission && !officialPending && isDirector && !directorDeliveryRetryAvailable || validatingPdf || submitting || submitted || uncertainSubmission && !isOfficial} type="submit">{validatingPdf ? 'Validando PDF...' : submitting ? 'Procesando envío...' : submitted ? 'Envío confirmado' : officialDistributionPending ? 'Reintentar solo la distribución' : uncertainSubmission ? !isOfficial ? 'Carga pendiente de verificación' : officialPending ? 'Conciliar emisión pendiente' : 'Reintentar solo la distribución' : 'Enviar documento'}</button></div>
      </form>
    </section>
  )
}
