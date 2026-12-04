import { useEffect, useRef, useState } from 'react'
import { getRecipientDependencies, getRecipientDirectory, listDocumentTypes } from '../api/alfresco'
import { documentPriorities } from '../data/emisorCatalog'
import { PdfPreview } from './PdfPreview'
import { SearchableSelect } from './SearchableSelect'
import { apiFetch } from '../api/client'
import { getDocumentSubmissionError, isDirectorRole } from '../utils/documentValidation'
import { getDocumentCycleYear } from '../utils/documentCycle'

const maxFileSize = 20 * 1024 * 1024
const noRecipientOption = '__no_recipient__'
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
export function DocumentForm({ onSubmit, user, allowAlfrescoUpload = false, panelLabel = 'Panel de Dirección' }) {
  const issuer = user
  const pendingStorageKey = `uac.pending-delivery.${issuer.userId}`
  const [restoredDelivery] = useState(() => {
    try {
      const stored = JSON.parse(window.sessionStorage.getItem(pendingStorageKey))
      return stored?.uncertain === true ? stored : null
    } catch { return null }
  })
  const isDirector = isDirectorRole(issuer.roleId)
  const isOfficial = isDirector || /^(jefe[-_]unidad|especialista)(-|$)/.test(issuer.roleId || '')
  const restoredParameters = restoredDelivery?.officialParameters || {}
  const [dependencyId, setDependencyId] = useState(String(restoredParameters.recipientDependencyId || '').toUpperCase())
  const [selectedPositionId, setSelectedPositionId] = useState(restoredParameters.recipientUserId || '')
  const [specificRecipientId, setSpecificRecipientId] = useState(restoredParameters.specificRecipientUserId || '')
  const [documentType, setDocumentType] = useState(restoredParameters.documentType || '')
  const [documentTypes, setDocumentTypes] = useState(null)
  const [documentTypesError, setDocumentTypesError] = useState('')
  const [documentPeriod, setDocumentPeriod] = useState(restoredParameters.documentPeriod || '')
  const [reservedNumber, setReservedNumber] = useState('')
  const [confirmedNumbering, setConfirmedNumbering] = useState(null)
  const [recipientDependencies, setRecipientDependencies] = useState([])
  const [recipientDirectory, setRecipientDirectory] = useState(null)
  const [dependenciesLoading, setDependenciesLoading] = useState(true)
  const [recipientsLoading, setRecipientsLoading] = useState(false)
  const [recipientsError, setRecipientsError] = useState('')
  const [formError, setFormError] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [uncertainSubmission, setUncertainSubmission] = useState(Boolean(restoredDelivery))
  const [resultDocumentId, setResultDocumentId] = useState('')
  const [emissionDate, setEmissionDate] = useState('')
  const [successWarning, setSuccessWarning] = useState('')
  const [mainDocument, setMainDocument] = useState(null)
  const [validatingPdf, setValidatingPdf] = useState(false)
  const [isDraggingPdf, setIsDraggingPdf] = useState(false)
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
        requestKey,
        officialParameters: payload.officialEmission ? originalParameters || Object.fromEntries(['recipientDependencyId', 'recipientUnitId', 'recipientPositionId', 'recipientUserId', 'recipientRole', 'specificRecipientUserId', 'deliveryMode', 'documentType', 'documentPeriod', 'documentYear', 'subject', 'description', 'priority'].map((key) => [key, payload[key]])) : undefined,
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
  const inputRef = useRef(null)
  const originalParameters = uncertainSubmission && (pendingDelivery.current?.officialParameters || pendingDelivery.current)
  const originalPeriod = originalParameters?.documentPeriod
  const documentYear = originalParameters?.documentYear || originalPeriod?.match(/^\d{4}/)?.[0] || getDocumentCycleYear()
  const academicPeriods = [`${documentYear} - I`, `${documentYear} - II`]
  const availableTypes = documentTypes || []
  const selectedType = availableTypes.find(type => type.value === documentType) ||
    (officialPending ? availableTypes.find(type => type.value.toLowerCase() === documentType.toLowerCase()) : undefined)
  const officialDisabled = isOfficial && issuer.officialWritesEnabled !== true && !(uncertainSubmission && !officialPending)
  const actualDependencyId = dependencyId === noRecipientOption ? '' : dependencyId
  const selectedDependency = recipientDependencies.find((dependency) => dependency.id === actualDependencyId) || null
  const dependencyPrincipals = recipientDirectory?.principals || []
  const selectedRecipient = dependencyPrincipals.find((recipient) => recipient.id === selectedPositionId) || null
  const recipientUnit = selectedRecipient?.unit || null
  const eligibleSpecialists = selectedRecipient?.role === 'jefe-unidad'
    ? (recipientDirectory?.specialists || []).filter((person) => person.unit?.id === selectedRecipient.unit?.id && person.supervisor?.id === selectedRecipient.id)
    : selectedRecipient?.role === 'direccion' ? recipientDirectory?.specialists || [] : []
  const selectedSpecialist = eligibleSpecialists.find((person) => person.id === specificRecipientId) || null
  const directionPosition = selectedRecipient ? { id: selectedRecipient.id, title: selectedRecipient.role, recipientName: selectedRecipient.displayName } : null

  const [numbering, setNumbering] = useState(null)
  const [counterError, setCounterError] = useState('')
  const selection = documentType + ':' + documentPeriod
  const currentPreview = numbering?.selection === selection ? numbering.data : null
  const counter = { last: currentPreview?.last ?? '', next: reservedNumber || currentPreview?.next || '' }

  useEffect(() => {
    let active = true
    listDocumentTypes()
      .then(types => { if (active) setDocumentTypes(types) })
      .catch(error => { if (active) setDocumentTypesError(error.message) })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!isOfficial) return
    const controller = new AbortController()
    const query = new URLSearchParams({ documentType, documentPeriod })
    const timer = window.setTimeout(async () => {
      try {
        const response = await apiFetch('/api/documents/official-emissions/numbering?' + query, {
          credentials: 'include', signal: controller.signal, cache: 'no-store',
        })
        const data = await response.json()
        if (!response.ok) {
          const messages = {
            DOCUMENT_ISSUER_CONFIGURATION_REQUIRED: 'Esta cuenta no tiene una unidad emisora autorizada.',
            DOCUMENT_ISSUER_MEMBERSHIP_NOT_VERIFIED: 'No se pudo confirmar la asignación vigente de la cuenta a la unidad emisora.',
            DOCUMENT_ISSUER_CODE_CONFLICT: 'El código autorizado no coincide con la unidad registrada.',
            NUMBERING_LEGACY_CLASSIFICATION_REQUIRED: 'Hay documentos históricos pendientes de conciliación en Emitidos.',
          }
          throw new Error(messages[data.error] || '')
        }
        if (!controller.signal.aborted) { setNumbering({ selection, data }); setCounterError('') }
      } catch (error) {
        if (!controller.signal.aborted) {
          setNumbering(null)
          setCounterError(error.message || 'No se pudo verificar el emisor o consultar el correlativo.')
        }
      }
    }, 250)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [isOfficial, documentType, documentPeriod, selection])

  useEffect(() => {
    let active = true
    getRecipientDependencies()
      .then((entries) => { if (active) { setRecipientDependencies(entries); setRecipientsError('') } })
      .catch((error) => { if (active) setRecipientsError(error.message) })
      .finally(() => { if (active) setDependenciesLoading(false) })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!actualDependencyId) { setRecipientDirectory(null); setSelectedPositionId(''); setSpecificRecipientId(''); return undefined }
    let active = true
    setRecipientDirectory(null)
    const load = () => {
      setRecipientsLoading(true)
      getRecipientDirectory(actualDependencyId)
        .then((result) => { if (active) { setRecipientDirectory(result); setRecipientsError('') } })
        .catch((error) => { if (active) setRecipientsError(error.message) })
        .finally(() => { if (active) setRecipientsLoading(false) })
    }
    const refresh = () => { if (document.visibilityState === 'visible') load() }
    load()
    const timer = window.setInterval(refresh, 60_000)
    window.addEventListener('focus', refresh)
    window.addEventListener('uac:hierarchy-changed', refresh)
    return () => { active = false; window.clearInterval(timer); window.removeEventListener('focus', refresh); window.removeEventListener('uac:hierarchy-changed', refresh) }
  }, [actualDependencyId])

  const unlockAfterEdit = () => {
    if (lock.current && !uncertainSubmission) {
      lock.current = false
      token.current = createToken()
      setSubmitted(false)
      setResultDocumentId('')
      setEmissionDate('')
      setSuccessWarning('')
      setReservedNumber('')
      setConfirmedNumbering(null)
    }
  }

  const choosePdfFile = async (file) => {
    if (!file) return
    unlockAfterEdit()
    setValidatingPdf(true)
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

  const choosePdf = (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    void choosePdfFile(file)
  }

  const handlePdfDrop = (event) => {
    event.preventDefault()
    setIsDraggingPdf(false)
    void choosePdfFile(event.dataTransfer.files?.[0])
  }

  const handleSubmit = async (event) => {
    event.preventDefault()
    if (!allowAlfrescoUpload || officialDisabled) {
      setFormError('El envío no está disponible en este momento.')
      return
    }
    if (submitting || validatingPdf) return
    // A pending delivery must reuse its node, even when the restored form is empty.
    if (uncertainSubmission && !officialPending) {
      const nodeId = pendingNodeId || recoveryNodeId.trim()
      if (!isDirector || !/^[a-zA-Z0-9-]+$/.test(nodeId)) {
        setFormError('El envío anterior quedó pendiente. Introduce el ID del PDF que está en Emitidos para reintentar su distribución sin volver a cargarlo.')
        return
      }
      await retryDelivery(nodeId)
      return
    }
    if (lock.current || !event.currentTarget.reportValidity()) return
    if (!selectedType) {
      setFormError(documentTypesError || 'Selecciona un tipo documental disponible en el catálogo de Alfresco.')
      return
    }
    if (isOfficial && !dependencyId) {
      setFormError('Elige una oficina destinataria o la opción de emisión sin destinatario.')
      return
    }
    if (dependencyId && dependencyId !== noRecipientOption && !selectedDependency) {
      setFormError('La dependencia seleccionada ya no está disponible. Revisa el destino antes de continuar.')
      return
    }
    const values = new FormData(event.currentTarget)
    const validationError = getDocumentSubmissionError({
      fields: { documentType, documentPeriod, priority: values.get('priority'), subject: values.get('subject'), description: values.get('description') },
      officialEmission: isOfficial, issuer, dependency: selectedDependency, unit: recipientUnit, position: directionPosition,
      recipient: selectedRecipient, counter: { ...counter, next: counter.next || 'pending' }, counterError: uncertainSubmission ? '' : counterError, counterPending: !reservedNumber, mainDocument,
    })
    if (validationError) {
      setFormError(validationError)
      return
    }
    const destinationLabel = selectedDependency ? `a ${selectedDependency.name}, para ${selectedRecipient.displayName}${selectedSpecialist ? ` y ${selectedSpecialist.displayName}` : ''}` : 'sin destinatario'
    if (!window.confirm(`¿Confirmas la emisión del documento ${destinationLabel}?`)) return
    lock.current = true
    setSubmitting(true)
    setFormError('')
    let result
    try {
      const payload = {
        submissionToken: token.current,
        officialEmission: isOfficial,
        destinationId: selectedDependency?.id || '',
        destination: selectedDependency?.name || '',
        recipientDependencyId: selectedDependency?.id || '',
        recipientUserId: selectedRecipient?.id || '',
        recipientName: directionPosition?.recipientName || '',
        recipientRole: selectedRecipient?.role || '',
        recipientUnit: recipientUnit?.name || '',
        recipientUnitId: recipientUnit?.id || '',
        recipientPositionId: directionPosition?.id || '',
        specificRecipientUserId: selectedSpecialist?.id || '',
        deliveryMode: !selectedDependency ? 'NO_RECIPIENT' : String(selectedDependency.id).toUpperCase() === String(issuer.dependencyId || '').toUpperCase() ? 'INTERNAL' : 'INTER_OFFICE',
        receiptCategory: selectedDependency ? 'por-atender' : '',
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
    setUncertainSubmission(false)
    setReservedNumber(result.document.originalConsecutive || '')
    setConfirmedNumbering({ code: result.document.issuerCode, cycle: result.document.documentYear, number: result.document.originalConsecutive, period: result.document.documentIdentity?.officialIssuer?.period })
    setResultDocumentId(result.document.id)
    setEmissionDate(result.document.emissionDate || '')
    setSuccessWarning(result.warning || '')
    setSubmitted(true)
    clearPending()
  }

  const retryDelivery = async (nodeId = pendingNodeId) => {
    if (!allowAlfrescoUpload || submitting || !nodeId || !pendingDelivery.current) return
    const payload = pendingDelivery.current
    if (!payload.recipientDependencyId || !payload.receiptCategory) {
      setFormError('No se conservó el destino del envío anterior. Es necesario revisar ese envío antes de distribuirlo.')
      return
    }
    setPendingNodeId(nodeId)
    rememberPending(payload, nodeId)
    setSubmitting(true)
    try {
      const result = await onSubmit({ ...payload, existingNodeId: nodeId })
      if (!result?.ok) {
        setFormError(result?.error || 'No se pudo confirmar la distribución. El PDF conserva su ID.')
        return
      }
      setResultDocumentId(result.document.id)
      setEmissionDate(result.document.emissionDate || '')
      setSuccessWarning(result.warning || '')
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

  const options = [
    { id: noRecipientOption, label: 'Sin destinatario (emisión sin destinatario)', disabled: false },
    ...recipientDependencies.map((dependency) => ({
      id: dependency.id,
      label: `${dependency.name} · ${dependency.acronym}`,
      disabled: dependency.currentEmissionFlowSupportsReception !== true,
    })),
  ]
  const principalOptions = dependencyPrincipals.map((recipient) => ({
    id: recipient.id,
    label: `${recipient.displayName} · ${recipient.role === 'direccion' ? 'Dirección' : 'Jefatura'}${recipient.unit ? ` · ${recipient.unit.name}` : ''}`,
    disabled: recipient.deliveryAvailable !== true,
  }))
  const specialistOptions = eligibleSpecialists.map((specialist) => ({
    id: specialist.id,
    label: `${specialist.displayName} · ${specialist.unit?.name || 'Unidad no registrada'}`,
    disabled: specialist.deliveryAvailable !== true,
  }))
  const number = confirmedNumbering?.number || currentPreview?.next
  const numberCode = confirmedNumbering?.code || currentPreview?.documentCode
  const numberCycle = confirmedNumbering?.cycle || currentPreview?.cycle
  const numberPeriod = confirmedNumbering ? confirmedNumbering.period : currentPreview?.organizationalSeries ? documentPeriod : ''
  const numberPreview = number && numberCode && numberCycle
    ? documentType.toLocaleUpperCase('es') + ' N.° ' + number + '-' + numberCycle + '-' + numberCode + (numberPeriod ? ' · ' + numberPeriod : '')
    : 'Se confirma con los datos registrados por Alfresco al emitir'

  return (
    <section aria-labelledby="document-form-title" className="document-form-page">
      <p className="breadcrumb">{panelLabel}</p>
      <h1 id="document-form-title">Nuevo documento</h1>
      <form className="document-form" noValidate onChange={unlockAfterEdit} onSubmit={handleSubmit}>
        <fieldset className="form-section"><legend>I. Destinatario</legend><div className="form-grid form-grid--recipient">
          <div className="recipient-selectors">
            <SearchableSelect label="Oficina destinataria" disabled={dependenciesLoading} onChange={(value) => { unlockAfterEdit(); setDependencyId(value); setSelectedPositionId(''); setSpecificRecipientId(''); setRecipientsError('') }} options={options} placeholder="Elige una oficina" required value={dependencyId} />
            <SearchableSelect label="Destinatario" disabled={!actualDependencyId || dependenciesLoading || recipientsLoading} onChange={(value) => { unlockAfterEdit(); setSelectedPositionId(value); setSpecificRecipientId('') }} options={principalOptions} placeholder="Selecciona Dirección o jefatura" required={Boolean(actualDependencyId)} value={selectedPositionId} />
            <SearchableSelect label="Especificar destinatario (opcional)" disabled={!selectedRecipient || dependenciesLoading || recipientsLoading || specialistOptions.length === 0} onChange={(value) => { unlockAfterEdit(); setSpecificRecipientId(value) }} options={specialistOptions} placeholder="Selecciona un especialista, si corresponde" value={specificRecipientId} />
          </div>
          <aside className="position-description recipient-description" aria-live="polite">
            <h2>Descripción</h2>
            {!selectedDependency && <p>{dependencyId === noRecipientOption ? 'Emisión sin destinatario. El documento quedará únicamente en Emitidos.' : 'Selecciona una oficina para consultar su estructura organizacional.'}</p>}
            {selectedDependency && <><strong>{selectedDependency.name}</strong><p>{selectedDependency.description || 'Descripción no registrada'}</p></>}
            {recipientDirectory?.directorResolution === 'AMBIGUOUS' && <p>Hay varias personas activas con función de Dirección. Selecciona explícitamente al destinatario; no se asigna un titular automáticamente.</p>}
            {selectedRecipient && <><strong>{selectedRecipient.displayName}</strong><p>{selectedRecipient.role === 'direccion' ? 'Dirección' : `Jefatura · ${recipientUnit?.name || 'Unidad no registrada'}`}</p><p>{recipientUnit?.description || (selectedRecipient.role === 'direccion' ? 'Descripción no registrada' : 'Funciones no registradas')}</p></>}
            {selectedSpecialist && <><strong>{selectedSpecialist.displayName}</strong><p>Especialista · {selectedSpecialist.unit?.name || 'Unidad no registrada'}</p><p>{selectedSpecialist.specialty || 'Especialidad no registrada'} · {selectedSpecialist.functions || 'Funciones no registradas'}</p></>}
          </aside>
          {(dependenciesLoading || recipientsLoading) && <p className="form-message" role="status">Consultando la estructura institucional…</p>}
          {recipientsError && <p className="form-message form-message--error" role="alert">{recipientsError}</p>}
          {selectedDependency && !dependenciesLoading && !recipientsLoading && recipientDirectory && principalOptions.length === 0 && <p className="form-message" role="status">No se encontraron destinatarios activos con asignaciones vigentes en esta oficina.</p>}
        </div></fieldset>

        <fieldset className="form-section"><legend>II. Identificación documental</legend><div className="form-grid">
          <label className="form-field"><span>Tipo documental <b aria-hidden="true">*</b></span><select disabled={!availableTypes.length} name="documentType" onChange={(event) => { unlockAfterEdit(); setDocumentType(event.target.value) }} required value={selectedType?.value || ''}><option value="">{documentTypesError ? 'Catálogo no disponible' : !documentTypes ? 'Consultando catálogo…' : availableTypes.length ? 'Selecciona un tipo' : 'No hay tipos autorizados'}</option>{availableTypes.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}</select></label>
          {documentTypesError && <p className="form-message form-message--error" role="alert">{documentTypesError}</p>}
          <label className="form-field"><span>Año documental</span><input name="documentYear" readOnly value={documentYear} /></label>
          {isOfficial && <label className="form-field"><span>Periodo de la serie <b aria-hidden="true">*</b></span>{originalPeriod
            ? <input name="documentPeriod" readOnly value={originalPeriod} />
            : <select name="documentPeriod" onChange={(event) => { unlockAfterEdit(); setDocumentPeriod(event.target.value) }} required value={documentPeriod}><option value="">Selecciona un periodo</option>{academicPeriods.map((period) => <option key={period} value={period}>{period}</option>)}</select>}</label>}
          <label className="form-field"><span>Último correlativo institucional</span><input readOnly value={counter.last === '' ? 'Se valida al emitir' : counter.last} /></label>
          <label className="form-field"><span>Correlativo a emitir</span><input readOnly value={counter.next || 'Lo asigna Alfresco al emitir'} /></label>
          <label className="form-field"><span>Ciclo documental</span><input readOnly value={confirmedNumbering?.cycle || documentYear} /></label>
          <label className="form-field"><span>Sigla de oficina emisora</span><input readOnly value={currentPreview?.officeCode || issuer.acronym} /></label>
          {currentPreview?.unitCode && <label className="form-field"><span>Sigla de unidad emisora</span><input readOnly value={currentPreview.unitCode} /></label>}
          <label className="form-field"><span>Código del emisor</span><input placeholder="Pendiente de asignación" readOnly value={currentPreview?.issuerGroup || issuer.issuerCode || ''} /></label>
          <label className="form-field form-field--full"><span>Vista previa del número documental</span><output className="document-number-preview">{numberPreview}</output></label>
        </div>{currentPreview?.proposal && <p className="form-message" role="status">Vista previa de la serie propuesta. La emisión oficial está deshabilitada.</p>}{counterError && <p className="form-message form-message--error" role="alert">{counterError}</p>}</fieldset>

        <fieldset className="form-section"><legend>III. Información del documento</legend><div className="form-grid">
          <label className="form-field"><span>Remitente</span><input readOnly value={issuer.name} /></label>
          <label className="form-field"><span>Cargo</span><input readOnly value={issuer.position} /></label>
          <label className="form-field form-field--full"><span>Oficina de origen</span><input readOnly value={issuer.office} /></label>
          {!isDirector && <label className="form-field"><span>Unidad de origen</span><input readOnly value={issuer.unitName || ''} /></label>}
          <label className="form-field form-field--full"><span>Asunto <b aria-hidden="true">*</b></span><input autoComplete="off" defaultValue={restoredParameters.subject || ''} maxLength="180" name="subject" required /></label>
          <div className="form-field"><span>Fecha de emisión</span><output className="read-only-value">{emissionDate ? new Date(emissionDate).toLocaleString('es-PE') : 'Se asignará al confirmar el envío.'}</output></div>
          <label className="form-field"><span>Prioridad {isOfficial && <b aria-hidden="true">*</b>}</span><select defaultValue={restoredParameters.priority || ''} name="priority" required={isOfficial}><option value="">Selecciona una prioridad</option>{documentPriorities.map((priority) => <option key={priority} value={priority}>{priority}</option>)}</select></label>
          <label className="form-field form-field--full"><span>Descripción <b aria-hidden="true">*</b></span><textarea defaultValue={restoredParameters.description || ''} maxLength="2000" name="description" required rows="4" /></label>
        </div></fieldset>

        <fieldset className="form-section"><legend>IV. Documento principal</legend><div className={`file-section file-drop-zone${isDraggingPdf ? ' file-drop-zone--active' : ''}`} onDragEnter={(event) => { event.preventDefault(); setIsDraggingPdf(true) }} onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setIsDraggingPdf(false) }} onDragOver={(event) => event.preventDefault()} onDrop={handlePdfDrop}>
          <input accept="application/pdf,.pdf" hidden onChange={choosePdf} ref={inputRef} type="file" />
          <button className="button-secondary" onClick={() => inputRef.current?.click()} type="button">{mainDocument ? 'Sustituir documento' : 'Subir documento'}</button>
          <span className="file-drop-zone__hint">o arrastra un archivo PDF aquí</span>
          {mainDocument && <div className="selected-file"><strong>{mainDocument.name}</strong><span>PDF · {sizeLabel(mainDocument.size)}</span><button className="button-secondary button-remove-file" onClick={() => { unlockAfterEdit(); setMainDocument(null); setFormError('') }} type="button">Quitar documento</button></div>}
          {mainDocument && <div className="main-document-preview"><PdfPreview blob={mainDocument} declaredMimeType={mainDocument.type} fileName={mainDocument.name} /></div>}
        </div></fieldset>

        <fieldset className="form-section"><legend>V. Documentos adjuntos</legend><p className="form-capability-note">La asociación de documentos adjuntos aún no está disponible.</p></fieldset>
        <fieldset className="form-section"><legend>VI. Antecedentes o documentos relacionados</legend><p className="form-capability-note">La búsqueda y vinculación de antecedentes aún no está disponible.</p></fieldset>
        {formError && <p className="form-message form-message--error" role="alert">{formError}</p>}
        {submitted && <p className="form-message" role="status">Documento enviado correctamente. ID Alfresco: {resultDocumentId}</p>}
        {successWarning && <p className="form-message form-message--error" role="status">{successWarning}</p>}
        {uncertainSubmission && !officialPending && isDirector && <p className="form-message" role="status">Hay un envío anterior pendiente. Puedes reintentar su distribución usando el mismo PDF de Emitidos, sin completar nuevamente el formulario.</p>}
        {uncertainSubmission && !isOfficial && <p className="form-message" role="alert">Carga genérica pendiente de verificación en la carpeta destinataria. No vuelvas a cargar el PDF antes de revisar el resultado. ID Alfresco: {pendingNodeId || 'no confirmado'}</p>}
        {uncertainSubmission && !officialPending && !pendingNodeId && isDirector && <label className="form-field"><span>ID del PDF que ya está en Emitidos</span><input autoComplete="off" onChange={(event) => setRecoveryNodeId(event.target.value)} placeholder="Pega el ID Alfresco del documento existente" value={recoveryNodeId} /></label>}
        {uncertainSubmission && officialPending && <p className="form-message" role="alert">Emision pendiente de conciliacion. Conserva la misma clave y vuelve a seleccionar el mismo PDF y los mismos datos. No crees otra emision. Clave: {token.current}</p>}
        {pendingNodeId && isDirector && <p className="form-message" role="status">PDF almacenado en Emitidos. Distribución pendiente. ID Alfresco: {pendingNodeId}</p>}
        {officialDisabled && <p className="form-message" role="status">La emisión oficial está deshabilitada.</p>}
        <div className="form-actions"><button className="button-primary" disabled={!allowAlfrescoUpload || officialDisabled || validatingPdf || submitting || submitted || uncertainSubmission && !isOfficial} type="submit">{validatingPdf ? 'Validando PDF...' : submitting ? 'Procesando envío...' : submitted ? 'Envío confirmado' : uncertainSubmission ? !isOfficial ? 'Carga pendiente de verificación' : officialPending ? 'Conciliar emisión pendiente' : 'Reintentar solo la distribución' : 'Enviar documento'}</button></div>
      </form>
    </section>
  )
}
