import { useEffect, useRef, useState } from 'react'
import { getEmittedDocuments, getNodeContent, listDocumentTypes, listEligibleDocumentRecipients, listOfficialRecipientDirectory } from '../api/alfresco'
import { documentPriorities } from '../data/emisorCatalog'
import { PdfPreview } from './PdfPreview'
import { SearchableSelect } from './SearchableSelect'
import { getDocumentSubmissionError, isDirectorRole } from '../utils/documentValidation'
import { getDocumentCycleYear } from '../utils/documentCycle'
import { recipientAccountLabel, verifiedUnitRecipientOptions } from '../utils/documentRecipientOptions'
import { formatOfficialDocumentName, summarizeOfficialSeries } from '../utils/officialNumberPreview'
import { DocumentResultDialog } from './DocumentResultDialog'
import { OfficialDrafts } from './OfficialDrafts'
import { draftRequest } from '../api/officialDrafts'
import { nodeToDocument } from '../utils/documentMapping'
import { formatDocumentTimestamp } from '../utils/documentFormat'
import './DocumentForm.css'
import { sizeLabel, validatePdf } from '../utils/pdfUpload'

const createToken = () => globalThis.crypto.randomUUID()
const readIntent = key => {
  try { return JSON.parse(window.sessionStorage.getItem(key)) } catch { return null }
}
const writeIntent = (key, value) => {
  try {
    if (value) window.sessionStorage.setItem(key, JSON.stringify(value))
    else window.sessionStorage.removeItem(key)
  } catch { /* The in-memory attempt remains available in this form. */ }
}
const officialName = document => document && formatOfficialDocumentName({
  documentType: document.documentType, code: document.issuerCode, cycle: document.documentYear, number: document.originalConsecutive,
})

/* eslint-disable react/prop-types */
export function DocumentForm({ onSubmit, user, allowAlfrescoUpload = false, directorDeliveryRetryAvailable = false, allowGenericCreation = true, panelLabel = 'Panel de Dirección', csrfToken, draftsAvailable = false,
  draftWritesEnabled = false, formalizationEnabled = false, responding = false }) {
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
  const [documentType, setDocumentType] = useState(() => restoredParameters.documentType || readIntent('uac.pending-draft.' + issuer.userId)?.fields?.documentType || '')
  const [numberingPreview, setNumberingPreview] = useState({ status: 'idle' })
  const [numberingRefreshVersion, setNumberingRefreshVersion] = useState(0)
  const [confirmedNumbering, setConfirmedNumbering] = useState(null)
  const [recipients, setRecipients] = useState([])
  const [documentTypes, setDocumentTypes] = useState([])
  const [documentTypesError, setDocumentTypesError] = useState(false)
  const [recipientsLoading, setRecipientsLoading] = useState(!isOfficial || directorRole)
  const [dependenciesLoading, setDependenciesLoading] = useState(true)
  const [recipientsError, setRecipientsError] = useState('')
  const [formError, setFormError] = useState('')
  const [resultDialog, setResultDialog] = useState(null)
  const [draftListOpen, setDraftListOpen] = useState(false)
  const [drafts, setDrafts] = useState(null)
  const [draftsError, setDraftsError] = useState('')
  const [loadingDrafts, setLoadingDrafts] = useState(false)
  const draftStorageKey = 'uac.pending-draft.' + issuer.userId
  const [draftAttempt, setDraftAttempt] = useState(() => readIntent(draftStorageKey))
  const [draft, setDraft] = useState(draftAttempt?.draft || null)
  const [formalization, setFormalization] = useState(null)
  const [receiptCategory, setReceiptCategory] = useState('por-atender')
  const [fields, setFields] = useState(() => ({
    subject: restoredParameters.subject || draftAttempt?.fields?.subject || '', description: restoredParameters.description || draftAttempt?.fields?.description || '', priority: restoredParameters.priority || '',
  }))
  const operationActive = useRef(false)
  const updateField = event => {
    const { name, value } = event.target
    setFields(previous => ({ ...previous, [name]: value }))
  }
  const [submitted, setSubmitted] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [uncertainSubmission, setUncertainSubmission] = useState(Boolean(restoredDelivery))
  const [emissionDate, setEmissionDate] = useState('')
  const [mainDocument, setMainDocument] = useState(null)
  const [validatingPdf, setValidatingPdf] = useState(false)
  const [officialDependencies, setOfficialDependencies] = useState([])
  const [recipientUnits, setRecipientUnits] = useState([])
  const [hierarchyRecipients, setHierarchyRecipients] = useState([])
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
        official: payload.officialEmission === true || payload.official === true,
        officialDistributionPending: payload.officialDistributionPending === true,
        requestKey,
        officialParameters: payload.officialEmission || payload.official ? originalParameters || payload.officialParameters || Object.fromEntries(['recipientDependencyId', 'recipientUnitId', 'recipientPositionId', 'recipientUserId', 'recipientRole', 'specificRecipientUserId', 'deliveryMode', 'documentType', 'documentPeriod', 'subject', 'description', 'priority'].map((key) => [key, payload[key]])) : undefined,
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
  const previousOfficeReceipt = ['INTER_OFFICE', 'INTERNAL'].includes(previousSelection?.deliveryMode) ||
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
  const officeTargets = new Set((issuer.distributionDependencies || []).map(code => code.toLowerCase()))
  const recipientDependencies = isDirector
    ? officialDependencies
      .filter(dependency => !draft || officeTargets.has(dependency.id.toLowerCase()) && dependency.officeReceiptAvailable === true)
      .map(dependency => ({ ...dependency, id: dependency.id.toLowerCase() }))
    : officialDependencies
      .filter(dependency => dependency.available === true && recipients.some(recipient =>
        recipient.dependency?.toLowerCase() === dependency.id.toLowerCase() && Boolean(recipient.inboxNodeId)))
      .map(dependency => ({ ...dependency, id: dependency.id.toLowerCase() }))
  const officialDisabled = isOfficial && issuer.officialWritesEnabled !== true && !(uncertainSubmission && !officialPending)
  const genericUnavailable = !isOfficial && issuer.genericCreationAvailable === false
  const selectedDependency = recipientDependencies.find(dependency => dependency.id === dependencyId)
  const officeDestination = Boolean(selectedDependency?.officeReceiptAvailable && officeTargets.has(dependencyId))
  const selfLabel = person => person.id === issuer.userId ? ' (mi cuenta)' : ''
  const officeLabel = dependency => dependency.id === issuer.dependencyId?.toLowerCase() ? ' (mi dependencia)' : ''
  const dependencyRecipients = recipients.filter(recipient => recipient.dependency?.toLowerCase() === dependencyId.toLowerCase())
  const selectedRecipient = dependencyRecipients.find(recipient => recipient.id === selectedPositionId) || null
  const recipientUnit = selectedRecipient?.unit || null
  const unitRecipientOptions = verifiedUnitRecipientOptions(recipientUnits, dependencyRecipients, dependencyId)
  const availableAccounts = dependencyRecipients.filter(recipient => !isDirector || recipient.functionalRole === 'direccion' && recipient.deliveryAvailable)
  useEffect(() => {
    if (dependenciesLoading || uncertainSubmission || !dependencyId) return
    if (!recipientDependencies.some(dependency => dependency.id === dependencyId && dependency.available === true)) {
      setDependencyId('')
      setSelectedPositionId('')
      setSpecificRecipientId('')
    }
  }, [dependenciesLoading, dependencyId, recipientDependencies, uncertainSubmission])
  useEffect(() => {
    if (recipientsLoading || uncertainSubmission || !selectedPositionId) return
    if (!dependencyRecipients.some(recipient => recipient.id === selectedPositionId)) {
      setSelectedPositionId('')
      setSpecificRecipientId('')
    }
  }, [dependencyRecipients, recipientsLoading, selectedPositionId, uncertainSubmission])
  const directionPosition = selectedRecipient
    ? { id: selectedRecipient.id, title: selectedRecipient.functionalRole, recipientName: selectedRecipient.displayName }
    : null
  const availableSpecialists = specificRecipients.filter(person => person.deliveryAvailable &&
    (selectedRecipient?.functionalRole === 'direccion' ||
      selectedRecipient?.functionalRole === 'jefe-unidad' && person.unit?.id === recipientUnit?.id &&
      person.supervisor?.id === selectedRecipient.id))

  const counter = {
    last: numberingPreview.status === 'verified' ? numberingPreview.last : '',
    next: numberingPreview.status === 'verified' ? String(numberingPreview.next) : '',
  }

  useEffect(() => {
    let active = true
    listDocumentTypes()
      .then((entries) => { if (active) setDocumentTypes(entries) })
      .catch((error) => { if (active) { console.warn('[Catálogo documental]', error.message); setDocumentTypesError(true) } })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!isOfficial || !documentType || !issuer.issuerCode || uncertainSubmission) {
      setNumberingPreview({ status: !isOfficial ? 'not-applicable' : 'idle' })
      return undefined
    }
    let active = true
    setNumberingPreview({ status: 'loading' })
    getEmittedDocuments()
      .then(emitted => {
        if (!active) return
        setNumberingPreview(summarizeOfficialSeries(emitted, {
          documentCode: issuer.issuerCode,
          documentType,
          cycle: documentYear,
          dependencyId: issuer.dependencyId,
        }))
      })
      .catch(error => {
        if (active) setNumberingPreview({ status: 'pending', reason: error.message })
      })
    return () => { active = false }
  }, [documentType, documentYear, issuer.dependencyId, issuer.issuerCode, isOfficial, numberingRefreshVersion, uncertainSubmission])

  useEffect(() => {
    if (isOfficial && !isDirector) return undefined
    let active = true
    setDependenciesLoading(true)
    const load = async () => {
      try {
        if (isDirector) {
          const directory = await listOfficialRecipientDirectory()
          if (active) setOfficialDependencies(directory.dependencies)
          return
        }
        const [directoryResult, recipientResult] = await Promise.allSettled([
          listOfficialRecipientDirectory(), listEligibleDocumentRecipients(),
        ])
        if (!active) return
        if (recipientResult.status === 'rejected') throw recipientResult.reason
        setRecipients(recipientResult.value.map(recipient => ({
          ...recipient, dependency: String(recipient.dependency || '').toLowerCase(),
        })))
        if (directoryResult.status === 'fulfilled') setOfficialDependencies(directoryResult.value.dependencies)
        else setRecipientsError(directoryResult.reason.message)
      } catch (error) {
        if (active) setRecipientsError(error.message)
      } finally {
        if (active) { if (!isDirector) setRecipientsLoading(false); setDependenciesLoading(false) }
      }
    }
    load()
    return () => { active = false }
  }, [isOfficial, isDirector])

  useEffect(() => {
    if (!dependencyId) {
      setRecipientUnits([])
      setHierarchyRecipients([])
      setSpecificRecipients([])
      if (isDirector) setRecipients([])
      setRecipientsLoading(false)
      return undefined
    }
    let active = true
    setRecipientsLoading(true)
    setRecipientsError('')
    setRecipientUnits([])
    setHierarchyRecipients([])
    setSpecificRecipients([])
    listOfficialRecipientDirectory(dependencyId)
      .then(directory => {
        if (!active) return
        setRecipientUnits(directory.units || [])
        setHierarchyRecipients([...directory.principals, ...directory.specialists])
        if (isDirector) setRecipients(directory.principals.map(person => ({
          ...person, dependency: person.dependency.toLowerCase(), functionalRole: person.role,
        })))
        setSpecificRecipients(directory.specialists)
      })
      .catch(error => { if (active) setRecipientsError(error.message) })
      .finally(() => { if (active) setRecipientsLoading(false) })
    return () => { active = false }
  }, [isDirector, dependencyId])

  const selectCreationMode = (event) => {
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

  const choosePdf = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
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
    if (operationActive.current || submitted || draftAttempt) return
    if (draft) {
      await formalizeDraft()
      return
    }
    if (!allowAlfrescoUpload || officialDisabled || genericUnavailable) {
      showError('El envío no está disponible para tu sesión.')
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
    if (lock.current) return
    if (dependencyId && !selectedDependency && !uncertainSubmission) {
      showError('La dependencia seleccionada ya no está disponible. Revisa el destino antes de continuar.')
      return
    }
    const validationError = getDocumentSubmissionError({
      fields: { documentType, documentPeriod, priority: fields.priority, subject: fields.subject, description: fields.description },
      officialEmission: isOfficial, issuer, dependency: selectedDependency && { ...selectedDependency, officeReceiptAvailable: officeDestination }, unit: recipientUnit, position: directionPosition,
      recipient: selectedRecipient || (uncertainSubmission ? { deliveryAvailable: true } : null), counter: { ...counter, next: counter.next || 'pending' }, counterPending: numberingPreview.status !== 'verified', mainDocument,
    })
    if (validationError) {
      showError(validationError)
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
        recipientName: availableSpecialists.find(person => person.id === specificRecipientId)?.displayName || directionPosition?.recipientName || '',
        recipientRole: recipientUserId ? (uncertainSubmission ? previous.recipientRole : directionPosition?.title) || '' : '',
        recipientUnit: recipientUnit?.name || '',
        recipientUnitId: recipientUserId ? (uncertainSubmission ? previous.recipientUnitId : recipientUnit?.id) || '' : '',
        deliveryMode: uncertainSubmission ? previous.deliveryMode || '' :
          !recipientUserId && isDirector && officeDestination ?
            (dependencyId === issuer.dependencyId?.toLowerCase() ? 'INTERNAL' : 'INTER_OFFICE') : '',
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
        subject: fields.subject.trim(),
        priority: fields.priority,
        description: fields.description.trim(),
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
      result = { ok: false, uncertain: true, error: error.message }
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
      showError(result?.error || 'Alfresco no confirmó el registro.', {
        pending: result?.uncertain || (uncertainSubmission && officialPending),
      })
      return
    }
    if (isOfficial) {
      const emittedNumbering = {
        code: result.document.issuerCode,
        cycle: result.document.documentYear,
        number: result.document.originalConsecutive,
        documentType: result.document.documentType,
      }
      emittedNumbering.officialName = formatOfficialDocumentName(emittedNumbering)
      setConfirmedNumbering(emittedNumbering)
      setNumberingRefreshVersion(version => version + 1)
    }
    setEmissionDate(result.document.emissionDate || '')
    if (result.distributionPending) {
      pendingDelivery.current = { ...pendingDelivery.current, officialDistributionPending: true }
      setPendingNodeId(result.document.id)
      rememberPending(pendingDelivery.current, result.document.id)
      setUncertainSubmission(true)
      showError('El original ya está en Emitidos. Reintenta solo la distribución.', { pending: true, heading: 'Emisión registrada, distribución pendiente' })
      return
    }
    setUncertainSubmission(false)
    showEmission(result, isOfficial, pendingDelivery.current)
    setSubmitted(true)
    clearPending()
  }

  const retryDelivery = async (nodeId = pendingNodeId) => {
    if (!allowAlfrescoUpload || (!officialDistributionPending && !directorDeliveryRetryAvailable) || submitting || operationActive.current || !nodeId || !pendingDelivery.current) return
    const payload = pendingDelivery.current
    if (!payload.recipientDependencyId || !payload.receiptCategory) {
      setFormError('No se conservó el destino del envío anterior. Es necesario revisar ese envío antes de distribuirlo.')
      return
    }
    operationActive.current = true
    setPendingNodeId(nodeId)
    rememberPending(payload, nodeId)
    setSubmitting(true)
    try {
      const result = await onSubmit({ ...payload, existingNodeId: nodeId, officialDistributionPending,
        officialEmission: officialDistributionPending || Boolean(payload.officialEmission) })
      if (!result?.ok || result.distributionPending) {
        showError('El original ya está registrado. Puedes reintentar solo la distribución.', { pending: true, heading: 'Distribución pendiente' })
        return
      }
      if (officialDistributionPending) {
        const emittedNumbering = {
          code: result.document.issuerCode,
          cycle: result.document.documentYear,
          number: result.document.originalConsecutive,
          documentType: result.document.documentType,
        }
        emittedNumbering.officialName = formatOfficialDocumentName(emittedNumbering)
        setConfirmedNumbering(emittedNumbering)
        setNumberingRefreshVersion(version => version + 1)
      }
      setEmissionDate(result.document.emissionDate || '')
      showEmission(result, officialDistributionPending, payload)
      setSubmitted(true)
      setUncertainSubmission(false)
      setPendingNodeId('')
      setFormError('')
      clearPending()
    } catch {
      showError('Puedes reintentar la distribución del original sin volver a emitirlo.', { pending: true, heading: 'Distribución pendiente' })
    } finally {
      operationActive.current = false
      setSubmitting(false)
    }
  }

  function showError(message, { pending = false, heading, forDraft = false } = {}) {
    setResultDialog({ title: forDraft ? 'Borradores' : 'Envío de documento',
      kind: pending ? 'pending' : 'error',
      heading: heading || (pending ? 'Operación pendiente de confirmación' : forDraft ? 'No se pudo guardar el borrador' : 'No se pudo enviar el documento'),
      message, action: 'Volver al formulario' })
  }

  function showEmission(result, official, payload) {
    const document = result.document
    const date = document.officialDelivery?.createdAt || document.emissionDate || document.createdAt
    setResultDialog({
      title: 'Envío de documento', kind: 'success',
      heading: result.distributionConfirmed ? 'Documento enviado correctamente' : official ? 'Documento emitido correctamente' : 'Documento registrado correctamente',
      message: result.warning || (result.distributionConfirmed ? 'La distribución del original está confirmada.' : official ? 'El original está disponible en Emitidos.' : 'El PDF quedó registrado en la bandeja seleccionada.'),
      facts: [
        ['Nombre oficial', officialName(document)],
        ['Correlativo', document.originalConsecutive],
        ['Destinatario', result.distributionConfirmed || !official ? document.recipientName || payload?.recipientName || payload?.destination : ''],
        ['Fecha y hora', date && formatDocumentTimestamp(date)],
      ],
      after: () => { resetForm(); result.onAcknowledged?.() },
    })
  }

  function resetForm() {
    setFields({ subject: '', description: '', priority: '' })
    setDocumentType(''); setMainDocument(null)
    setDependencyId(''); setSelectedPositionId(''); setSpecificRecipientId('')
    setDraft(null); setFormalization(null); setReceiptCategory('por-atender')
    setConfirmedNumbering(null); setEmissionDate(''); setFormError('')
    setSubmitted(false); setPendingNodeId(''); setUncertainSubmission(false)
    lock.current = false
    pendingDelivery.current = null
    token.current = createToken()
  }

  async function loadDrafts() {
    setLoadingDrafts(true); setDraftsError('')
    try {
      const result = await draftRequest('')
      if (!Array.isArray(result.drafts)) throw new Error('No se pudo verificar la bandeja de borradores.')
      setDrafts(result.drafts)
    } catch (error) { setDraftsError(error.message) }
    finally { setLoadingDrafts(false) }
  }

  const formalizationKey = item => 'gd.formalization.' + item.id + '.' + item.versionId
  function openDraft(item, confirmed = false) {
    if (!confirmed && (uncertainSubmission || draftAttempt || submitting)) return
    const saved = readIntent(formalizationKey(item))
    setDraftListOpen(false)
    setUseGenericCreation(false)
    setDraft(item); setFormalization(saved || null)
    setDependencyId(saved?.recipientDependency?.toLowerCase() || '')
    setSelectedPositionId(''); setSpecificRecipientId('')
    setReceiptCategory(saved?.receiptCategory || 'por-atender')
    setFields({ subject: item.title || '', description: item.description || '', priority: saved?.priority || 'Normal' })
    setDocumentType(item.documentType || '')
    setMainDocument(null); setFormError('')
  }

  async function saveDraft() {
    if (!draftsAvailable || !draftWritesEnabled || submitting || validatingPdf || operationActive.current ||
        uncertainSubmission || submitted || formalization || (draft && (!draft.canEdit || draft.status !== 'DRAFT'))) return
    const data = { subject: fields.subject.trim(), description: fields.description.trim(), documentType }
    if (!data.subject || !documentType || (!draft && !mainDocument)) {
      showError('Completa el asunto y el tipo documental y selecciona el PDF para guardar.', { forDraft: true })
      return
    }
    if (draftAttempt && ['subject', 'description', 'documentType'].some(key => data[key] !== draftAttempt.fields[key])) {
      showError('Vuelve a introducir los datos del intento anterior para comprobar el mismo borrador.', { forDraft: true, pending: true })
      return
    }
    operationActive.current = true
    setSubmitting(true)
    let attempt = draftAttempt
    try {
      let file = mainDocument
      if (!file && draft) {
        const blob = await getNodeContent(draft.id)
        file = new File([blob], 'borrador.pdf', { type: 'application/pdf' })
        const error = await validatePdf(file)
        if (error) throw new Error(error)
      }
      const body = new FormData()
      body.set('cm:title', data.subject)
      body.set('cm:description', data.description)
      body.set('documentType', documentType)
      body.set('filedata', file)
      const legacyVersionKey = draft && 'gd.draft-version.' + draft.id
      const legacy = legacyVersionKey && readIntent(legacyVersionKey)
      if (legacy && !mainDocument) throw new Error('Selecciona el mismo PDF para comprobar la versión pendiente.')
      attempt ||= { key: legacy?.key || createToken(), draft, fields: data }
      setDraftAttempt(attempt)
      writeIntent(draftStorageKey, attempt)
      const headers = { 'X-CSRF-Token': csrfToken, 'X-Draft-Request-Key': attempt.key }
      if (draft) {
        headers['X-Draft-Id'] = draft.id
        headers['X-Draft-Version'] = legacy?.expected || draft.versionId
        if (legacy) headers['Content-Type'] = 'application/pdf'
      }
      const saved = await draftRequest(draft ? '/version' : '', { method: 'POST', body: legacy ? file : body, headers })
      if (!saved.draft?.id || !saved.draft.versionId || draft && saved.draft.id !== draft.id) {
        throw Object.assign(new Error('No se pudo confirmar el borrador en Alfresco.'), { uncertain: true })
      }
      setDraftAttempt(null); writeIntent(draftStorageKey, null)
      if (legacyVersionKey) writeIntent(legacyVersionKey, null)
      setResultDialog({ title: 'Borradores', kind: 'success', heading: 'Borrador guardado correctamente',
        message: 'Podrás continuar editando este documento posteriormente.',
        after: () => {
          if (!draft) resetForm()
          else openDraft({ ...draft, ...saved.draft, description: saved.draft.description ?? draft.description }, true)
        } })
    } catch (error) {
      const pending = Boolean(attempt && (error.uncertain || draftAttempt && !mainDocument))
      if (!pending) { setDraftAttempt(null); writeIntent(draftStorageKey, null) }
      showError(error.message, { forDraft: true, pending })
    } finally { operationActive.current = false; setSubmitting(false) }
  }

  async function formalizeDraft() {
    if (!formalizationEnabled || !draft?.canFormalize || operationActive.current || submitting) return
    if (!formalization && (mainDocument || fields.subject.trim() !== draft.title ||
        fields.description.trim() !== (draft.description || '') || documentType !== draft.documentType)) {
      showError('Guarda los cambios del borrador antes de emitirlo.')
      return
    }
    if (!formalization && (!fields.priority || dependencyId && !officeDestination)) {
      showError('Selecciona la prioridad y comprueba la dependencia destinataria.')
      return
    }
    const intent = formalization || { documentId: draft.id, expectedVersionId: draft.versionId,
      documentPeriod, priority: fields.priority, recipientDependency: dependencyId, receiptCategory: dependencyId ? receiptCategory : '' }
    operationActive.current = true
    setSubmitting(true); setFormalization(intent); writeIntent(formalizationKey(draft), intent)
    try {
      const saved = await draftRequest('/formalize', { method: 'POST', headers: {
        'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken,
      }, body: JSON.stringify(intent) })
      if (saved.emittedEntry?.id !== draft.id || (intent.recipientDependency ? saved.distributed !== true || saved.receivedEntry?.id !== draft.id : saved.distributed !== false || saved.receivedEntry !== null)) {
        throw Object.assign(new Error('No se pudo confirmar el resultado en Emitidos.'), { uncertain: true })
      }
      writeIntent(formalizationKey(draft), null); setFormalization(null); setSubmitted(true)
      window.dispatchEvent(new Event('uac:alfresco-document-created'))
      const document = nodeToDocument(saved.emittedEntry)
      showEmission({ document, distributionConfirmed: saved.distributed === true }, true, { destination: selectedDependency?.name })
    } catch (error) {
      if (!error.uncertain) { writeIntent(formalizationKey(draft), null); setFormalization(null) }
      showError(error.message, { pending: error.uncertain })
    } finally { operationActive.current = false; setSubmitting(false) }
  }

  const fieldsLocked = submitting || submitted || uncertainSubmission || Boolean(formalization || draftAttempt) || draft?.status === 'NUMBERED'
  const canSaveDraft = draftsAvailable && draftWritesEnabled && (!draft || draft.canEdit && draft.status === 'DRAFT')
  const destinationDisabled = isOfficial && !isDirector
  const options = recipientDependencies
    .filter(dependency => dependency.available === true && typeof dependency.name === 'string' && dependency.name.trim())
    .map(dependency => ({ id: dependency.id, label: dependency.name.trim() + officeLabel(dependency) }))
  const selectedDocumentTypeLabel = documentTypes.find(type => type.value === documentType)?.label || documentType
  const estimatedName = numberingPreview.status === 'verified'
    ? formatOfficialDocumentName({ documentType: selectedDocumentTypeLabel, number: numberingPreview.next,
      cycle: documentYear, code: issuer.issuerCode })
    : ''
  const numberPreview = confirmedNumbering?.officialName || estimatedName ||
    (numberingPreview.status === 'not-applicable' ? 'No aplica a carga personal' :
      numberingPreview.status === 'loading' ? 'Consultando la serie en Emitidos…' :
        numberingPreview.status === 'idle' && !documentType ? 'Selecciona un tipo documental' : 'Pendiente de confirmación')

  return (
    <section aria-labelledby="document-form-title" className="document-form-page">
      <p className="breadcrumb">{panelLabel}</p>
      <div className="document-form-heading"><h1 id="document-form-title">Nuevo documento</h1>
        {draftsAvailable && <button type="button" className="button-secondary" disabled={fieldsLocked}
          onClick={() => { setDraftListOpen(true); void loadDrafts() }}>Consultar borradores</button>}
      </div>
      {responding && <p>Estás redactando una respuesta. La emisión conserva el estado del encargo.</p>}
      <form className="document-form" noValidate onSubmit={handleSubmit}>
        {draft && <div className="document-form-heading"><strong>Editando borrador</strong>
          <button type="button" className="button-secondary" disabled={fieldsLocked} onClick={resetForm}>Nuevo documento</button></div>}
        {canChooseMode && <label className="form-field"><span>Modo de registro</span>
          <select value={isOfficial ? 'official' : 'generic'} onChange={selectCreationMode} disabled={fieldsLocked || Boolean(draft)}>
            <option value="official">Emisión oficial</option>
            <option value="generic">Carga a una bandeja personal</option>
          </select>
        </label>}
        <fieldset className="form-section"><legend>I. Destinatario</legend><div className="form-grid form-grid--recipient">
          <SearchableSelect label="Dependencia destinataria" disabled={fieldsLocked || dependenciesLoading || destinationDisabled} onChange={(value) => { setDependencyId(value); setSelectedPositionId(''); setSpecificRecipientId('') }} options={options} placeholder="Sin destinatario (opcional)" required={!isOfficial} value={dependencyId} />
          <label className="form-field"><span>Cuenta destinataria</span><select disabled={!dependencyId || recipientsLoading || fieldsLocked || destinationDisabled || Boolean(draft)} onChange={(event) => { setSelectedPositionId(event.target.value); setSpecificRecipientId('') }} required={Boolean(dependencyId) && !uncertainSubmission && !isDirector} value={selectedPositionId}>
            <option value="">{!dependencyId ? 'Selecciona una dependencia' : isDirector && officeDestination ? `Oficina de ${selectedDependency.name}` : 'Selecciona una cuenta verificada'}</option>
            {!draft && availableAccounts.map(recipient => <option key={recipient.id} value={recipient.id}>{recipientAccountLabel(recipient, hierarchyRecipients)}{selfLabel(recipient)}</option>)}
            {!draft && isDirector && unitRecipientOptions.map(option => <option key={option.id} value={option.id}>{option.label}{selfLabel(option.recipient)}</option>)}
          </select></label>
          {isDirector && availableSpecialists.length > 0 && <label className="form-field"><span>Especialista destinatario (opcional)</span><select value={specificRecipientId} disabled={fieldsLocked} onChange={event => { setSpecificRecipientId(event.target.value) }}><option value="">Sin especialista adicional</option>{availableSpecialists.map(person => <option key={person.id} value={person.id}>{person.displayName}{selfLabel(person)}</option>)}</select></label>}

          {draft && dependencyId && <label className="form-field"><span>Bandeja destinataria</span>
            <select value={receiptCategory} disabled={fieldsLocked} onChange={event => setReceiptCategory(event.target.value)}>
              <option value="por-atender">Por atender</option><option value="por-conocimiento">Por conocimiento</option>
            </select>
          </label>}
          {destinationDisabled && canChooseMode && <small>Para un registro en una bandeja personal, selecciona ese modo de registro.</small>}
          {!destinationDisabled && !dependenciesLoading && !options.length && !recipientsError && <small>No hay dependencias destinatarias disponibles.</small>}
          {dependencyId && recipientsError && <small role="alert">No se pudieron consultar las cuentas de esta dependencia.</small>}
        </div></fieldset>

        <fieldset className="form-section"><legend>II. Identificación documental</legend><div className="form-grid">
          <label className="form-field"><span>Tipo documental <b aria-hidden="true">*</b></span><select name="documentType" onChange={(event) => { setDocumentType(event.target.value) }} disabled={fieldsLocked || !documentTypes.length} required value={documentType}><option value="">Selecciona un tipo</option>{documentTypes.map((type) => <option key={type.value} value={type.value}>{type.label}</option>)}</select>{documentTypesError && <small role="alert">No se pudieron cargar los tipos documentales.</small>}</label>
          <label className="form-field"><span>Año documental</span>
            <input type="text" name="documentPeriod" value={documentPeriod} readOnly />
          </label>
          <label className="form-field"><span>Último correlativo de la serie</span><input readOnly value={confirmedNumbering?.number || (numberingPreview.status === 'verified' ? counter.last : 'Pendiente de confirmación')} /></label>
          <label className="form-field"><span>Siguiente correlativo estimado</span><input readOnly value={numberingPreview.status === 'verified' ? counter.next : 'Pendiente de confirmación'} /></label>
          <label className="form-field"><span>Ciclo documental</span><input readOnly value={confirmedNumbering?.cycle || documentYear} /></label>
          <label className="form-field"><span>Sigla de oficina emisora</span><input readOnly value={issuer.acronym} /></label>
          <label className="form-field"><span>Código del emisor</span><input placeholder="Pendiente de asignación" readOnly value={issuer.issuerCode || ''} /></label>
          <label className="form-field form-field--full"><span>{confirmedNumbering?.officialName ? 'Nombre oficial del documento emitido' : 'Nombre documental oficial estimado'}</span><output className="document-number-preview">{numberPreview}</output>{numberingPreview.status === 'verified' && !confirmedNumbering && <small>Estimación basada en Emitidos; no reserva ni consume el correlativo.</small>}</label>
        </div></fieldset>

        <fieldset className="form-section"><legend>III. Información del remitente</legend><div className="form-grid">
          <label className="form-field"><span>Remitente</span><input readOnly value={issuer.name} /></label>
          <label className="form-field"><span>Cargo</span><input readOnly value={issuer.position} /></label>
          <label className="form-field form-field--full"><span>Oficina de origen</span><input readOnly value={issuer.office} /></label>
          <label className="form-field form-field--full"><span>Unidad de origen</span><input readOnly value={issuer.unitName || ''} /></label>
        </div></fieldset>

        <fieldset className="form-section"><legend>IV. Información del documento</legend><div className="form-grid">
          <label className="form-field form-field--full"><span>Asunto <b aria-hidden="true">*</b></span><input autoComplete="off" value={fields.subject} disabled={fieldsLocked} onChange={updateField} maxLength="180" name="subject" required /></label>
          <div className="form-field"><span>Fecha de emisión</span><output className="read-only-value">{emissionDate ? formatDocumentTimestamp(emissionDate) : 'Se asignará al confirmar el envío.'}</output></div>
          <label className="form-field"><span>Prioridad {isOfficial && <b aria-hidden="true">*</b>}</span><select value={fields.priority} disabled={fieldsLocked} onChange={updateField} name="priority" required={isOfficial}><option value="">Selecciona una prioridad</option>{documentPriorities.map((priority) => <option key={priority} value={priority}>{priority}</option>)}</select></label>
          <label className="form-field form-field--full"><span>Descripción <b aria-hidden="true">*</b></span><textarea value={fields.description} disabled={fieldsLocked} onChange={updateField} maxLength="2000" name="description" required rows="4" /></label>
        </div></fieldset>

        <fieldset className="form-section"><legend>Documento principal</legend><div className="file-section">
          <input accept="application/pdf,.pdf" hidden onChange={choosePdf} ref={inputRef} type="file" />
          <button className="button-secondary" disabled={submitting || submitted || Boolean(formalization) || draft?.status === 'NUMBERED'} onClick={() => inputRef.current?.click()} type="button">{mainDocument ? 'Sustituir documento' : 'Subir documento'}</button>
          {mainDocument && <div className="selected-file"><strong>{mainDocument.name}</strong><span>PDF · {sizeLabel(mainDocument.size)}</span></div>}
          <div className="main-document-preview"><PdfPreview blob={mainDocument} nodeId={!mainDocument ? draft?.id : undefined} declaredMimeType={mainDocument?.type || (draft ? 'application/pdf' : undefined)} emptyMessage="Selecciona un PDF para ver la vista previa." fileName={mainDocument?.name || 'documento.pdf'} /></div>
        </div></fieldset>


        {formError && <p className="form-message form-message--error" role="alert">{formError}</p>}
        {uncertainSubmission && !officialPending && isDirector && !pendingNodeId && <label className="form-field"><span>Identificador del PDF en Emitidos</span><input autoComplete="off" onChange={(event) => setRecoveryNodeId(event.target.value)} value={recoveryNodeId} /></label>}
        {uncertainSubmission && !isOfficial && <p role="alert">El registro de la carga sigue pendiente de verificación. Comprueba la bandeja antes de volver a cargar el PDF.</p>}
        {uncertainSubmission && officialPending && !officialDistributionPending && <p role="status">Vuelve a seleccionar el PDF original para comprobar la emisión pendiente.</p>}
        {pendingNodeId && isDirector && <p role="status">El documento está registrado. La distribución sigue pendiente.</p>}
        {uncertainSubmission && !officialPending && isDirector && !directorDeliveryRetryAvailable && <p role="status">El reintento de distribución está deshabilitado para tu sesión.</p>}
        {!draft && officialDisabled && <small>La emisión oficial está deshabilitada para tu sesión.</small>}
        {!draft && genericUnavailable && <small>La carga personal requiere una bandeja autorizada.</small>}
        {draftAttempt && <small>Verifica el borrador pendiente con el mismo PDF y los datos del intento original.</small>}
        {canSaveDraft && (fields.priority || dependencyId) && <small>El borrador guarda el asunto, la descripción, el tipo documental y el PDF. Revisa la prioridad y el destino al emitir.</small>}
        {!!draft && !formalizationEnabled && <small>La emisión de este borrador requiere autorización de formalización.</small>}
        <div className="form-actions">
          {draftsAvailable && <button className="button-secondary" type="button" onClick={saveDraft}
            disabled={!canSaveDraft || uncertainSubmission || validatingPdf || submitting || submitted || Boolean(formalization)}>
            {draftAttempt ? 'Verificar borrador pendiente' : 'Enviar a borradores'}
          </button>}
          <button className="button-primary" disabled={draft
            ? !formalizationEnabled || !draft.canFormalize || submitting || submitted || Boolean(draftAttempt)
            : !allowAlfrescoUpload || officialDisabled || genericUnavailable || validatingPdf || submitting || submitted ||
              Boolean(draftAttempt) || uncertainSubmission && (!isOfficial || !officialPending && isDirector && !directorDeliveryRetryAvailable)}
            type="submit">{validatingPdf ? 'Validando PDF…' : submitting ? 'Procesando…' : submitted ? 'Operación confirmada'
              : formalization ? 'Verificar formalización'
              : officialDistributionPending ? 'Reintentar solo la distribución'
              : uncertainSubmission ? !isOfficial ? 'Carga pendiente de verificación' : officialPending ? 'Conciliar emisión pendiente' : 'Reintentar solo la distribución'
              : 'Enviar documento'}</button>
        </div>
      </form>
      {draftListOpen && <DocumentResultDialog title="Borradores propios" action="Cerrar" onClose={() => setDraftListOpen(false)}>
        <OfficialDrafts items={drafts} error={draftsError} busy={loadingDrafts} writesEnabled={draftWritesEnabled}
          formalizationEnabled={formalizationEnabled} onRefresh={loadDrafts} onSelect={openDraft} />
      </DocumentResultDialog>}
      {resultDialog && <DocumentResultDialog {...resultDialog} onClose={() => {
        setResultDialog(null)
        resultDialog.after?.()
      }} />}
    </section>
  )
}
