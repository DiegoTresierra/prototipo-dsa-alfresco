import { useEffect, useRef, useState } from 'react'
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
}

const matches = (values, query) => values.some(value => String(value || '').toLocaleLowerCase('es').includes(query.trim().toLocaleLowerCase('es')))
const directorName = office => office.directors?.length === 1 ? office.directors[0].displayName || office.directors[0].id : office.directors?.length > 1 ? 'Por determinar' : office.directorDisplayName || office.directorOficina || 'Sin Director asignado'
const directorBlockReason = (person, office, offices, currentId = '') => {
  if (person.id === currentId) return 'Es el Director actual'
  const assigned = offices.find(item => item.directorOficina === person.id && item.codigoOficina.toUpperCase() !== office.codigoOficina.toUpperCase())
  if (assigned) return `Ya dirige ${assigned.nombreOficina || assigned.codigoOficina}`
  if (person.status !== 'enabled') return 'Cuenta inactiva o sin estado verificable'
  if (person.role && person.role !== 'direccion') return 'Tiene otra funciÃ³n documental asignada'
  const otherOffice = person.offices?.find(item => item.code.toUpperCase() !== office.codigoOficina.toUpperCase())
  if (person.role === 'direccion' && otherOffice) return `Ya ejerce DirecciÃ³n en ${otherOffice.name}`
  return ''
}
const assignmentRole = item => item.role || (item.laneId === 'jefes' ? 'jefe-unidad' : 'especialista')
const roleLabel = role => ({ 'jefe-unidad': 'Jefatura', especialista: 'Especialista' })[role] || role
const officeStatus = office => office.id ? (office.oficinaActiva ? 'Activa' : 'Inactiva') : 'Pendiente de vinculación'

async function officeRequest(code, resource, options) {
  const response = await apiFetch('/api/admin/general/offices/' + encodeURIComponent(code) + '/' + resource, { credentials: 'include', ...options })
  const body = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw Object.assign(new Error(errors[body.error] || 'No se pudo completar la operación. Revisa el historial antes de repetirla.'), { code: body.error })
  }
  return body
}

/* eslint-disable react/prop-types */
export function OfficeTable({ rows, counts, search, onView, onDelete }) {
  const visible = rows.filter(office => matches([office.nombreOficina, office.siglaOficina], search))
  return <div className="table-scroll"><table className="document-table admin-office-table">
    <thead><tr><th>Nombre de la oficina</th><th>Sigla</th><th>Director responsable</th><th>Integrantes</th><th>Estado</th><th>Acciones</th></tr></thead>
    <tbody>{visible.map(office => <tr key={office.codigoOficina}>
      <td>{office.nombreOficina}</td><td>{office.siglaOficina}</td><td>{directorName(office)}</td>
      <td>{counts[office.codigoOficina] ?? '—'}</td><td>{officeStatus(office)}</td>
      <td><div className="admin-office-actions">
        <button type="button" className="admin-office-icon" aria-label="Ver y administrar oficina" title="Ver y administrar oficina" onClick={() => onView(office)}><Icon name="eye" /></button>
        <button type="button" className="admin-office-icon admin-office-icon--danger" aria-label="Eliminar oficina y grupo" title="Eliminar oficina y grupo" onClick={() => onDelete(office)}><Icon name="trash" /></button>
      </div></td>
    </tr>)}
    {!visible.length && <tr><td colSpan={6}>No hay oficinas que coincidan con la búsqueda.</td></tr>}</tbody>
  </table></div>
}

export function AdminOfficeManagement({ offices, directory, csrfToken, canEdit, canDirectorAssign, onEdit, onMembershipSaved }) {
  const [search, setSearch] = useState('')
  const [code, setCode] = useState('')
  const [counts, setCounts] = useState({})
  const [revision, setRevision] = useState(0)
  const [review, setReview] = useState(null)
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
    <label className="form-field admin-general-page__search"><span>Buscar oficina por nombre o sigla</span><input type="search" value={search} onChange={event => setSearch(event.target.value)} /></label>
    <OfficeTable rows={rows} counts={counts} search={search} onView={office => setCode(office.codigoOficina)} onDelete={office => setReview({ office })} />
    {selected && <OfficeDetail key={code} office={selected} offices={offices} csrfToken={csrfToken} canEdit={canEdit} canDirectorAssign={canDirectorAssign} onEdit={onEdit}
      onClose={() => setCode('')} onRemove={member => setReview({ office: selected, member })}
      onSaved={async () => { setRevision(value => value + 1); await onMembershipSaved() }} />}
    {review && <RemovalReview key={review.office.codigoOficina + ':' + (review.member?.id || '')} {...review} close={() => setReview(null)} />}
  </div>
}

export function OfficeStructure({ structure }) {
  return <section aria-label="Organigrama de la oficina">
    <p>Dirección: {structure.directors.length ? structure.directors.map(person => person.displayName || person.id).join(', ') : 'Sin titular identificado'}</p>
    {!structure.units.length && <p>No hay unidades configuradas para esta oficina.</p>}
    <ul>{structure.units.map(unit => <li key={unit.id}><strong>{unit.name}</strong>
      <ul>{structure.assignments.filter(item => item.unitId === unit.id).map(item => <li key={item.id || item.userId + ':' + assignmentRole(item)}>{roleLabel(assignmentRole(item))}: {item.displayName || item.userId}</li>)}</ul>
    </li>)}</ul>
  </section>
}

export function OfficeDetail({ office, offices = [], csrfToken, canEdit, canDirectorAssign, onEdit, onClose, onRemove, onSaved }) {
  const [tab, setTab] = useState(tabs[0])
  const [data, setData] = useState(null)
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
  const code = office.codigoOficina

  useEffect(() => {
    if (tab === tabs[0]) return
    const controller = new AbortController()
    const resource = tab === tabs[1] ? 'structure' : 'members'
    const request = resource === 'members'
      ? Promise.all([officeRequest(code, resource, { signal: controller.signal }),
        officeRequest(code, 'structure', { signal: controller.signal }).catch(() => null)])
          .then(([members, structure]) => ({ ...members, structure }))
      : officeRequest(code, resource, { signal: controller.signal })
    request.then(result => { if (!controller.signal.aborted) setData(result) })
      .catch(reason => { if (!controller.signal.aborted) setError(reason.message) })
    return () => controller.abort()
  }, [code, tab])

  async function findCandidates(event) {
    event.preventDefault()
    setError('')
    try {
      const result = await officeRequest(code, 'candidates?' + new URLSearchParams({ search: candidateSearch.trim() }))
      setCandidates(result.candidates)
    } catch (reason) { setError(reason.message) }
  }

  async function findDirectorCandidates(event, searchValue = directorSearch) {
    event?.preventDefault()
    const search = searchValue.trim()
    if ((search && search.length < 2) || saving || directorLoading) return
    setError('')
    setDirectorCandidates([])
    setDirectorLoading(true)
    try {
      setDirectorCandidates(await fetchAllAdminGeneralUsers(search))
      setDirectorChoice('')
    } catch (reason) { setError(reason.message) }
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
      await onSaved()
    } catch (reason) { setError(reason.message) }
    finally { setSaving(false) }
  }

  async function add(candidate) {
    if (saving || (pending && pending.userId !== candidate.id)) return
    const intent = pending || { userId: candidate.id, operationId: crypto.randomUUID() }
    setPending(intent); setSaving(true); setError('')
    try {
      await officeRequest(code, 'members', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken || '' }, body: JSON.stringify(intent),
      })
      const members = await officeRequest(code, 'members')
      setData(previous => ({ ...previous, ...members }))
      setCandidates(null); setAdding(false); setPending(null)
      await onSaved()
    } catch (reason) {
      if (['ADMIN_GENERAL_PARTICIPANT_INVALID', 'ADMIN_GENERAL_PARTICIPANT_DUPLICATE',
        'ADMIN_GENERAL_PARTICIPANT_OTHER_OFFICE', 'ADMIN_GENERAL_GROUP_OWNERSHIP_UNVERIFIED'].includes(reason.code)) setPending(null)
      setError(reason.message)
    } finally { setSaving(false) }
  }

  const fields = [
    ['Nombre', office.nombreOficina], ['Sigla', office.siglaOficina], ['Código institucional', code],
    ['Grupo institucional', office.grupoOficina], ['Descripción y funciones', office.descripcionOficina],
    ['Estado', officeStatus(office)], ['Director responsable', directorName(office)],
  ]
  function memberRole(id) {
    if (data.structure?.directors.some(person => person.id === id) || office.directorOficina === id) return 'Dirección'
    const roles = data.structure?.assignments.filter(item => item.userId === id).map(item => roleLabel(assignmentRole(item))) || []
    return [...new Set(roles)].join(', ') || '—'
  }

  return <section className="admin-office-detail" aria-label={'Detalle de ' + office.nombreOficina}>
    <div className="admin-general-page__office-toolbar"><h2>{office.nombreOficina}</h2><button type="button" className="button-secondary" onClick={onClose}>Cerrar detalle</button></div>
    <div className="admin-office-tabs" aria-label="Secciones de la oficina">{tabs.map(item => <button type="button" className="button-secondary" key={item}
      aria-pressed={tab === item} onClick={() => { if (tab !== item) { setData(null); setError(''); setTab(item) } }}>{item}</button>)}</div>
    {error && <p role="alert" className="form-message form-message--error">{error}</p>}
    {tab === tabs[0] && <><dl className="admin-office-fields">{fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || '—'}</dd></div>)}</dl>
      {office.id && <div className="admin-general-page__office-toolbar"><span><strong>Director responsable:</strong> {directorName(office)}</span><button type="button" className="button-secondary" disabled={!canDirectorAssign || saving} onClick={() => { setDirectorSearch(''); setDirectorCandidates([]); setDirectorChoice(''); setDirectorDialog(true); void findDirectorCandidates(null, '') }}>{office.directorOficina ? 'Cambiar Director' : 'Asignar Director'}</button></div>}
      {office.id && <div><button type="button" className="button-secondary" disabled={!canEdit || !office.allowableOperations?.includes('update')} onClick={() => onEdit(office)}>Editar información</button></div>}</>}
    {tab !== tabs[0] && !data && !error && <p role="status">Consultando Alfresco…</p>}
    {tab === tabs[1] && data && <OfficeStructure structure={data} />}
    {tab === tabs[2] && data && <>
      <div className="admin-general-page__office-toolbar">
        <label className="form-field"><span>Buscar integrante</span><input type="search" value={memberSearch} onChange={event => setMemberSearch(event.target.value)} /></label>
        <button type="button" className="button-primary" disabled={!data.canAdd} onClick={() => setAdding(value => !value)}>Incorporar participante</button>
      </div>
      {!data.canAdd && <p>La incorporación requiere un grupo administrado por el sistema y el piloto de escrituras activo.</p>}
      {data.nestedGroups && <p>Se muestran integrantes directos. El grupo contiene subgrupos.</p>}
      {adding && <section aria-label="Seleccionar cuenta institucional">
        <form onSubmit={findCandidates}><label className="form-field"><span>Buscar cuenta institucional</span><input type="search" minLength={2} required value={candidateSearch} onChange={event => setCandidateSearch(event.target.value)} /></label>
          <button type="submit" className="button-secondary" disabled={saving || Boolean(pending)}>Buscar</button></form>
        {candidates?.map(candidate => <div key={candidate.id}>{candidate.name} ({candidate.id}) <button type="button" className="button-secondary"
          disabled={saving || Boolean(pending && pending.userId !== candidate.id)} onClick={() => add(candidate)}>{pending?.userId === candidate.id ? 'Reintentar' : 'Incorporar'}</button></div>)}
        {candidates?.length === 0 && <p>No hay cuentas disponibles que coincidan.</p>}
      </section>}
      <div className="table-scroll"><table className="document-table admin-office-table"><thead><tr><th>Nombre completo</th><th>Nombre de usuario</th><th>Función organizacional</th><th>Estado de la cuenta</th><th>Acciones</th></tr></thead>
        <tbody>{data.members.filter(member => matches([member.id, member.name], memberSearch)).map(member => <tr key={member.id}>
          <td>{member.name}</td><td>{member.id}</td><td>{memberRole(member.id)}</td><td>{member.enabled === null ? 'Sin información' : member.enabled ? 'Activa' : 'Deshabilitada'}</td>
          <td><button type="button" className="admin-office-icon admin-office-icon--danger" aria-label={'Retirar participante ' + member.id} title="Retirar participante" onClick={() => onRemove(member)}><Icon name="trash" /></button></td>
        </tr>)}</tbody></table></div>
      {!data.members.length && <p>La oficina no tiene integrantes directos.</p>}
    </>}
    {directorDialog && <DirectorAssignmentDialog office={office} offices={offices} currentId={office.directorOficina || ''} currentName={directorName(office)}
      search={directorSearch} setSearch={setDirectorSearch} candidates={directorCandidates} choice={directorChoice}
      setChoice={setDirectorChoice} saving={saving} loading={directorLoading} onSearch={findDirectorCandidates} onSubmit={saveDirector} onCancel={() => setDirectorDialog(false)} />}
  </section>
}

function DirectorAssignmentDialog({ office, offices, currentId, currentName, search, setSearch, candidates, choice, setChoice, saving, loading, onSearch, onSubmit, onCancel }) {
  const dialog = useRef(null)
  useEffect(() => {
    const element = dialog.current
    element.showModal()
    return () => element.close()
  }, [])
  return <dialog ref={dialog} onCancel={onCancel} className="panel-card admin-general-page__office-form admin-office-dialog" aria-label="Asignar o cambiar Director">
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

function RemovalReview({ office, member, close }) {
  const dialog = useRef(null)
  useEffect(() => {
    const element = dialog.current
    element.showModal()
    return () => element.close()
  }, [])
  const [message, setMessage] = useState('')
  const [loading, setLoading] = useState(false)
  async function verify() {
    setLoading(true)
    try {
      const query = member ? '?' + new URLSearchParams({ userId: member.id }) : ''
      const result = await officeRequest(office.codigoOficina, 'removal-status' + query)
      setMessage(errors[result.reason] || 'La operación requiere verificación adicional.')
    } catch (reason) { setMessage(reason.message) }
    finally { setLoading(false) }
  }
  return <dialog ref={dialog} onCancel={close} className="panel-card admin-general-page__office-form admin-office-dialog" aria-label={member ? 'Revisar retiro de participante' : 'Revisar eliminación de oficina'}>
    <h2>{member ? 'Retirar participante' : 'Eliminar oficina y grupo'}</h2>
    <p>{office.nombreOficina} ({office.siglaOficina}){member && ' · ' + member.name + ' (' + member.id + ')'}</p>
    <p>{member ? 'El retiro afecta la membresía de la oficina y conserva la cuenta, sus documentos y su historial.'
      : 'La eliminación autorizada afecta el grupo institucional. Las cuentas de usuario y el historial se conservan.'}</p>
    {message && <p role="status">{message}</p>}
    <div className="admin-general-page__office-actions"><button type="button" className="button-secondary" onClick={close}>Cerrar</button>
      <button type="button" className="button-primary" disabled={loading} onClick={verify}>{loading ? 'Verificando…' : 'Verificar condiciones'}</button></div>
  </dialog>
}
