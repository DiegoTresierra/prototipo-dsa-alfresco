import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import './OfficeRemoval.css'
import { Icon } from '../components/Icon'
import { apiFetch } from '../api/client'

const tabs = ['Información general', 'Estructura organizacional', 'Integrantes']
const errors = {
  ADMIN_GENERAL_OPERATION_PENDING: 'Espera a que finalice la otra operación administrativa.',
  ADMIN_GENERAL_PROVISIONING_NOT_READY: 'No están disponibles las dependencias necesarias para habilitar la oficina. Revisa Ajustes.',
  ADMIN_GENERAL_OFFICE_NOT_OPERATIONAL: 'Verifica que la oficina tenga un Director asignado, un grupo autorizado y permisos de actualización.',
  OFFICE_DIRECTOR_INVALID: 'La cuenta del Director debe estar activa y ser apta para Dirección.',
  OFFICE_DIRECTOR_MEMBERSHIP_INVALID: 'Revisa la pertenencia del Director a la oficina y al grupo Dirección.',
  OFFICE_ACL_INVALID: 'Los permisos de las carpetas requieren revisión. Consulta el historial antes de reintentar.',
  OFFICE_PERMISSION_REQUIRED: 'Alfresco no concedió los permisos requeridos sobre las carpetas.',
  ADMIN_GENERAL_OFFICE_FOLDER_INVALID: 'La estructura documental presenta un conflicto. Revisa el historial.',
  ADMIN_GENERAL_OFFICE_OUTCOME_UNKNOWN: 'El retiro requiere revisión. Consulta el historial antes de continuar.',
  ADMIN_GENERAL_REAUTH_LIMIT: 'Se alcanzó el límite de intentos. Espera un minuto.',
  ADMIN_GENERAL_PENDING_DOCUMENTS_EXIST: 'Hay documentos pendientes de atención.',
  ADMIN_GENERAL_OFFICE_UPDATE_FORBIDDEN: 'Falta permiso para actualizar la oficina.',
  ADMIN_GENERAL_GROUP_ALREADY_LINKED: 'El grupo pertenece a más de una oficina.',
  ADMIN_GENERAL_AUDIT_CREATE_FORBIDDEN: 'Falta permiso para registrar el retiro en el historial.',
  ADMIN_GENERAL_AUDIT_INVENTORY_REQUIRED: 'No se pudo verificar el historial administrativo.',
  ADMIN_GENERAL_DIRECTOR_MEMBERSHIP_UNVERIFIED: 'No se pudo verificar la membresía del Director.',
  ADMIN_GENERAL_DIRECTOR_INHERITED: 'El Director actual hereda la función de otro grupo. Revisa esa membresía antes de cambiarlo.',
  ADMIN_GENERAL_DIRECTOR_SHARED_AUTHORITY: 'El Director actual tiene otra dependencia. Revisa sus funciones antes de cambiarlo.',
  ADMIN_GENERAL_DIRECTOR_CHANGED: 'El Director cambió desde que abriste el detalle. Verifica la oficina antes de continuar.',
  ADMIN_GENERAL_DIRECTOR_WRITE_PENDING: 'Hay una designación pendiente. Revisa el historial y reintenta la misma operación.',
  ADMIN_GENERAL_USER_NOT_IN_GENERAL_GROUP: 'Esta persona ya no pertenece al grupo general.',
  ADMIN_GENERAL_DIRECTOR_INVALID: 'La cuenta no está activa o no es elegible para Dirección.',
  ADMIN_GENERAL_DIRECTOR_ALREADY_ASSIGNED: 'La cuenta ya ejerce Dirección en otra oficina.',
  ADMIN_GENERAL_DIRECTOR_RESPONSIBILITIES: 'La cuenta mantiene responsabilidades organizacionales o documentales que deben resolverse antes del cambio.',
  ADMIN_GENERAL_DIRECTOR_RESPONSIBILITIES_UNAVAILABLE: 'No se pudo comprobar el inventario de responsabilidades. El cambio quedó bloqueado.',
  ADMIN_GENERAL_DIRECTOR_GROUP_UPDATE_FORBIDDEN: 'Alfresco no permite administrar la membresía del grupo funcional Dirección.',
  ADMIN_GENERAL_DIRECTOR_UNCHANGED: 'Selecciona una persona distinta del Director actual.',
  ADMIN_GENERAL_GROUP_OWNERSHIP_UNVERIFIED: 'El grupo está protegido o su origen administrativo no se pudo verificar.',
  ADMIN_GENERAL_MEMBERSHIP_UNAVAILABLE: 'No se pudieron comprobar las membresías en Alfresco.',
  ADMIN_GENERAL_MEMBERSHIP_OUTCOME_UNKNOWN: 'No se pudo verificar el resultado. Reintenta con la misma operación.',
  ADMIN_GENERAL_WRITES_NOT_READY: 'La escritura administrativa no está disponible.',
  ADMIN_GENERAL_ALFRESCO_FORBIDDEN: 'Alfresco no autorizó la operación.',
  ADMIN_GENERAL_PARTICIPANT_OTHER_OFFICE: 'La cuenta ya pertenece a otra oficina. Se requiere un traslado autorizado.',
  ADMIN_GENERAL_PARTICIPANT_DUPLICATE: 'La cuenta ya pertenece a esta oficina.',
  ADMIN_GENERAL_PARTICIPANT_WRITE_PENDING: 'Ya hay una incorporación en curso para esta cuenta. Vuelve a intentarlo.',
  ADMIN_GENERAL_PARTICIPANT_INVALID: 'La cuenta no está habilitada para incorporarse.',
  ADMIN_GENERAL_PARTICIPANT_NOT_FOUND: 'La cuenta ya no figura como integrante directo.',
  ADMIN_GENERAL_PARTICIPANT_RESPONSIBILITIES: 'El participante tiene una función o asignación activa que debe reasignarse.',
  ADMIN_GENERAL_DOCUMENT_COVERAGE_REQUIRED: 'El retiro está bloqueado hasta verificar todas las responsabilidades documentales de la cuenta.',
  ADMIN_GENERAL_RELATION_INVENTORY_REQUIRED: 'La eliminación está bloqueada hasta verificar permisos, bandejas, documentos y relaciones del grupo. Se conserva la ficha institucional.',
  ADMIN_GENERAL_PROTECTED_OFFICE: 'DSA y DTI no se pueden retirar desde esta operación.',
  ADMIN_GENERAL_OFFICE_ALREADY_INACTIVE: 'La oficina ya está inactiva.',
  ADMIN_GENERAL_OFFICE_MEMBERS_MUST_BE_REASSIGNED: 'Primero reasigna o retira los integrantes restantes de la oficina.',
  ADMIN_GENERAL_ACTIVE_UNITS_EXIST: 'La oficina conserva unidades activas.',
  ADMIN_GENERAL_ACTIVE_ASSIGNMENTS_EXIST: 'La oficina conserva asignaciones activas.',
  ADMIN_GENERAL_ACTIVE_DISPATCHES_EXIST: 'La oficina conserva encargos documentales sin cerrar.',
  ADMIN_GENERAL_PENDING_OPERATIONS_EXIST: 'Hay operaciones administrativas pendientes; espera a que concluyan y vuelve a verificar.',
  ADMIN_GENERAL_REAUTH_REQUIRED: 'Vuelve a autenticarte para autorizar este retiro.',
  ADMIN_GENERAL_REAUTH_FAILED: 'No se pudo confirmar tu identidad. Verifica tus credenciales',
  ADMIN_GENERAL_OFFICE_RETIREMENT_BLOCKED: 'La oficina no cumple las condiciones para retirarse de forma segura.',
}

const matches = (values, query) => values.some(value => String(value || '').toLocaleLowerCase('es').includes(query.trim().toLocaleLowerCase('es')))
const directorName = office => office.directorOficina
  ? office.directorDisplayName || office.directors?.find(person => person.id === office.directorOficina)?.displayName || office.directorOficina
  : 'Sin Director asignado'
const assignmentRole = item => item.role || (item.laneId === 'jefes' ? 'jefe-unidad' : 'especialista')
const roleLabel = role => ({ 'jefe-unidad': 'Jefatura', especialista: 'Especialista' })[role] || role
const officeStatus = office => office.id ? (office.oficinaActiva ? 'Activa' : !office.directorOficina ? 'Inactiva · Pendiente de Director' : 'Inactiva') : 'Pendiente de vinculación'

async function officeRequest(code, resource, options) {
  const response = await apiFetch('/api/admin/general/offices/' + encodeURIComponent(code) + (resource ? '/' + resource : ''), { credentials: 'include', ...options })
  const body = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw Object.assign(new Error(errors[body.error] || 'No se pudo completar la operación. Revisa el historial antes de repetirla.'), { code: body.error, assessment: body.assessment })
  }
  return body
}

/* eslint-disable react/prop-types */
export function OfficeTable({ writeReason, rows, counts, search, onView, onDelete, canRetire }) {
  const visible = rows.filter(office => matches([office.nombreOficina, office.siglaOficina], search))
  return <div className="table-scroll"><table className="document-table admin-office-table">
    <thead><tr><th>Nombre de la oficina</th><th>Sigla</th><th>Director responsable</th><th>Integrantes</th><th>Estado</th><th>Acciones</th></tr></thead>
    <tbody>{visible.map(office => <tr key={office.codigoOficina}>
      <td>{office.nombreOficina}</td><td>{office.siglaOficina}</td><td>{directorName(office)}</td>
      <td>{counts[office.codigoOficina] ?? '—'}</td><td>{officeStatus(office)}</td>
      <td><div className="admin-office-actions">
        <button type="button" className="admin-office-icon" aria-label={'Ver y administrar ' + office.nombreOficina} title="Ver y administrar oficina" onClick={event => onView(office, event)}><Icon name="eye" /></button>
        <button type="button" className="admin-office-icon admin-office-icon--danger" aria-label="Retirar oficina" title={!office.id ? 'Primero vincula la oficina.' : !canRetire ? writeReason || 'Retiro no autorizado' :
            !office.allowableOperations?.includes('update') ? 'Falta permiso de actualización.' : 'Retirar oficina'}
          disabled={!canRetire || !office.id || !office.allowableOperations?.includes('update')} onClick={() => onDelete(office)}><Icon name="trash" /></button>
      </div></td>
    </tr>)}
    {!visible.length && <tr><td colSpan={6}>No hay oficinas que coincidan con la búsqueda.</td></tr>}</tbody>
  </table></div>
}

function OfficeEditForm({ officeDraft, onChange, onSubmit, onCancel, saving, canEdit }) {
  return <form className="admin-office-edit-form" onSubmit={onSubmit}>
    <h3>Editar información de la oficina</h3>
    <div className="admin-general-page__office-fields">
      <label className="form-field"><span>Nombre completo</span><input required maxLength={160} value={officeDraft.nombreOficina}
        onChange={event => onChange(value => ({ ...value, nombreOficina: event.target.value }))} /></label>
      <label className="form-field"><span>Sigla</span><input readOnly value={officeDraft.siglaOficina} /></label>
      <label className="form-field form-field--full"><span>Descripción y funciones</span><textarea maxLength={2000} value={officeDraft.descripcionOficina}
        onChange={event => onChange(value => ({ ...value, descripcionOficina: event.target.value }))} /></label>
    </div>
    <div className="admin-general-page__office-actions"><button className="button-secondary" disabled={saving} onClick={onCancel} type="button">Cancelar</button>
      <button className="button-primary" disabled={!canEdit || saving || !officeDraft.nombreOficina.trim()} type="submit">{saving ? 'Guardando…' : 'Guardar cambios'}</button></div>
  </form>
}

export function AdminOfficeManagement({ onLinkOffice, writeReason, administrator, provider, onReviewOffice, onOfficeRetired, offices, directory, csrfToken, canActivate, canEdit, canDirectorAssign, canManageMembers, canRetire, onEdit, onMembershipSaved,
  officeDraft, editingOffice, onOfficeDraftChange, onSaveOffice, onCancelOfficeEdit, savingOffice, officeSaveError }) {
  const [search, setSearch] = useState('')
  const [code, setCode] = useState('')
  const [counts, setCounts] = useState({})
  const [revision, setRevision] = useState(0)
  const [review, setReview] = useState(null)
  const opener = useRef(null)
  const rows = [...offices.map(office => ({ ...office, directors: directory.find(item => item.id.toUpperCase() === office.codigoOficina.toUpperCase())?.directors })),
    ...directory.filter(item => !offices.some(office => office.codigoOficina.toUpperCase() === item.id.toUpperCase())).map(item => ({
      codigoOficina: item.id, siglaOficina: item.acronym, nombreOficina: item.name, descripcionOficina: item.description, grupoOficina: item.groupId, directors: item.directors,
    }))].sort((a, b) => a.nombreOficina.localeCompare(b.nombreOficina, 'es'))
  const selected = rows.find(office => office.codigoOficina === code)
  const codes = rows.map(office => office.codigoOficina).join(',')

  useEffect(() => {
    if (!codes) return
    const abort = new AbortController()
    Promise.all(codes.split(',').map(async officeCode => {
      const data = await officeRequest(officeCode, 'members?summary=true', { signal: abort.signal }).catch(() => null)
      return [officeCode, data?.count]
    })).then(entries => { if (!abort.signal.aborted) setCounts(Object.fromEntries(entries)) })
    return () => abort.abort()
  }, [codes, revision])

  return <div>
    <label className="form-field admin-general-page__search admin-general-offices__search"><span className="admin-general-offices__visually-hidden">Buscar oficina por nombre o sigla</span><input aria-label="Buscar oficina por nombre o sigla" placeholder="Buscar oficina por nombre o sigla" type="search" value={search} onChange={event => setSearch(event.target.value)} /></label>
    <OfficeTable writeReason={writeReason} rows={rows} counts={counts} search={search} canRetire={canRetire} onView={(office, event) => { opener.current = event.currentTarget; setCode(office.codigoOficina) }} onDelete={office => { onReviewOffice?.(); setReview(office) }} />
    {selected && <OfficeDetail onLinkOffice={onLinkOffice} writeReason={writeReason} key={code} office={selected} csrfToken={csrfToken} canActivate={canActivate} canEdit={canEdit} canDirectorAssign={canDirectorAssign} canManageMembers={canManageMembers}
      officeDraft={editingOffice === selected.id ? officeDraft : null} editingOffice={editingOffice} onOfficeDraftChange={onOfficeDraftChange}
      onSaveOffice={onSaveOffice} onCancelOfficeEdit={onCancelOfficeEdit} savingOffice={savingOffice} officeSaveError={officeSaveError} onEdit={onEdit}
      onClose={() => { if (editingOffice === selected.id) onCancelOfficeEdit?.(); setCode(''); requestAnimationFrame(() => opener.current?.focus()) }}
      onSaved={async () => { setRevision(value => value + 1); await onMembershipSaved() }} />}
    {review && <OfficeRemovalDialog office={review} count={counts[review.codigoOficina]} administrator={administrator}
      provider={provider} csrfToken={csrfToken} enabled={canRetire} close={() => setReview(null)} onRetired={onOfficeRetired} />}
  </div>
}

export function OfficeStructure({ structure, office, members = [], membersAvailable = true }) {
  const recipients = new Map([...(structure.recipients || []), ...(structure.directors || [])].map(person => [person.id, person.displayName || person.name || person.id]))
  const memberNames = new Map(members.map(person => [person.id, person.name || person.id]))
  const personName = id => memberNames.get(id) || recipients.get(id) || id
  const directorId = office?.directorOficina || ''
  const assigned = new Set([directorId, ...structure.assignments.map(item => item.userId)].filter(Boolean))
  const unassigned = members.filter(person => !assigned.has(person.id))
  const director = directorId ? office.directorDisplayName || personName(directorId) : 'Sin Director asignado'
  return <section className="admin-office-structure" aria-label="Organigrama de la oficina">
    <div className="admin-office-structure__direction"><span>Dirección</span><strong>{director}</strong></div>
    {!structure.units.length && <p>No hay unidades organizacionales registradas.</p>}
    <div className="admin-office-structure__units">{structure.units.map(unit => {
      const assignments = structure.assignments.filter(item => item.unitId === unit.id)
      const heads = assignments.filter(item => assignmentRole(item) === 'jefe-unidad')
      const specialists = assignments.filter(item => assignmentRole(item) === 'especialista')
      return <article className="admin-office-structure__unit" key={unit.id}>
        <header><strong>{unit.name}</strong>{unit.code && <span>{unit.code}</span>}</header>
        <div><span>Jefe de unidad</span><p>{heads.length ? heads.map(item => personName(item.userId)).join(', ') : 'Sin asignar'}</p></div>
        <div><span>Especialistas · {specialists.length}</span>{specialists.length
          ? <ul>{specialists.map(item => <li key={item.id || item.userId}>{personName(item.userId)}</li>)}</ul>
          : <p>Sin asignar</p>}</div>
      </article>
    })}</div>
    {membersAvailable && unassigned.length > 0 && <section className="admin-office-structure__unassigned" aria-label="Usuarios sin asignación organizacional">
      <h3>Sin asignación organizacional</h3><ul>{unassigned.map(person => <li key={person.id}>{person.name} <span>{person.id}</span></li>)}</ul>
    </section>}
    {!membersAvailable && <p>La lista de integrantes no está disponible para determinar asignaciones sin unidad.</p>}
  </section>
}

export function OfficeDetail({ onLinkOffice, writeReason, office, csrfToken, canActivate, canEdit, canDirectorAssign, canManageMembers, onEdit, onClose, onSaved,
  officeDraft, editingOffice, onOfficeDraftChange, onSaveOffice, onCancelOfficeEdit, savingOffice, officeSaveError }) {
  const [tab, setTab] = useState(tabs[0])
  const [memberData, setMemberData] = useState(null)
  const [structure, setStructure] = useState(null)
  const [membersLoading, setMembersLoading] = useState(true)
  const [structureLoading, setStructureLoading] = useState(true)
  const [membersError, setMembersError] = useState('')
  const [structureError, setStructureError] = useState('')
  const [error, setError] = useState('')
  const [memberSearch, setMemberSearch] = useState('')
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState(null)
  const addButton = useRef(null)
  const [saving, setSaving] = useState(false)
  const [directorDialog, setDirectorDialog] = useState(false)
  const dialogRef = useRef(null)
  const closeButtonRef = useRef(null)
  const code = office.codigoOficina

  const loadDetailData = useCallback(async signal => {
    setMembersLoading(true); setStructureLoading(true); setMembersError(''); setStructureError('')
    const [membersResult, structureResult] = await Promise.allSettled([
      officeRequest(code, 'members', { signal }), officeRequest(code, 'structure', { signal }),
    ])
    if (signal?.aborted) return
    if (membersResult.status === 'fulfilled' && Array.isArray(membersResult.value.members)) {
      const unique = [...new Map(membersResult.value.members.map(person => [person.id, person])).values()]
      setMemberData({ ...membersResult.value, members: unique })
    } else {
      setMemberData(null); setMembersError(membersResult.status === 'rejected' ? membersResult.reason.message : 'La respuesta de integrantes no está disponible.')
    }
    if (structureResult.status === 'fulfilled' && Array.isArray(structureResult.value.units) && Array.isArray(structureResult.value.assignments)) {
      setStructure(structureResult.value)
    } else {
      setStructure(null); setStructureError(structureResult.status === 'rejected' ? structureResult.reason.message : 'La respuesta de estructura no está disponible.')
    }
    setMembersLoading(false); setStructureLoading(false)
    return membersResult.status === 'fulfilled' && membersResult.value.canAdd === true && Array.isArray(membersResult.value.members)
  }, [code])

  useEffect(() => {
    const element = dialogRef.current
    const previousOverflow = document.body.style.overflow
    if (element && !element.open) element.showModal()
    document.body.style.overflow = 'hidden'
    closeButtonRef.current?.focus()
    return () => {
      document.body.style.overflow = previousOverflow
      if (element?.open) element.close()
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void loadDetailData(controller.signal)
    return () => controller.abort()
  }, [loadDetailData, canManageMembers])

  async function saveDirector(directorChoice) {
    if (saving) return
    if (directorIntent.current?.directorOficina !== directorChoice || directorIntent.current.expectedDirector !== directorId) {
      directorIntent.current = { directorOficina: directorChoice, expectedDirector: directorId, operationId: crypto.randomUUID() }
    }
    setSaving(true)
    setError('')
    try {
      await officeRequest(code, 'director', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken || '' },
        body: JSON.stringify(directorIntent.current) })
      directorIntent.current = null
      setDirectorDialog(false)
      try { await Promise.all([onSaved(), loadDetailData()]) }
      catch { setError('Se guardó la designación, pero no se pudo actualizar el detalle.') }
    } finally {
      setSaving(false)
      if (!directorIntent.current) requestAnimationFrame(() => directorButton.current?.focus())
    }
  }

  const directorButton = useRef(null)
  const directorIntent = useRef(null)
  const provisionKey = useRef(null)
  const provisioning = useRef(false)
  const [confirmActivation, setConfirmActivation] = useState(false)
  async function provision() {
    if (saving || provisioning.current || !canActivate || !office.id ||
        !office.directorOficina || office.oficinaActiva || !office.allowableOperations?.includes('update')) return
    provisioning.current = true
    setConfirmActivation(false)
    setSaving(true)
    setError('')
    provisionKey.current ??= crypto.randomUUID()
    try {
      const verified = await officeRequest(code, 'provision', { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken || '' },
        body: JSON.stringify({ operationId: provisionKey.current }) })
      if (verified.id !== office.id || verified.oficinaActiva !== true) {
        throw new Error('No se pudo confirmar el estado de la oficina. Revisa el historial y reintenta la misma operación.')
      }
      provisionKey.current = null
      await onSaved()
      await loadDetailData()
    } catch (reason) { setError(reason.message) }
    finally { provisioning.current = false; setSaving(false) }
  }

  async function refreshMembers() {
    try { await Promise.all([onSaved(), loadDetailData()]) }
    catch { setError('No se pudo actualizar toda la información de la oficina.') }
  }

  const needsLink = !office.id && code === 'DSA'
  const canLink = Boolean(needsLink && onLinkOffice && canManageMembers && !saving)
  async function openMemberPicker() {
    if (!needsLink) { if (canAdd) setAdding(true); return }
    if (!canLink || !window.confirm('¿Vincular DSA al catálogo administrativo para gestionar sus integrantes? Se conservarán el grupo, las cuentas y las unidades existentes.')) return
    setSaving(true)
    setError('')
    try {
      // The link endpoint rechecks the institutional configuration, ACLs and audit.
      if (!await onLinkOffice(code)) throw new Error('No se pudo vincular DSA. Revisa los permisos en Ajustes.')
      if (await loadDetailData()) setAdding(true)
      else setError('DSA está vinculada. No se pudo verificar el permiso para agregar integrantes.')
    } catch (reason) {
      setError(errors[reason.message] || (reason.message.startsWith('ADMIN_') ?
        'No se pudo vincular DSA. Revisa sus carpetas, permisos y auditoría en Ajustes.' : reason.message))
    } finally { setSaving(false) }
  }
  const canAdd = Boolean(canManageMembers && memberData?.canAdd && !saving)
  const memberRows = memberData?.members || []
  const directorId = office.directorOficina || ''
  const directorCandidate = structure?.directors?.find(person => person.id === directorId)
  const directorDisplay = office.directorDisplayName || directorCandidate?.displayName || (directorId || 'Sin Director asignado')
  const assignmentsFor = id => structure?.assignments.filter(item => item.userId === id) || []
  const memberRole = id => {
    if (directorId === id) return 'Dirección'
    const roles = memberData?.functionalRoles?.[id]
    if (!structure && !Array.isArray(roles)) return structureLoading ? 'Consultando…' : 'No disponible'
    return [...new Set([...(Array.isArray(roles) ? roles : []), ...assignmentsFor(id).map(assignmentRole)]
      .map(role => role === 'direccion' ? 'Dirección' : roleLabel(role)))].join(', ') || 'Sin asignar'
  }
  const memberUnits = id => {
    if (!structure) return structureLoading ? 'Consultando…' : 'No disponible'
    return [...new Set(assignmentsFor(id).map(item => structure.units.find(unit => unit.id === item.unitId)?.name).filter(Boolean))].join(', ') || 'Sin unidad asignada'
  }
  const filteredMembers = memberRows.filter(member => matches([member.id, member.name, memberRole(member.id), memberUnits(member.id)], memberSearch))
  const isEditing = Boolean(officeDraft && office.id && editingOffice === office.id)
  const updateReason = writeReason || (!office.allowableOperations?.includes('update') ? 'Falta permiso para actualizar esta oficina.' : '')
  const hasEditChanges = isEditing && ['nombreOficina', 'descripcionOficina'].some(key => (officeDraft[key] || '') !== (office[key] || ''))
  function requestClose() {
    if (directorDialog || confirmActivation || adding || removing || saving || savingOffice) return
    if (hasEditChanges && !window.confirm('Hay cambios sin guardar. ¿Deseas cerrar y descartarlos?')) return
    onClose()
  }
  const registeredAt = office.registeredAt ? new Date(office.registeredAt) : null
  const registeredDate = registeredAt && !Number.isNaN(registeredAt.valueOf())
    ? new Intl.DateTimeFormat('es-PE', { dateStyle: 'medium', timeZone: 'America/Lima' }).format(registeredAt) : null
  const countValue = (value, loading, loadError) => loading ? 'Consultando…' : loadError ? 'No disponible' : String(value)

  return <dialog ref={dialogRef} className="admin-office-detail-modal" aria-label={'Detalle de ' + office.nombreOficina}
    onCancel={event => { event.preventDefault(); requestClose() }}>
    <div className="admin-office-detail-modal__layout">
      <header className="admin-office-detail-modal__header">
        <span className="admin-office-detail-modal__icon"><Icon name="archive" size={23} /></span>
        <div className="admin-office-detail-modal__title"><h2>{office.nombreOficina}</h2><span>{office.siglaOficina}</span></div>
        <span className={'admin-office-detail-modal__status ' + (office.oficinaActiva ? 'is-active' : 'is-inactive')}>{officeStatus(office)}</span>
        <button ref={closeButtonRef} className="admin-office-detail-modal__close" type="button" aria-label="Cerrar detalle de oficina" onClick={requestClose}><Icon name="close" /></button>
      </header>
      {office.id && !office.oficinaActiva && directorId &&
        <div className="admin-office-activation-action">
          <button type="button" className="button-primary" disabled={saving || !canActivate || Boolean(updateReason)}
            title={updateReason || (!canActivate ? 'Verifica los permisos, el registro y las dependencias de habilitación en Ajustes.' : undefined)}
            onClick={() => setConfirmActivation(true)}>{saving ? 'Procesando…' : 'Habilitar oficina'}</button>
        </div>}
      {confirmActivation && createPortal(<ActivationConfirmation close={() => setConfirmActivation(false)} confirm={provision} />, document.body)}
      <section className="admin-office-summary" aria-label="Resumen de oficina">
        <div><span>Integrantes</span><strong>{countValue(memberRows.length, membersLoading, membersError)}</strong></div>
        <div><span>Unidades organizacionales</span><strong>{countValue(structure?.units.length ?? 0, structureLoading, structureError)}</strong></div>
        <div><span>Estado de la oficina</span><strong>{officeStatus(office)}</strong></div>
      </section>
      <div className="admin-office-detail-modal__body">
        <nav className="admin-office-tabs" aria-label="Secciones de la oficina">{tabs.map(item => <button type="button" key={item}
          aria-current={tab === item ? 'page' : undefined} onClick={() => { if (tab !== item) { setError(''); setTab(item) } }}>{item}</button>)}</nav>
        {error && <p role="alert" className="form-message form-message--error">{error}</p>}
        {tab === tabs[0] && (isEditing
          ? <><OfficeEditForm officeDraft={officeDraft} onChange={onOfficeDraftChange} onSubmit={onSaveOffice} onCancel={onCancelOfficeEdit} saving={savingOffice} canEdit={canEdit} />
            {officeSaveError && <p role="alert" className="form-message form-message--error">{officeSaveError}</p>}</>
          : <div className="admin-office-general">
            <dl className="admin-office-fields">
              <div><dt>Fecha de registro</dt><dd>{registeredDate || 'No disponible'}</dd></div>
              <div className="admin-office-fields__description"><dt>Descripción y funciones</dt><dd>{office.descripcionOficina || 'No registrada'}</dd></div>
            </dl>
            <section className="admin-office-director" aria-label="Director responsable">
              <div><span>Director responsable</span><strong>{directorDisplay}</strong>{directorId && <small>Usuario: {directorId}</small>}{directorId && <span>Función: Dirección</span>}</div>
              {office.id && <button ref={directorButton} type="button" className="button-secondary" disabled={!canDirectorAssign || !office.allowableOperations?.includes('update') || saving}
                title={updateReason || (!canDirectorAssign ? 'Verifica el grupo general, Dirección y el acceso al registro de oficinas.' : undefined)}
                onClick={() => setDirectorDialog(true)}>
                {directorId ? 'Cambiar Director' : 'Asignar Director'}</button>}
            </section>
            {office.id && <div className="admin-office-general__edit"><button type="button" className="button-secondary"
              title={updateReason || (!canEdit ? 'Edición no disponible para esta oficina.' : undefined)}
              disabled={!canEdit || !office.allowableOperations?.includes('update')} onClick={() => onEdit(office)}>Editar información</button></div>}
          </div>)}
        {tab === tabs[1] && (structureLoading ? <p role="status">Consultando estructura organizacional…</p>
          : structureError ? <p role="alert" className="form-message form-message--error">{structureError}</p>
            : <OfficeStructure structure={structure} office={office} members={memberRows} membersAvailable={!membersLoading && !membersError} />)}
        {tab === tabs[2] && (membersLoading ? <p role="status">Consultando integrantes…</p>
          : membersError ? <p role="alert" className="form-message form-message--error">{membersError}</p>
            : <section className="admin-office-members" aria-label="Integrantes de la oficina">
              <div className="admin-office-members__toolbar"><div><h3>Personal de la oficina</h3><span>{memberRows.length} {memberRows.length === 1 ? 'integrante' : 'integrantes'}</span></div>
                <button ref={addButton} type="button" className="button-primary" disabled={!canAdd && !canLink}
                  title={canLink ? 'Vincular DSA y seleccionar integrantes' : !canAdd ? writeReason || 'Comprueba el grupo general y los permisos de esta oficina.' : undefined}
                  onClick={openMemberPicker}>{needsLink && saving ? 'Vinculando…' : 'Agregar integrantes'}</button></div>
              {!canAdd && <p className="admin-office-members__notice">{canLink ? 'Primero se solicitará tu confirmación para vincular DSA.' :
                writeReason || (needsLink ? 'Se requieren permisos de vinculación y gestión de integrantes.' : 'La incorporación no está disponible para esta oficina.')}</p>}
              {canAdd && !memberData.canRemove && !office.oficinaActiva && <p className="admin-office-members__notice">Puedes incorporar personal antes de activar la oficina. El retiro requiere comprobar la cobertura documental de la oficina activa.</p>}
              <label className="admin-office-members__search"><span className="admin-general-offices__visually-hidden">Buscar integrante por nombre, usuario o función</span>
                <input aria-label="Buscar integrante por nombre, usuario o función" placeholder="Buscar integrante por nombre, usuario o función" type="search" value={memberSearch} onChange={event => setMemberSearch(event.target.value)} /></label>
              <div className="table-scroll"><table className="document-table admin-office-table"><thead><tr><th>Nombre completo</th><th>Usuario</th><th>Función</th><th>Unidad asignada</th><th>Estado</th><th>Acciones</th></tr></thead>
                <tbody>{filteredMembers.map(member => <tr key={member.id}><td>{member.name || 'Sin nombre registrado'}</td><td>{member.id}</td><td>{memberRole(member.id)}</td><td>{memberUnits(member.id)}</td>
                  <td>{member.enabled === null ? 'Sin información' : member.enabled ? 'Activa' : 'Deshabilitada'}</td>
                  <td>{member.id === directorId ? <small>Director responsable</small> :
                    <button type="button" className="admin-office-icon admin-office-icon--danger" aria-label={'Retirar integrante ' + member.id}
                      disabled={!canManageMembers || !memberData.canRemove}
                      title={writeReason || (!canManageMembers ? 'No se ha autorizado la gestión de integrantes.' : memberData.canRemove ? 'Retirar integrante' : 'Se requiere una oficina activa con cobertura documental verificable')}
                      onClick={() => setRemoving({ ...member, role: memberRole(member.id) })}><Icon name="trash" /></button>}</td></tr>)}</tbody>
              </table></div>
              {!filteredMembers.length && <p>No hay integrantes que coincidan con la búsqueda.</p>}
            </section>)}
      </div>
    </div>
    {adding && createPortal(<AddMembersDialog office={office} enabled={canAdd} csrfToken={csrfToken} onRefresh={refreshMembers}
      close={() => { setAdding(false); requestAnimationFrame(() => addButton.current?.focus()) }} />, document.body)}
    {removing && createPortal(<RemovalReview office={office} member={removing} csrfToken={csrfToken}
      close={() => setRemoving(null)} onRetired={refreshMembers} />, document.body)}
    {directorDialog && createPortal(<DirectorAssignmentDialog office={office} currentId={directorId} currentName={directorDisplay}
      saving={saving} onSubmit={saveDirector} onCancel={() => setDirectorDialog(false)} />, document.body)}
  </dialog>
}

const restrictions = {
  ADMIN_GENERAL_DIRECTOR_UNCHANGED: 'Es el Director actual',
  ADMIN_GENERAL_ACCOUNT_NOT_FOUND: 'Cuenta no encontrada',
  ADMIN_GENERAL_ACCOUNT_DISABLED: 'Usuario inactivo',
  ADMIN_GENERAL_ACCOUNT_STATUS_UNVERIFIED: 'Estado de cuenta sin verificar',
  ADMIN_GENERAL_TECHNICAL_ACCOUNT: 'Cuenta técnica reservada',
  ADMIN_GENERAL_RESERVED_ADMIN_ACCOUNT: 'Cuenta administrativa reservada',
  ADMIN_GENERAL_DIRECTOR_INVALID: 'Cuenta reservada o incompatible',
  ADMIN_GENERAL_OTHER_OFFICE: 'No se permite el traslado automático entre oficinas',
  ADMIN_GENERAL_DIRECTOR_ALREADY_ASSIGNED: 'Director de otra oficina',
  ADMIN_GENERAL_DIRECTOR_RESPONSIBILITIES: 'Mantiene funciones incompatibles o responsabilidades pendientes',
}
const normalize = text => text.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('es')
const pageSize = 10

function useOfficePicker() {
  const dialog = useRef(null)
  const searchField = useRef(null)
  useEffect(() => {
    const element = dialog.current
    const opener = document.activeElement
    element.showModal()
    searchField.current.focus()
    return () => {
      element.close()
      opener?.focus()
    }
  }, [])

  return { dialog, searchField }
}

export function DirectorAssignmentDialog({ office, currentId, currentName, saving, onSubmit, onCancel }) {
  const { dialog, searchField } = useOfficePicker()
  const [users, setUsers] = useState(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [search, setSearch] = useState('')
  const [term, setTerm] = useState('')
  const [page, setPage] = useState(0)
  const [choice, setChoice] = useState('')
  const code = office.codigoOficina
  const title = currentId ? 'Cambiar Director' : 'Asignar Director'

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    officeRequest(code, 'director-candidates?search=', { signal }).then(result => {
      if (!Array.isArray(result.candidates)) throw new Error()
      if (!signal.aborted) setUsers(result.candidates)
    }).catch(reason => {
      if (signal.aborted) return
      setError(reason.code === 'ADMIN_GENERAL_MEMBERSHIP_UNAVAILABLE' ? 'Error al verificar membresías. Comprueba los permisos de los grupos.'
        : reason.code === 'ADMIN_GENERAL_DIRECTOR_RESPONSIBILITIES_UNAVAILABLE' ? reason.message : 'Error al consultar usuarios. Vuelve a intentarlo.')
    })
    return () => controller.abort()
  }, [code, attempt])

  useEffect(() => {
    const timer = setTimeout(() => { setTerm(normalize(search.trim())); setPage(0) }, 220)
    return () => clearTimeout(timer)
  }, [search])

  const matches = (users || []).filter(user => normalize([user.name, user.id,
    ...user.offices.flatMap(item => [item.name, item.code])].join(' ')).includes(term))
  const rows = matches.slice(page * pageSize, (page + 1) * pageSize)
  const selectable = person => person.eligible === true && person.id !== currentId
  const selected = rows.find(person => person.id === choice && selectable(person))
  const status = !users ? (error ? '' : 'Cargando usuarios…')
    : !users.length ? 'No existen integrantes en el grupo general.'
    : !matches.length ? 'No se encontraron coincidencias.'
    : !matches.some(selectable) ? 'Ninguno de los usuarios mostrados cumple las condiciones para ser designado.'
    : matches.length + (matches.length === 1 ? ' resultado' : ' resultados') + ' · Disponibles: ' + matches.filter(selectable).length

  function changePage(next) {
    setChoice('')
    setPage(next)
  }

  return <dialog ref={dialog} className="admin-director-modal" aria-label={title}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); if (!saving) onCancel() }}>
    <header><h2>{title}</h2><button type="button" aria-label="Cerrar" disabled={saving} onClick={onCancel}>×</button></header>
    <div className="admin-director-modal__body">
      <strong>{office.nombreOficina} ({office.siglaOficina})</strong>
      <p>Director actual: <strong>{currentName}</strong></p>
      {currentId && <p className="admin-director-modal__warning">El Director anterior perderá su función de Dirección, pero conservará su cuenta, pertenencia a la oficina e historial.</p>}
      <input ref={searchField} type="search" disabled={saving} value={search} aria-label="Buscar por nombre, usuario u oficina"
        placeholder="Buscar por nombre, usuario u oficina" onChange={event => { setSearch(event.target.value); setChoice('') }} />
      <p role="status">{status}</p>
      {error && <p role="alert">{error} {!users && <button type="button" className="button-secondary" onClick={() => {
        setError(''); setAttempt(value => value + 1)
      }}>Reintentar</button>}</p>}
      {!!rows.length && <div key={page + ':' + term} className="admin-director-modal__list" role="radiogroup" aria-label="Usuarios">
        {rows.map(person => <label key={person.id} className="admin-director-modal__row">
          <input type="radio" name="director" value={person.id} checked={choice === person.id}
            disabled={saving || !selectable(person)} onChange={() => { setChoice(person.id); setError('') }} />
          <span><strong>{person.name}</strong> · {person.id}
            <small>{person.offices.length ? person.offices.map(item => item.code === code ? 'Integrante de esta oficina (' + code + ')' :
              'Pertenece a ' + item.code + (item.name !== item.code ? ' · ' + item.name : '')).join(' / ') : 'Sin oficina asignada'}
              {' · '}{person.roles.map(role => role === 'direccion' ? 'Director' : roleLabel(role)).join(', ') || 'Sin función asignada'}</small>
            {person.otherOffice && <small>Este usuario pertenece a otra oficina. Revisa sus asignaciones antes de continuar.</small>}
          </span>
          <small className={selectable(person) ? 'is-available' : ''}>{selectable(person) ? 'Disponible' :
            restrictions[person.ineligibilityReason] || 'No disponible'}</small>
        </label>)}
      </div>}
      {matches.length > pageSize && <nav aria-label="Páginas de usuarios">
        <button type="button" className="button-secondary" disabled={saving || !page} onClick={() => changePage(page - 1)}>Anterior</button>
        {page + 1} / {Math.ceil(matches.length / pageSize)}
        <button type="button" className="button-secondary" disabled={saving || (page + 1) * pageSize >= matches.length} onClick={() => changePage(page + 1)}>Siguiente</button>
      </nav>}
    </div>
    <footer><button type="button" className="button-secondary" disabled={saving} onClick={onCancel}>Cancelar</button>
      <button type="button" className="button-primary" disabled={!selected || saving} onClick={async () => {
        setError('')
        try { await onSubmit(selected.id) } catch (reason) { setError(reason.message) }
      }}>{saving ? 'Guardando…' : currentId ? 'Confirmar cambio' : 'Asignar Director'}</button></footer>
  </dialog>
}

const staffRoles = person => person.roles.map(role => role === 'direccion' ? 'Director' : roleLabel(role)).join(', ') || 'Sin asignar'
const memberReasons = {
  ...restrictions,
  ADMIN_GENERAL_ACCOUNT_DISABLED: 'Usuario inactivo',
  ADMIN_GENERAL_PARTICIPANT_OTHER_OFFICE: 'Pertenece a otra oficina',
  ADMIN_GENERAL_PARTICIPANT_DUPLICATE: 'Ya pertenece a esta oficina',
  ADMIN_GENERAL_PARTICIPANT_RESPONSIBILITIES: 'Función o responsabilidad pendiente',
}

function AddMembersDialog({ office, enabled, csrfToken, close, onRefresh }) {
  const { dialog, searchField } = useOfficePicker()
  const [users, setUsers] = useState([])
  const [loading, setLoading] = useState(true)
  const [reload, setReload] = useState(0)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [selected, setSelected] = useState(new Set())
  const [results, setResults] = useState([])
  const [search, setSearch] = useState('')
  const [term, setTerm] = useState('')
  const [page, setPage] = useState(0)
  const intents = useRef(new Map())
  const batch = useRef(null)
  const code = office.codigoOficina

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    officeRequest(code, 'candidates?search=', { signal }).then(list => {
      if (!Array.isArray(list) || list.some(p => !p.id || !Array.isArray(p.offices) || !Array.isArray(p.roles))) throw new Error()
      if (signal.aborted) return
      setUsers(list)
      setSelected(previous => new Set(list.filter(p => p.eligible && previous.has(p.id)).map(p => p.id)))
    }).catch(reason => {
      if (!signal.aborted) setError(errors[reason.code] || 'No se pudieron consultar los usuarios del grupo general.')
    }).finally(() => { if (!signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [code, reload])

  useEffect(() => {
    const timer = setTimeout(() => { setTerm(normalize(search.trim())); setPage(0) }, 220)
    return () => clearTimeout(timer)
  }, [search])

  const filtered = users.filter(p => normalize([p.name, p.id, staffRoles(p), ...p.roles,
    p.roles.includes('jefe-unidad') ? 'Jefe de unidad' : '', p.roles.includes('direccion') ? 'Dirección' : '',
    ...p.offices.flatMap(o => [o.code, o.name])].join(' ')).includes(term))
  const rows = filtered.slice(page * pageSize, (page + 1) * pageSize)
  const locked = !enabled || saving || loading || Boolean(error)
  const count = selected.size

  function refresh() {
    setLoading(true)
    setError('')
    setPage(0)
    setReload(value => value + 1)
  }

  async function submit(people) {
    if (locked || !people.length) return
    setSaving(true)
    batch.current ??= crypto.randomUUID()
    const outcomes = []
    // The server revalidates the session, CSRF token, lease and memberships per person.
    for (const person of people) {
      const body = intents.current.get(person.id) || { operationId: crypto.randomUUID(), userId: person.id, batchId: batch.current }
      intents.current.set(person.id, body)
      try {
        const result = await officeRequest(code, 'members', { method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken || '' }, body: JSON.stringify(body) })
        if (result.id !== person.id) throw new Error()
        outcomes.push({ person, ok: true })
      } catch (reason) {
        outcomes.push({ person, ok: false, message: errors[reason.code] || 'No se confirmó la incorporación. Verifica el historial y reintenta.' })
      }
    }
    const combined = [...results.filter(old => !outcomes.some(item => item.person.id === old.person.id)), ...outcomes]
    setResults(combined)
    setSelected(new Set())
    await onRefresh()
    setSaving(false)
    if (combined.every(item => item.ok)) close()
    else refresh()
  }

  return <dialog ref={dialog} className="admin-director-modal admin-member-picker" aria-label="Agregar integrantes"
    onCancel={event => { event.preventDefault(); event.stopPropagation(); if (!saving) close() }}>
    <header><h2>Agregar integrantes</h2><button type="button" aria-label="Cerrar" disabled={saving} onClick={close}>×</button></header>
    <div className="admin-director-modal__body">
      <p><strong>{office.nombreOficina} ({office.siglaOficina})</strong></p>
      {!!results.length && <section className="admin-director-modal__warning" aria-live="polite">
        <strong>Incorporaciones confirmadas: {results.filter(item => item.ok).length} de {results.length}</strong>
        {results.map(({ person, ok, message }) => <p key={person.id}>{person.name} ({person.id}) · {ok ? 'Incorporado' : message}
          {!ok && <button type="button" className="button-secondary" disabled={locked || !users.some(p => p.id === person.id &&
            (p.eligible || p.ineligibilityReason === 'ADMIN_GENERAL_PARTICIPANT_DUPLICATE'))} onClick={() => submit([person])}>Reintentar</button>}</p>)}
      </section>}
      <input ref={searchField} type="search" disabled={saving} value={search} aria-label="Buscar por nombre, usuario u oficina"
        placeholder="Buscar por nombre, usuario u oficina" onChange={event => setSearch(event.target.value)} />
      {error ? <p role="alert">{error} <button className="button-secondary" type="button" onClick={refresh}>Reintentar</button></p> :
        <p role="status">{loading ? 'Cargando usuarios…' : !users.length ? 'No existen integrantes en el grupo general.' :
          !filtered.length ? 'No se encontraron coincidencias.' : !users.some(p => p.eligible) ?
            'No hay usuarios disponibles. Revisa las restricciones de cada integrante.' : 'Disponibles: ' + filtered.filter(p => p.eligible).length + ' de ' + filtered.length}</p>}
      {!loading && !error && !!rows.length && <div className="admin-director-modal__list" key={page + ':' + term}>
        {rows.map(p => <label className="admin-director-modal__row" key={p.id}>
          <input type="checkbox" value={p.id} checked={selected.has(p.id)} disabled={locked || !p.eligible}
            onChange={() => setSelected(previous => {
              const next = new Set(previous)
              if (next.has(p.id)) next.delete(p.id)
              else next.add(p.id)
              return next
            })} />
          <span><strong>{p.name}</strong> · {p.id}
            <small>{p.offices.map(o => o.name === o.code ? o.code : o.name + ' (' + o.code + ')').join(' / ') || 'Sin oficina asignada'} · {staffRoles(p)}</small>
          </span>
          <small className={p.eligible ? 'is-available' : ''}>{p.eligible ? 'Disponible' : memberReasons[p.ineligibilityReason] || 'No disponible'}</small>
        </label>)}
      </div>}
      {!loading && !error && filtered.length > pageSize && <nav aria-label="Páginas de usuarios">
        <button type="button" className="button-secondary" disabled={saving || !page} onClick={() => setPage(page - 1)}>Anterior</button>
        {page + 1} / {Math.ceil(filtered.length / pageSize)}
        <button type="button" className="button-secondary" disabled={saving || (page + 1) * pageSize >= filtered.length} onClick={() => setPage(page + 1)}>Siguiente</button>
      </nav>}
    </div>
    <footer><span aria-live="polite">{count} {count === 1 ? 'usuario seleccionado' : 'usuarios seleccionados'}</span>
      <button type="button" className="button-secondary" disabled={saving} onClick={close}>Cancelar</button>
      <button type="button" className="button-primary" disabled={locked || !count}
        onClick={() => submit(users.filter(p => p.eligible && selected.has(p.id)))}>{saving ? 'Agregando…' : 'Agregar integrantes (' + count + ')'}</button>
    </footer>
  </dialog>
}

function RemovalReview({ office, member, csrfToken, close, onRetired }) {
  const dialog = useRef(null)
  useEffect(() => {
    const element = dialog.current
    element.showModal()
    return () => element.close()
  }, [])
  const [message, setMessage] = useState('')
  const [loading, setLoading] = useState(false)
  const [assessment, setAssessment] = useState(null)
  const [operationId, setOperationId] = useState('')
  async function verify() {
    setLoading(true)
    try {
      const query = '?' + new URLSearchParams({ userId: member.id })
      const result = await officeRequest(office.codigoOficina, 'removal-status' + query)
      if (!result.allowed) { setAssessment(null); setMessage(errors[result.reason] || 'El retiro requiere verificación adicional.') }
      else {
        setAssessment(result)

        if (result.allowed && !operationId) setOperationId(crypto.randomUUID())
        setMessage('Puedes confirmar el retiro del participante.')
      }
    } catch (reason) { setAssessment(reason.assessment || null); setMessage(reason.message) }
    finally { setLoading(false) }
  }
  async function retire() {
    setLoading(true)
    try {
      await officeRequest(office.codigoOficina, 'members', { method: 'DELETE',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken || '' },
        body: JSON.stringify({ userId: member.id, operationId }) })
      await onRetired?.()
      close()
    } catch (reason) {
      setAssessment(reason.assessment || assessment)

      setMessage(reason.message)
    } finally { setLoading(false) }
  }
  return <dialog ref={dialog} onCancel={event => { event.preventDefault(); event.stopPropagation(); if (!loading) close() }}
    className="admin-director-modal admin-member-removal" aria-label="Revisar retiro de participante">
    <h2>Retirar participante</h2>
    <p>{office.nombreOficina} ({office.siglaOficina}) · {member.name} ({member.id})</p>
    <p>Función actual: {member.role}</p>
    <p>Se retirará al participante de la oficina. Conservará su cuenta, el grupo general, sus documentos y su historial.</p>
    {assessment?.office && <dl><div><dt>Director responsable</dt><dd>{assessment.office.directorName || 'Sin Director asignado'}</dd></div>
      <div><dt>Integrantes directos</dt><dd>{assessment.checks?.knownMemberships?.count ?? 'No disponible'}</dd></div></dl>}
    {assessment?.blockers?.length > 0 && <ul role="status">{assessment.blockers.map(code => <li key={code}>{errors[code] || 'No se pudo verificar una condición necesaria.'}</li>)}</ul>}
    {message && <p role="status">{message}</p>}
    <div className="admin-general-page__office-actions"><button type="button" className="button-secondary" disabled={loading} onClick={close}>Cancelar</button>
      <button type="button" className="button-secondary" disabled={loading} onClick={verify}>{loading ? 'Verificando…' : 'Verificar condiciones'}</button>
      {assessment?.allowed && <button type="button" className="button-primary" disabled={loading} onClick={retire}>{loading ? 'Retirando…' : 'Confirmar retiro'}</button>}</div>
  </dialog>
}

function ActivationConfirmation({ close, confirm }) {
  const dialog = useRef(null)
  useEffect(() => {
    const element = dialog.current
    const opener = document.activeElement
    element.showModal()
    element.querySelector('button').focus()
    return () => { element.close(); opener?.focus() }
  }, [])
  return <dialog ref={dialog} className="admin-director-modal admin-office-activation-confirmation" aria-labelledby="office-activation-title"
    onCancel={event => { event.preventDefault(); event.stopPropagation(); close() }}>
    <header><h2 id="office-activation-title">Habilitar oficina</h2></header>
    <div className="admin-director-modal__body"><p>¿Deseas habilitar esta oficina para participar en el sistema de gestión documental?</p></div>
    <footer>
      <button type="button" className="button-secondary" onClick={close}>Cancelar</button>
      <button type="button" className="button-primary" onClick={confirm}>Habilitar oficina</button>
    </footer>
  </dialog>
}

function OfficeRemovalDialog({ office, count, administrator, provider, csrfToken, enabled, close, onRetired }) {
  const dialog = useRef(null)
  const password = useRef(null)
  const running = useRef(false)
  const [identity, setIdentity] = useState(false)
  const [busy, setBusy] = useState(false)
  const [issues, setIssues] = useState([])
  const sso = provider === 'keycloak-oidc'
  useEffect(() => {
    const element = dialog.current
    const opener = document.activeElement
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    element.showModal()
    element.querySelector('.button-secondary').focus()
    return () => { element.close(); document.body.style.overflow = overflow; opener?.focus() }
  }, [])
  useEffect(() => { if (identity && !busy) password.current?.focus() }, [identity, busy])
  function blocked(result) {
    const codes = result.blockers?.length ? result.blockers : [result.reason]
    setIssues([...new Set(codes.map(code => errors[code] || errors.ADMIN_GENERAL_OFFICE_RETIREMENT_BLOCKED))])
    setIdentity(false)
  }
  async function submit(event) {
    event.preventDefault()
    if (running.current || !enabled) return
    running.current = true
    setBusy(true)
    setIssues([])
    let popup
    const code = office.codigoOficina
    const headers = { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken }
    try {
      if (!identity) {
        const result = await officeRequest(code, 'removal-status')
        if (!result.allowed) return blocked(result)
        if (result.office?.id !== office.id || result.office.code !== code ||
          result.office.directorId !== (office.directorOficina || null) ||
          result.office.name !== office.nombreOficina || result.office.acronym !== office.siglaOficina || result.office.active !== office.oficinaActiva)
          throw new Error('La oficina cambió. Actualiza el listado antes de continuar.')
        setIdentity(true)
        return
      }
      const operationId = crypto.randomUUID()
      const authenticate = data => officeRequest(code, 'removal-reauth', {
        method: 'POST', headers, body: JSON.stringify({ operationId, ...data }),
      })
      let grant
      if (sso) {
        popup = window.open('about:blank', '_blank', 'popup,width=520,height=680')
        if (!popup) throw new Error('Permite ventanas emergentes para confirmar tu identidad.')
        popup.opener = null
        const start = await authenticate({})
        if (!dialog.current) return
        popup.location.href = start.url
        const deadline = Date.now() + 120000
        do {
          await new Promise(resolve => setTimeout(resolve, 2000))
          if (!dialog.current) return
          grant = await authenticate({ resume: true })
        } while (grant.waiting && !popup.closed && Date.now() < deadline)
      } else {
        const request = authenticate({ password: password.current.value })
        password.current.value = ''
        grant = await request
      }
      if (!grant.token) throw new Error(errors.ADMIN_GENERAL_REAUTH_FAILED)
      if (!dialog.current) return
      const result = await officeRequest(code, '', { method: 'DELETE', headers,
        body: JSON.stringify({ operationId, authorizationToken: grant.token }) })
      if (result.retired !== true || result.office?.id !== office.id || result.office.oficinaActiva !== false ||
        result.office.directorOficina) throw new Error('No se pudo confirmar el retiro. Revisa el historial.')
      close()
      await onRetired(office)
    } catch (error) {
      if (error.assessment && !error.assessment.allowed) blocked(error.assessment)
      else setIssues([error.message])
    } finally {
      popup?.close()
      if (password.current) password.current.value = ''
      running.current = false
      setBusy(false)
    }
  }
  return createPortal(<dialog ref={dialog} className="admin-office-removal" aria-labelledby="office-removal-title"
    onCancel={event => { event.preventDefault(); if (!running.current) close() }}>
    <form onSubmit={submit}>
      <header><Icon name="trash" /><h2 id="office-removal-title">{identity ? 'Confirmar identidad' : 'Eliminar oficina'}</h2>
        <button type="button" aria-label="Cerrar" disabled={busy} onClick={close}>×</button></header>
      {identity ? <>
        <p>Para continuar con la eliminación, vuelve a autenticarte</p>
        <strong>{office.nombreOficina} ({office.siglaOficina})</strong>
        <label className="form-field">Usuario<input readOnly value={administrator || ''} /></label>
        {sso ? <p>Confirma tu identidad en la ventana institucional.</p> :
          <label className="form-field">Contraseña<input ref={password} type="password" autoComplete="current-password" required disabled={busy} /></label>}
      </> : <>
        <strong>¿Está seguro de eliminar esta oficina?</strong>
        <dl>{[['Oficina', office.nombreOficina], ['Sigla', office.siglaOficina], ['Estado', officeStatus(office)],
          ['Director', directorName(office)], ['Integrantes', count ?? 'Sin verificar']].map(([key, value]) =>
          <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>
        <p>La oficina será retirada del catálogo operativo. Se conservarán sus documentos e historial.</p>
      </>}
      {issues.length > 0 && <ul role="alert">{issues.map(issue => <li key={issue}>{issue}</li>)}</ul>}
      <footer><button type="button" className="button-secondary" disabled={busy} onClick={close}>Cancelar</button>
        <button type="submit" disabled={!enabled || busy || !administrator}>{busy ? 'Verificando…' : identity ? 'Confirmar eliminación' : 'Sí, eliminar'}</button></footer>
    </form>
  </dialog>, document.body)
}
