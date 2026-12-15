import { useCallback, useEffect, useRef, useState } from 'react'
import { Icon } from '../components/Icon'
import { apiFetch } from '../api/client'
import { fetchAllAdminGeneralUsers } from '../api/adminGeneralUsers'

const tabs = ['Información general', 'Estructura organizacional', 'Integrantes']
const errors = {
  ADMIN_GENERAL_DIRECTOR_INVALID: 'La cuenta no está activa o no es elegible para Dirección.',
  ADMIN_GENERAL_DIRECTOR_ALREADY_ASSIGNED: 'La cuenta ya ejerce Dirección en otra oficina.',
  ADMIN_GENERAL_DIRECTOR_RESPONSIBILITIES: 'La cuenta mantiene responsabilidades organizacionales o documentales que deben resolverse antes del cambio.',
  ADMIN_GENERAL_DIRECTOR_RESPONSIBILITIES_UNAVAILABLE: 'No se pudo comprobar el inventario de responsabilidades. El cambio quedó bloqueado.',
  ADMIN_GENERAL_DIRECTOR_GROUP_UPDATE_FORBIDDEN: 'Alfresco no permite administrar la membresía del grupo funcional Dirección.',
  ADMIN_GENERAL_DIRECTOR_UNCHANGED: 'Selecciona una persona distinta del Director actual.',
  ADMIN_GENERAL_GROUP_OWNERSHIP_UNVERIFIED: 'El grupo está protegido o su origen administrativo no se pudo verificar.',
  ADMIN_GENERAL_PARTICIPANT_OTHER_OFFICE: 'La cuenta ya pertenece a otra oficina. Se requiere un traslado autorizado.',
  ADMIN_GENERAL_PARTICIPANT_DUPLICATE: 'La cuenta ya pertenece a esta oficina.',
  ADMIN_GENERAL_PARTICIPANT_WRITE_PENDING: 'Ya hay una incorporaci?n en curso para esta cuenta. Vuelve a intentarlo.',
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
  ADMIN_GENERAL_REAUTH_FAILED: 'La reautenticación falló. Verifica tu contraseña institucional.',
  ADMIN_GENERAL_OFFICE_RETIREMENT_BLOCKED: 'La oficina no cumple las condiciones para retirarse de forma segura.',
}

const matches = (values, query) => values.some(value => String(value || '').toLocaleLowerCase('es').includes(query.trim().toLocaleLowerCase('es')))
const directorName = office => office.directorOficina
  ? office.directorDisplayName || office.directors?.find(person => person.id === office.directorOficina)?.displayName || office.directorOficina
  : 'Sin Director asignado'
const directorBlockReason = (person, office, offices, currentId = '') => {
  if (person.id === currentId) return 'Es el Director actual'
  const assigned = offices.find(item => item.directorOficina === person.id && item.codigoOficina.toUpperCase() !== office.codigoOficina.toUpperCase())
  if (assigned) return `Ya dirige ${assigned.nombreOficina || assigned.codigoOficina}`
  if (person.status !== 'enabled') return 'Cuenta inactiva o sin estado verificable'
  if (person.role && person.role !== 'direccion') return 'Tiene otra función documental asignada'
  const otherOffice = person.offices?.find(item => item.code.toUpperCase() !== office.codigoOficina.toUpperCase())
  if (person.role === 'direccion' && otherOffice) return `Ya ejerce Dirección en ${otherOffice.name}`
  return ''
}
const assignmentRole = item => item.role || (item.laneId === 'jefes' ? 'jefe-unidad' : 'especialista')
const roleLabel = role => ({ 'jefe-unidad': 'Jefatura', especialista: 'Especialista' })[role] || role
const officeStatus = office => office.id ? (office.oficinaActiva ? 'Activa' : 'Inactiva') : 'Pendiente de vinculación'

async function officeRequest(code, resource, options) {
  const response = await apiFetch('/api/admin/general/offices/' + encodeURIComponent(code) + '/' + resource, { credentials: 'include', ...options })
  const body = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw Object.assign(new Error(errors[body.error] || 'No se pudo completar la operación. Revisa el historial antes de repetirla.'), { code: body.error, assessment: body.assessment })
  }
  return body
}

/* eslint-disable react/prop-types */
export function OfficeTable({ rows, counts, search, onView, onDelete, canRetire }) {
  const visible = rows.filter(office => matches([office.nombreOficina, office.siglaOficina], search))
  return <div className="table-scroll"><table className="document-table admin-office-table">
    <thead><tr><th>Nombre de la oficina</th><th>Sigla</th><th>Director responsable</th><th>Integrantes</th><th>Estado</th><th>Acciones</th></tr></thead>
    <tbody>{visible.map(office => <tr key={office.codigoOficina}>
      <td>{office.nombreOficina}</td><td>{office.siglaOficina}</td><td>{directorName(office)}</td>
      <td>{counts[office.codigoOficina] ?? '—'}</td><td>{officeStatus(office)}</td>
      <td><div className="admin-office-actions">
        <button type="button" className="admin-office-icon" aria-label={'Ver y administrar ' + office.nombreOficina} title="Ver y administrar oficina" onClick={event => onView(office, event)}><Icon name="eye" /></button>
        <button type="button" className="admin-office-icon admin-office-icon--danger" aria-label="Retirar oficina" title={canRetire ? 'Retirar oficina' : 'Retiro no disponible: piloto administrativo no habilitado'} disabled={!canRetire} onClick={() => onDelete(office)}><Icon name="trash" /></button>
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

export function AdminOfficeManagement({ offices, directory, csrfToken, canActivate, canEdit, canDirectorAssign, canRetire, onEdit, onMembershipSaved,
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
    <OfficeTable rows={rows} counts={counts} search={search} canRetire={canRetire} onView={(office, event) => { opener.current = event.currentTarget; setCode(office.codigoOficina) }} onDelete={office => setReview({ office })} />
    {selected && <OfficeDetail key={code} office={selected} offices={offices} csrfToken={csrfToken} canActivate={canActivate} canEdit={canEdit} canDirectorAssign={canDirectorAssign}
      officeDraft={editingOffice === code ? officeDraft : null} editingOffice={editingOffice} onOfficeDraftChange={onOfficeDraftChange}
      onSaveOffice={onSaveOffice} onCancelOfficeEdit={onCancelOfficeEdit} savingOffice={savingOffice} officeSaveError={officeSaveError} onEdit={onEdit}
      onClose={() => { setCode(''); requestAnimationFrame(() => opener.current?.focus()) }} onRemove={member => setReview({ office: selected, member })}
      onSaved={async () => { setRevision(value => value + 1); await onMembershipSaved() }} />}
    {review && <RemovalReview key={review.office.codigoOficina + ':' + (review.member?.id || '')} {...review} csrfToken={csrfToken}
      onRetired={async () => { setCode(''); setRevision(value => value + 1); await onMembershipSaved() }} close={() => setReview(null)} />}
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

export function OfficeDetail({ office, offices = [], csrfToken, canActivate, canEdit, canDirectorAssign, onEdit, onClose, onRemove, onSaved,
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
  const [candidateSearch, setCandidateSearch] = useState('')
  const [candidates, setCandidates] = useState(null)
  const [adding, setAdding] = useState(false)
  const [pending, setPending] = useState(null)
  const [saving, setSaving] = useState(false)
  const [directorDialog, setDirectorDialog] = useState(false)
  const [directorSearch, setDirectorSearch] = useState('')
  const [directorCandidates, setDirectorCandidates] = useState([])
  const [directorChoice, setDirectorChoice] = useState('')
  const [directorLoading, setDirectorLoading] = useState(false)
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
  }, [code])

  useEffect(() => {
    const element = dialogRef.current
    const previousOverflow = document.body.style.overflow
    if (element && !element.open) element.showModal()
    document.body.style.overflow = 'hidden'
    closeButtonRef.current?.focus()
    const controller = new AbortController()
    void loadDetailData(controller.signal)
    return () => {
      controller.abort()
      document.body.style.overflow = previousOverflow
      if (element?.open) element.close()
    }
  }, [loadDetailData])

  async function findCandidates(event) {
    event.preventDefault(); setError('')
    try { const result = await officeRequest(code, 'candidates?' + new URLSearchParams({ search: candidateSearch.trim() })); setCandidates(result.candidates) }
    catch (reason) { setError(reason.message) }
  }

  async function findDirectorCandidates(event, searchValue = directorSearch) {
    event?.preventDefault()
    const search = searchValue.trim()
    if ((search && search.length < 2) || saving || directorLoading) return
    setError(''); setDirectorCandidates([]); setDirectorLoading(true)
    try { setDirectorCandidates(await fetchAllAdminGeneralUsers(search)); setDirectorChoice('') }
    catch (reason) { setError(reason.message) }
    finally { setDirectorLoading(false) }
  }
  async function saveDirector(event) {
    event.preventDefault()
    if (!directorChoice || saving) return
    setSaving(true); setError('')
    try {
      await officeRequest(code, 'director', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken || '' },
        body: JSON.stringify({ directorOficina: directorChoice, operationId: crypto.randomUUID() }) })
      setDirectorDialog(false); setDirectorCandidates([]); setDirectorChoice('')
      await onSaved(); await loadDetailData()
    } catch (reason) { setError(reason.message) }
    finally { setSaving(false) }
  }

  const [functionalRole, setFunctionalRole] = useState('')
  const provisionKey = useRef(null)
  async function provision() {
    if (saving) return
    setSaving(true)
    setError('')
    provisionKey.current ??= crypto.randomUUID()
    try {
      await officeRequest(code, 'provision', { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken || '' },
        body: JSON.stringify({ operationId: provisionKey.current }) })
      await onSaved()
      await loadDetailData()
    } catch (reason) { setError(reason.message) }
    finally { setSaving(false) }
  }

  async function add(candidate, role = functionalRole) {
    if (saving || (pending && pending.userId !== candidate.id)) return
    const intent = pending || { userId: candidate.id, functionalRole: role || undefined, operationId: crypto.randomUUID() }
    setPending(intent); setSaving(true); setError('')
    try {
      await officeRequest(code, 'members', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken || '' }, body: JSON.stringify(intent) })
      setCandidates(null); setAdding(false); setPending(null)
      await onSaved(); await loadDetailData()
    } catch (reason) {
      if (['ADMIN_GENERAL_PARTICIPANT_INVALID', 'ADMIN_GENERAL_PARTICIPANT_DUPLICATE', 'ADMIN_GENERAL_PARTICIPANT_OTHER_OFFICE', 'ADMIN_GENERAL_GROUP_OWNERSHIP_UNVERIFIED'].includes(reason.code)) setPending(null)
      setError(reason.message)
    } finally { setSaving(false) }
  }

  const memberRows = memberData?.members || []
  const directorId = office.directorOficina || ''
  const directorCandidate = structure?.directors?.find(person => person.id === directorId)
  const directorDisplay = office.directorDisplayName || directorCandidate?.displayName || (directorId || 'Sin Director asignado')
  const assignmentsFor = id => structure?.assignments.filter(item => item.userId === id) || []
  const memberRole = id => {
    if (directorId === id) return 'Dirección'
    if (!structure) return structureLoading ? 'Consultando…' : 'No disponible'
    return [...new Set(assignmentsFor(id).map(item => roleLabel(assignmentRole(item))))].join(', ') || 'Sin asignar'
  }
  const memberUnits = id => {
    if (!structure) return structureLoading ? 'Consultando…' : 'No disponible'
    return [...new Set(assignmentsFor(id).map(item => structure.units.find(unit => unit.id === item.unitId)?.name).filter(Boolean))].join(', ') || 'Sin unidad asignada'
  }
  const filteredMembers = memberRows.filter(member => matches([member.id, member.name, memberRole(member.id), memberUnits(member.id)], memberSearch))
  const isEditing = Boolean(officeDraft && editingOffice === code)
  const hasEditChanges = isEditing && ['nombreOficina', 'descripcionOficina'].some(key => (officeDraft[key] || '') !== (office[key] || ''))
  function requestClose() {
    if (saving || savingOffice) return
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
      {canActivate && office.id && !office.oficinaActiva && directorId &&
        <button type="button" className="button-primary" disabled={saving} onClick={provision}>Completar aprovisionamiento</button>}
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
              <div><span>Director responsable</span><strong>{directorDisplay}</strong>{directorId && <small>Usuario: {directorId}</small>}<span>Función: Dirección</span></div>
              {office.id && <button type="button" className="button-secondary" disabled={!canDirectorAssign || saving}
                onClick={() => { setDirectorSearch(''); setDirectorCandidates([]); setDirectorChoice(''); setDirectorDialog(true); void findDirectorCandidates(null, '') }}>
                {directorId ? 'Cambiar Director' : 'Asignar Director'}</button>}
            </section>
            {office.id && <div className="admin-office-general__edit"><button type="button" className="button-secondary"
              disabled={!canEdit || !office.allowableOperations?.includes('update')} onClick={() => onEdit(office)}>Editar información</button></div>}
          </div>)}
        {tab === tabs[1] && (structureLoading ? <p role="status">Consultando estructura organizacional…</p>
          : structureError ? <p role="alert" className="form-message form-message--error">{structureError}</p>
            : <OfficeStructure structure={structure} office={office} members={memberRows} membersAvailable={!membersLoading && !membersError} />)}
        {tab === tabs[2] && (membersLoading ? <p role="status">Consultando integrantes…</p>
          : membersError ? <p role="alert" className="form-message form-message--error">{membersError}</p>
            : <section className="admin-office-members" aria-label="Integrantes de la oficina">
              <div className="admin-office-members__toolbar"><div><h3>Integrantes</h3><span>{memberRows.length} en total</span></div>
                <button type="button" className="button-primary" disabled={!memberData.canAdd || saving} onClick={() => setAdding(value => !value)}>Incorporar participante</button></div>
              {!memberData.canAdd && <p className="admin-office-members__notice">La incorporación no está disponible para esta oficina.</p>}
              {adding && <section className="admin-office-members__add" aria-label="Seleccionar cuenta institucional">
                <label className="form-field">Función
                  <select disabled={saving || Boolean(pending)} value={functionalRole} onChange={event => setFunctionalRole(event.target.value)}>
                    <option value="">Solo pertenencia</option><option value="jefe-unidad">Jefatura de Unidad</option>
                    <option value="especialista">Especialista</option>
                  </select>
                </label>
                <form onSubmit={findCandidates}><label className="form-field"><span>Buscar cuenta institucional</span><input type="search" minLength={2} required value={candidateSearch} onChange={event => setCandidateSearch(event.target.value)} /></label>
                  <button type="submit" className="button-secondary" disabled={saving || Boolean(pending)}>Buscar</button></form>
                {candidates?.map(candidate => <div key={candidate.id}>{candidate.name} <button type="button" className="button-secondary"
                  disabled={saving || Boolean(pending && pending.userId !== candidate.id)} onClick={() => add(candidate)}>{pending?.userId === candidate.id ? 'Reintentar' : 'Incorporar'}</button></div>)}
                {candidates?.length === 0 && <p>No hay cuentas disponibles que coincidan.</p>}
              </section>}
              <label className="admin-office-members__search"><span className="admin-general-offices__visually-hidden">Buscar integrante por nombre, usuario o función</span>
                <input aria-label="Buscar integrante por nombre, usuario o función" placeholder="Buscar integrante por nombre, usuario o función" type="search" value={memberSearch} onChange={event => setMemberSearch(event.target.value)} /></label>
              <div className="table-scroll"><table className="document-table admin-office-table"><thead><tr><th>Nombre completo</th><th>Usuario</th><th>Función</th><th>Unidad asignada</th><th>Estado</th><th>Acciones</th></tr></thead>
                <tbody>{filteredMembers.map(member => <tr key={member.id}><td>{member.name || 'Sin nombre registrado'}</td><td>{member.id}</td><td>{memberRole(member.id)}</td><td>{memberUnits(member.id)}</td>
                  <td>{member.enabled === null ? 'Sin información' : member.enabled ? 'Activa' : 'Deshabilitada'}</td>
                  <td>{memberData.canAdd && member.id !== directorId && !assignmentsFor(member.id).length &&
                    <select aria-label={'Asignar función a ' + member.id} disabled={saving || Boolean(pending && pending.userId !== member.id)}
                      value="" onChange={event => add(member, event.target.value)}>
                      <option value="">Asignar función</option><option value="jefe-unidad">Jefatura de Unidad</option>
                      <option value="especialista">Especialista</option>
                    </select>}
                    <button type="button" className="admin-office-icon admin-office-icon--danger" aria-label={'Retirar participante ' + member.id} title="Retirar participante" onClick={() => onRemove(member)}><Icon name="trash" /></button></td></tr>)}</tbody>
              </table></div>
              {!filteredMembers.length && <p>No hay integrantes que coincidan con la búsqueda.</p>}
            </section>)}
      </div>
    </div>
    {directorDialog && <DirectorAssignmentDialog office={office} offices={offices} currentId={directorId} currentName={directorDisplay}
      search={directorSearch} setSearch={setDirectorSearch} candidates={directorCandidates} choice={directorChoice}
      setChoice={setDirectorChoice} saving={saving} loading={directorLoading} onSearch={findDirectorCandidates} onSubmit={saveDirector} onCancel={() => setDirectorDialog(false)} />}
  </dialog>
}

function DirectorAssignmentDialog({ office, offices, currentId, currentName, search, setSearch, candidates, choice, setChoice, saving, loading, onSearch, onSubmit, onCancel }) {
  const dialog = useRef(null)
  useEffect(() => {
    const element = dialog.current
    element.showModal()
    return () => element.close()
  }, [])
  return <dialog ref={dialog} onCancel={event => { event.preventDefault(); onCancel() }} className="panel-card admin-general-page__office-form admin-office-dialog" aria-label="Asignar o cambiar Director">
    <h2>{currentId ? 'Cambiar Director' : 'Asignar Director'}</h2>
    <p><strong>Oficina:</strong> {office.nombreOficina} ({office.siglaOficina})</p>
    <p><strong>Director actual:</strong> {currentName}</p>
    <form onSubmit={event => onSearch(event, search, 0, false)}>
      <label className="form-field"><span>Buscar nuevo Director</span><input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Nombres, apellidos o usuario" /></label>
      <button type="submit" className="button-secondary" disabled={saving || loading || Boolean(search.trim() && search.trim().length < 2)}>{loading ? 'Buscando…' : 'Buscar'}</button>
    </form>
    <label className="form-field"><span>Nuevo Director</span><select required value={choice} onChange={event => setChoice(event.target.value)}>
      <option value="">Selecciona un usuario institucional</option>
      {[...candidates].sort((a, b) => Number(b.offices?.some(item => item.code.toUpperCase() === office.codigoOficina.toUpperCase())) - Number(a.offices?.some(item => item.code.toUpperCase() === office.codigoOficina.toUpperCase())) || a.name.localeCompare(b.name, 'es')).map(person => {
        const blocked = directorBlockReason(person, office, offices, currentId)
        const memberOfThisOffice = person.offices?.some(item => item.code.toUpperCase() === office.codigoOficina.toUpperCase())
        return <option key={person.id} value={person.id} disabled={Boolean(blocked)}>{person.name} · {person.id}{memberOfThisOffice ? ' · Integrante de la oficina' : ''}{blocked ? ` · ${blocked}` : ''}</option>
      })}
    </select></label>
    <p role="status">{loading ? 'Consultando usuarios de Alfresco…' : candidates.length ? `${candidates.length} usuario(s) en esta página. Las opciones no elegibles aparecen deshabilitadas.` : 'No hay usuarios para mostrar en esta página.'}</p>
    <p>Al confirmar, el Director anterior perderá su función de Dirección. Su cuenta, pertenencia a la oficina e historial se conservarán.</p>
    <div className="admin-general-page__office-actions"><button type="button" className="button-secondary" disabled={saving} onClick={onCancel}>Cancelar</button>
      <button type="button" className="button-primary" disabled={saving || !choice || choice === currentId} onClick={onSubmit}>{saving ? 'Guardando…' : 'Confirmar cambio'}</button></div>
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
  const [password, setPassword] = useState('')
  const [authorizationToken, setAuthorizationToken] = useState('')
  const [operationId, setOperationId] = useState('')
  async function verify() {
    setLoading(true)
    try {
      const query = member ? '?' + new URLSearchParams({ userId: member.id }) : ''
      const result = await officeRequest(office.codigoOficina, 'removal-status' + query)
      if (member) setMessage(errors[result.reason] || 'El retiro requiere verificación adicional.')
      else {
        setAssessment(result)
        setAuthorizationToken('')
        setOperationId(result.allowed ? crypto.randomUUID() : '')
        setMessage(result.allowed ? 'Las verificaciones están completas. Se requiere reautenticación.' : '')
      }
    } catch (reason) { setAssessment(reason.assessment || null); setMessage(reason.message) }
    finally { setLoading(false) }
  }
  async function reauthenticate() {
    setLoading(true)
    try {
      const result = await officeRequest(office.codigoOficina, 'removal-reauth', { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken || '' },
        body: JSON.stringify({ password, operationId }) })
      setAuthorizationToken(result.token)
      setPassword('')
      setMessage('Reautenticación correcta. Confirma el retiro de la oficina.')
    } catch (reason) {
      setAssessment(reason.assessment || assessment)
      setAuthorizationToken('')
      setPassword('')
      setMessage(reason.message)
    } finally { setLoading(false) }
  }
  async function retire() {
    setLoading(true)
    try {
      await officeRequest(office.codigoOficina, '', { method: 'DELETE',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken || '' },
        body: JSON.stringify({ operationId, authorizationToken }) })
      await onRetired?.()
      close()
    } catch (reason) {
      setAssessment(reason.assessment || assessment)
      setAuthorizationToken('')
      setMessage(reason.message)
    } finally { setLoading(false) }
  }
  return <dialog ref={dialog} onCancel={event => { event.preventDefault(); if (!loading) close() }} className="panel-card admin-general-page__office-form admin-office-dialog" aria-label={member ? 'Revisar retiro de participante' : 'Retirar oficina del catálogo operativo'}>
    <h2>{member ? 'Retirar participante' : 'Retirar oficina del catálogo operativo'}</h2>
    <p>{office.nombreOficina} ({office.siglaOficina}){member && ' · ' + member.name + ' (' + member.id + ')'}</p>
    <p>{member ? 'El retiro afecta la membresía de la oficina y conserva la cuenta, sus documentos y su historial.'
      : 'Se retirará del catálogo operativo. Se conservarán la ficha institucional, el grupo, las cuentas, documentos, correlativos e historial; si tiene Director, se revocará su función asociada.'}</p>
    {assessment?.office && <dl><div><dt>Director responsable</dt><dd>{assessment.office.directorName || 'Sin Director asignado'}</dd></div>
      <div><dt>Integrantes directos</dt><dd>{assessment.checks?.knownMemberships?.count ?? 'No disponible'}</dd></div></dl>}
    {assessment?.blockers?.length > 0 && <ul role="status">{assessment.blockers.map(code => <li key={code}>{errors[code] || 'No se pudo verificar una condición necesaria.'}</li>)}</ul>}
    {message && <p role="status">{message}</p>}
    {!member && assessment?.allowed && !authorizationToken && <label className="form-field"><span>Contraseña para reautenticar a Admin_ALF</span>
      <input type="password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} /></label>}
    <div className="admin-general-page__office-actions"><button type="button" className="button-secondary" disabled={loading} onClick={close}>Cancelar</button>
      <button type="button" className="button-secondary" disabled={loading} onClick={verify}>{loading ? 'Verificando…' : 'Verificar condiciones'}</button>
      {!member && assessment?.allowed && !authorizationToken && <button type="button" className="button-primary" disabled={loading || !password} onClick={reauthenticate}>{loading ? 'Verificando identidad…' : 'Reautenticar'}</button>}
      {!member && authorizationToken && <button type="button" className="button-primary" disabled={loading} onClick={retire}>{loading ? 'Retirando…' : 'Confirmar retiro'}</button>}</div>
  </dialog>
}
