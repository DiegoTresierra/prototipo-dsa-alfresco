import { createPortal } from 'react-dom'
import './AdminUsersPage.css'
import { useEffect, useRef, useState } from 'react'
import { Icon } from '../components/Icon'
import { apiFetch } from '../api/client'

const usersPath = '/api/admin/general/users'
const origins = { local: 'Usuario local', institutional: 'Usuario institucional', unknown: 'Origen no identificado' }
const statuses = { enabled: 'Activo', disabled: 'Inactivo', unknown: 'Sin información' }
const messages = {
  ADMIN_GENERAL_OPERATION_PENDING: 'Hay una operación pendiente. Revisa Ajustes y el historial antes de continuar.',
  ADMIN_GENERAL_PASSWORD_POLICY: 'Revisa la longitud de la contraseña y evita usar el identificador o el correo de la cuenta.',
  ADMIN_GENERAL_PASSWORD_MISMATCH: 'Las contraseñas deben coincidir.',
  ADMIN_GENERAL_USERNAME_INVALID: 'Usa letras, números, puntos, guiones o guiones bajos. El identificador debe empezar con una letra o un número.',
  ADMIN_GENERAL_PERSON_NAME_INVALID: 'Revisa los nombres y apellidos.',
  ADMIN_GENERAL_EMAIL_INVALID: 'Ingresa un correo electrónico válido.',
  ADMIN_GENERAL_USER_DUPLICATE: 'Existe una cuenta que coincide con el identificador o el correo verificado. Revisa el directorio.',
  ADMIN_GENERAL_USER_CREATION_PENDING: 'Ya hay un alta en curso para este identificador.',
  ADMIN_GENERAL_GROUP_OWNERSHIP_UNVERIFIED: 'La oficina seleccionada ya no admite incorporaciones desde Administración.',
  ADMIN_GENERAL_ALFRESCO_ACCOUNT_REJECTED: 'Alfresco rechazó el alta. Revisa los datos y la política de contraseña del repositorio.',
  ADMIN_GENERAL_ALFRESCO_FORBIDDEN: 'La sesión no tiene permiso efectivo para crear la cuenta en Alfresco.',
  ADMIN_GENERAL_USER_OUTCOME_UNKNOWN: 'Alfresco no confirmó el resultado. Revisa el directorio o reintenta desde este formulario con los mismos datos.',
  ADMIN_GENERAL_USERS_GROUP_REQUIRED: 'Falta configurar el grupo general de usuarios documentales.',
  ADMIN_GENERAL_USERS_GROUP_NOT_FOUND: 'No se encontró el grupo Usuarios de Gestión Documental UAC en Alfresco.',
  ADMIN_GENERAL_USERS_GROUP_INVALID: 'El identificador del grupo general no coincide con el grupo institucional esperado.',
  ADMIN_GENERAL_USER_NOT_IN_GENERAL_GROUP: 'El usuario no pertenece al grupo Usuarios de Gestión Documental UAC.',
  ADMIN_GENERAL_GENERAL_GROUP_MEMBERSHIP_PENDING: 'La cuenta fue creada, pero su incorporación al grupo general quedó pendiente. Reintenta la operación; no se creará otra cuenta.',
}
const initialFilters = { search: '', office: '', origin: '', status: '' }

async function readResponse(response) {
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw Object.assign(new Error(messages[data.error] || 'No se pudo completar la consulta u operación en Alfresco.'), { code: data.error })
  return data
}

/* eslint-disable react/prop-types */
const roles = { direccion: 'Director', 'jefe-unidad': 'Jefe de unidad', especialista: 'Especialista',
  colaborador: 'Colaborador', secretaria: 'Secretaría', director: 'Director' }
const roleName = role => roles[role] || role || 'Sin asignar'

export function UserMaintenance() {
  const [groupStatus, setGroupStatus] = useState(null)
  const [groupStatusError, setGroupStatusError] = useState('')
  useEffect(() => {
    const abort = new AbortController()
    apiFetch(usersPath + '/group-status', { credentials: 'include', signal: abort.signal })
      .then(readResponse).then(result => { if (!abort.signal.aborted) { setGroupStatus(result); setGroupStatusError('') } })
      .catch(reason => { if (!abort.signal.aborted) setGroupStatusError(reason.message) })
    return () => abort.abort()
  }, [])


  return (
    <section className="panel-card" aria-label="Grupo general de usuarios">
      <h2>Usuarios de Gestión Documental UAC</h2>
      {groupStatusError && <p role="alert" className="form-message form-message--error">{groupStatusError}</p>}
      {groupStatus && <>
        <p role="status">{groupStatus.exists
          ? `${groupStatus.group.memberCount} integrante(s): ${groupStatus.group.directMemberCount} directo(s) y ${groupStatus.group.indirectMemberCount} indirecto(s).`
          : 'El grupo general aún no está disponible en Alfresco. Las asignaciones y altas permanecen bloqueadas.'}</p>
        {groupStatus.pendingRegularization.length > 0 && <>
          <p>{groupStatus.pendingRegularization.length} cuenta(s) identificada(s) fuera del grupo general. No se modificaron sus membresías.</p>
          <ul>{groupStatus.pendingRegularization.map(user => <li key={user.id}>{user.name} ({user.id}){user.missingAccount ? ' · cuenta no encontrada' : ''}</li>)}</ul>
        </>}
        {!groupStatus.pendingRegularization.length && groupStatus.regularizationSourcesComplete && <p>No se detectaron cuentas pendientes de regularización en las fuentes consultadas.</p>}
        {!groupStatus.regularizationSourcesComplete && <p role="status">La lectura de asignaciones jerárquicas no está disponible; la relación de regularización podría estar incompleta.</p>}
      </>}
    </section>
  )
}

function UserDetail({ user, close }) {
  const dialog = useRef(null)
  useEffect(() => {
    const element = dialog.current
    const opener = document.activeElement
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    element.showModal()
    element.querySelector('button').focus()
    return () => { element.close(); document.body.style.overflow = overflow; opener?.focus() }
  }, [])
  const details = [['Nombre completo', user.name], ['Nombre de usuario', user.id], ['Correo electrónico', user.email],
    ['Estado', statuses[user.status]], ['Origen', origins[user.origin]]]
  if (user.registeredAt && Number.isFinite(Date.parse(user.registeredAt))) {
    details.push(['Fecha de registro', new Date(user.registeredAt).toLocaleDateString('es-PE')])
  }
  return createPortal(<dialog ref={dialog} className="admin-user-detail" aria-labelledby="user-detail-title"
    onCancel={event => { event.preventDefault(); close() }}>
    <header><h2 id="user-detail-title">Detalle del usuario</h2><button type="button" onClick={close} aria-label="Cerrar detalle">×</button></header>
    <section><h3>Información general</h3>
      <dl>{details.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || 'No disponible'}</dd></div>)}</dl>
    </section>
    <section><h3>Información organizacional</h3>
      {user.organizationAvailable === false && <p>No se pudo consultar la información organizacional.</p>}
      {user.organizationAvailable !== false && !user.offices.length && <p>El usuario todavía no pertenece a una oficina</p>}
      {user.offices.length > 0 && !user.hierarchyAvailable && <p>No se pudieron consultar las asignaciones de unidad.</p>}
      {user.relations?.map((row, index) => <article key={row.code + index}>
        <strong>{row.name}</strong>
        <span>{row.role ? roleName(row.role) : user.hierarchyAvailable ? 'Pendiente de asignación organizacional' : 'Consulta no disponible'}</span>
        {row.unit && <span>{row.unit}</span>}{row.status && <span>{row.status === 'ACTIVA' ? 'Activa' : row.status}</span>}
      </article>)}
    </section>
    <section><h3>Pertenencia al sistema</h3>
      <p>{['direct', 'indirect'].includes(user.groupMembership) ? 'Usuarios de Gestión Documental UAC' : 'Consulta no disponible'}</p>
    </section>
    <footer><button type="button" className="button-primary" onClick={close}>Cerrar</button></footer>
  </dialog>, document.body)
}

export function AdminUsersTable({ users }) {
  const [selected, setSelected] = useState(null)
  const current = users.find(user => user.id === selected)
  return <><div className="table-scroll"><table className="document-table admin-office-table admin-users-table">
    <thead><tr><th>Nombre del usuario</th><th>Nombre de usuario</th><th>Oficina</th><th>Función organizacional</th><th>Origen</th><th>Estado</th><th>Acciones</th></tr></thead>
    <tbody>
      {users.map(user => <tr key={user.id}>
        <td>{user.name}</td><td>{user.id}</td>
        <td>{user.organizationAvailable === false ? "No disponible" : user.offices.map(office => office.name).join(', ') || 'Sin oficina asignada'}</td>
        <td>{user.organizationAvailable === false ? "No disponible" : [...new Set((user.relations || []).map(row => row.role ? roleName(row.role) :
          user.hierarchyAvailable ? 'Sin asignar' : 'No disponible'))].join(', ') || 'Sin asignar'}</td>
        <td>{origins[user.origin]}</td><td><span className={'admin-user-status ' + user.status}>{statuses[user.status]}</span></td>
        <td><button type="button" className="admin-office-icon" title="Ver detalle" aria-label={'Ver detalle de ' + user.name}
          onClick={() => setSelected(user.id)}><Icon name="eye" /></button></td>
      </tr>)}
      {!users.length && <tr><td colSpan={7}>No hay usuarios que coincidan con los filtros.</td></tr>}
    </tbody>
  </table></div>{current && <UserDetail user={current} close={() => setSelected(null)} />}</>
}

export function AdminUsersPage({ minimum = 12, csrfToken, canCreate, onAuditRefresh, openCreateOnMount = false, onOpenCreateHandled }) {
  const [search, setSearch] = useState('')
  const [filters, setFilters] = useState(initialFilters)
  const [pages, setPages] = useState([0])
  const [data, setData] = useState({ users: [], offices: [], next: null })
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [revision, setRevision] = useState(0)
  const skip = pages.at(-1)

  useEffect(() => {
    const abort = new AbortController()
    const params = new URLSearchParams({ skip: String(skip) })
    for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value)
    const timer = setTimeout(() => {
      apiFetch(usersPath + '?' + params, { credentials: 'include', signal: abort.signal, cache: 'no-store' })
        .then(readResponse).then(result => {
          if (abort.signal.aborted) return
          if (!Array.isArray(result.users) || !Array.isArray(result.offices) ||
              !Number.isInteger(result.counts?.total) || (result.organizationAvailable !== false && result.counts.assigned + result.counts.unassigned !== result.counts.total)) {
            throw new Error('Consulta no disponible.')
          }
          setData(result)
        })
        .catch(reason => { if (!abort.signal.aborted) setError(reason.message) })
        .finally(() => { if (!abort.signal.aborted) setLoading(false) })
    }, filters.search ? 300 : 0)
    return () => { clearTimeout(timer); abort.abort() }
  }, [filters, skip, revision])

  useEffect(() => {
    if (!openCreateOnMount) return
    if (canCreate) { setCreating(true); setNotice('') }
    onOpenCreateHandled?.()
  }, [canCreate, onOpenCreateHandled, openCreateOnMount])

  function applyFilter(key, value) {
    setLoading(true); setError(''); setPages([0]); setFilters(previous => ({ ...previous, [key]: value }))
  }

  function refreshAfterCreate(result) {
    if (result.result === 'MEMBRESIA_GENERAL_PENDIENTE') {
      setRevision(value => value + 1)
      void onAuditRefresh?.().catch(() => {})
      return
    }
    setError(''); setLoading(true); setPages([0]); setSearch(result.user.id)
    setFilters({ ...initialFilters, search: result.user.id }); setRevision(value => value + 1)
    if (result.result === 'COMPLETADA') {
      setNotice(result.office ? 'Cuenta creada e incorporada a la oficina ' + result.office + '.' : 'Cuenta creada sin oficina asignada.')
      setCreating(false)
    } else {
      const membershipNotice = {
        PRESENTE: 'La cuenta existe y figura como integrante. Queda pendiente completar la auditoría de la asignación.',
        AUSENTE: 'La cuenta fue creada y quedó sin la oficina seleccionada.',
        NO_VERIFICADA: 'La cuenta fue creada. Alfresco no permitió confirmar si quedó asignada.',
      }
      setNotice(result.result === 'ASIGNACION_PENDIENTE'
        ? membershipNotice[result.membership] : 'La cuenta existe en Alfresco. Queda pendiente finalizar la auditoría.')
    }
    void onAuditRefresh?.().catch(() => {})
  }

  return <section aria-label="Directorio de usuarios" className="admin-users">
    {creating && <LocalUserForm minimum={minimum} canCreate={canCreate} csrfToken={csrfToken} onSaved={refreshAfterCreate} onClose={() => setCreating(false)} />}
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert" className="form-message form-message--error">{error}{' '}
      <button type="button" className="button-secondary" onClick={() => { setLoading(true); setError(''); setRevision(value => value + 1) }}>Reintentar</button></p>}
    <div className="admin-users-metrics">
      {[['total', 'Total de usuarios'], ['assigned', 'Con oficina asignada'], ['unassigned', 'Sin oficina asignada']].map(([key, label]) =>
        <div key={key}><span>{label}</span><strong>{error || (key !== 'total' && data.organizationAvailable === false) ? 'No disponible' : data.counts?.[key] ?? '…'}</strong></div>)}
    </div>
    <div className="admin-users-filters">
      <label className="form-field"><span>Buscar</span>
        <input type="search" placeholder="Buscar por nombre o usuario..." maxLength={120} value={search}
          onChange={event => { setSearch(event.target.value); applyFilter('search', event.target.value.trim()) }} />
      </label>
      <label className="form-field"><span>Oficina</span>
        <select disabled={data.organizationAvailable === false && !filters.office} title={data.organizationAvailable === false ? 'No se pudo consultar el catálogo de oficinas.' : undefined} value={filters.office} onChange={event => applyFilter('office', event.target.value)}>
          <option value="">Todas las oficinas</option><option value="SIN_DEPENDENCIA">Sin oficina asignada</option>
          {data.offices.map(office => <option key={office.code} value={office.code}>{office.name}</option>)}
        </select>
      </label>
      <label className="form-field"><span>Origen</span>
        <select value={filters.origin} onChange={event => applyFilter('origin', event.target.value)}>
          <option value="">Todos</option>{Object.entries(origins).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      <label className="form-field"><span>Estado</span>
        <select value={filters.status} onChange={event => applyFilter('status', event.target.value)}>
          <option value="">Todos</option>{Object.entries(statuses).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
    </div>
    {loading && <p role="status">Consultando el directorio de Alfresco…</p>}
    {!loading && !error && <AdminUsersTable users={data.users} />}
    <div className="admin-general-page__office-actions">
      <span>Página {pages.length}</span>
      <button type="button" className="button-secondary" disabled={loading || pages.length <= 1}
        onClick={() => { setLoading(true); setError(''); setPages(previous => previous.slice(0, -1)) }}>Anterior</button>
      <button type="button" className="button-secondary" disabled={loading || Boolean(error) || data.next === null}
        onClick={() => { setLoading(true); setError(''); setPages(previous => [...previous, data.next]) }}>Siguiente</button>
    </div>
  </section>
}

function PasswordField({ minimum, name, label, onChange, disabled, value }) {
  const [visible, setVisible] = useState(false)
  const action = visible ? 'Ocultar ' : 'Mostrar '
  return <label className="form-field"><span>{label}</span>
    <span className="admin-local-password">
      <input name={name} type={visible ? 'text' : 'password'} autoComplete="new-password" required
        minLength={minimum} maxLength={128} value={value} onChange={onChange} disabled={disabled} />
      <button className="admin-office-icon" type="button" title={action + label.toLowerCase()}
        aria-label={action + label.toLowerCase()} aria-pressed={visible} onClick={() => setVisible(previous => !previous)}><Icon name="eye" /></button>
    </span>
  </label>
}

export function LocalUserForm({ minimum = 12, canCreate = true, csrfToken, onSaved, onClose }) {
  const [officeList, setOfficeList] = useState([])
  const [officeWarning, setOfficeWarning] = useState('')
  const [draft, setDraft] = useState(() => ({
    firstName: '', lastName: '', username: '', email: '', officeCode: '', operationId: crypto.randomUUID(),
  }))
  const [password, setPassword] = useState('')
  const [passwordConfirmation, setPasswordConfirmation] = useState('')
  const [saving, setSaving] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const abort = new AbortController()
    apiFetch(usersPath + '/local/offices', { credentials: 'include', signal: abort.signal })
      .then(readResponse).then(result => { if (!abort.signal.aborted) setOfficeList(result.offices) })
      .catch(() => { if (!abort.signal.aborted) setOfficeWarning('No se pudieron consultar las oficinas autorizadas. Puedes crear la cuenta sin asignarla.') })
    return () => abort.abort()
  }, [])

  function update(key, value) { setDraft(previous => ({ ...previous, [key]: value })) }

  async function save(event) {
    event.preventDefault()
    if (saving || !canCreate) return
    if (!confirmed && password.length < minimum) { setError('La contraseña debe tener al menos ' + minimum + ' caracteres.'); return }
    if (!window.isSecureContext) { setError('Abre la aplicación desde HTTPS o localhost para proteger la contraseña.'); return }
    if (!confirmed && password !== passwordConfirmation) { setError(messages.ADMIN_GENERAL_PASSWORD_MISMATCH); return }
    setSaving(true); setError('')
    try {
      const payload = confirmed ? draft : { ...draft, password, passwordConfirmation }
      const result = await readResponse(await apiFetch(usersPath + '/local', {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken || '' }, body: JSON.stringify(payload),
      }))
      setPassword(''); setPasswordConfirmation(''); setConfirmed(true); onSaved(result)
    } catch (reason) {
      if (reason.code === 'ADMIN_GENERAL_GENERAL_GROUP_MEMBERSHIP_PENDING') {
        setPassword('')
        setPasswordConfirmation('')
        setConfirmed(true)
        onSaved({ result: 'MEMBRESIA_GENERAL_PENDIENTE' })
      }
      setError(reason.message)
    } finally { setSaving(false) }
  }

  return <form className="panel-card admin-general-page__office-form" onSubmit={save}>
    <h2>Crear usuario local</h2>
    {error && <p role="alert" className="form-message form-message--error">{error}</p>}
    {officeWarning && <p role="status">{officeWarning}</p>}
    <div className="admin-general-page__office-fields">
      <label className="form-field"><span>Nombres</span><input required maxLength={100} disabled={saving || confirmed}
        value={draft.firstName} onChange={event => update('firstName', event.target.value)} /></label>
      <label className="form-field"><span>Apellidos</span><input required maxLength={100} disabled={saving || confirmed}
        value={draft.lastName} onChange={event => update('lastName', event.target.value)} /></label>
      <label className="form-field"><span>Nombre de usuario</span><input required maxLength={56} disabled={saving || confirmed}
        autoComplete="off" value={draft.username} onChange={event => update('username', event.target.value)} />
      </label>
      <label className="form-field"><span>Correo electrónico</span><input type="email" required maxLength={254}
        disabled={saving || confirmed} value={draft.email} onChange={event => update('email', event.target.value)} /></label>
      {!confirmed && <>
        <p className="admin-user-password-note">Usa entre {minimum} y 128 caracteres. Alfresco puede exigir una contraseña más larga.</p>
        <PasswordField minimum={minimum} label="Contraseña temporal" name="password" value={password} disabled={saving} onChange={event => setPassword(event.target.value)} />
        <PasswordField minimum={minimum} label="Confirmar contraseña" name="passwordConfirmation" value={passwordConfirmation} disabled={saving} onChange={event => setPasswordConfirmation(event.target.value)} />
      </>}
      <label className="form-field"><span>Oficina (opcional)</span><select value={draft.officeCode} disabled={saving || confirmed}
        onChange={event => update('officeCode', event.target.value)}>
        <option value="">Sin asignar</option>
        {officeList.map(office => <option key={office.code} value={office.code}>{office.name}</option>)}
      </select></label>
    </div>
    <div className="admin-general-page__office-actions">
      <button type="button" className="button-secondary" disabled={saving} onClick={onClose}>{confirmed ? 'Cerrar' : 'Cancelar'}</button>
      <button type="submit" className="button-primary" disabled={saving || !canCreate}>{saving ? 'Guardando…' : confirmed ? 'Reintentar operación pendiente' : 'Crear usuario'}</button>
    </div>
  </form>
}
