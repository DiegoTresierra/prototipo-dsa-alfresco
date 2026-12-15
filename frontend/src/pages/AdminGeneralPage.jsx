import { useCallback, useEffect, useState } from 'react'
import { Sidebar } from '../components/Sidebar'
import { TopBar } from '../components/TopBar'
import { AdminOfficeManagement } from './AdminOfficeManagement'
import { AdminUsersPage } from './AdminUsersPage'
import { AdminGeneralAudit } from './AdminGeneralAudit'
import { apiFetch } from '../api/client'
import { fetchAllAdminGeneralUsers } from '../api/adminGeneralUsers'
import { Icon } from '../components/Icon'
import { adminGeneralOverviewCounts, formatAdminActivityDate, recentAdminActivity } from '../utils/adminGeneralOverview'
import './AdminGeneralPage.css'

const menu = [
  { id: 'inicio', label: 'Inicio', icon: 'home' },
  { id: 'oficinas', label: 'Oficinas', icon: 'archive' },
  { id: 'usuarios', label: 'Usuarios', icon: 'users' },
  { id: 'historial-administrativo', label: 'Historial administrativo', icon: 'inbox' },
  { id: 'ajustes', label: 'Ajustes', icon: 'settings' },
]

const sections = {
  inicio: { title: 'Administración general', description: 'Gestiona el directorio institucional del sistema documental.' },
  oficinas: { title: 'Oficinas' },
  usuarios: { title: 'Usuarios', description: 'Consulta la pertenencia de las cuentas al sistema documental.' },
  'historial-administrativo': { title: 'Historial administrativo', description: 'Consulta la trazabilidad de las operaciones administrativas.' },
  ajustes: { title: 'Ajustes', description: 'Configuración del ámbito de administración general.' },
}

/* eslint-disable react/prop-types */
export function AdminGeneralPage({ session, onLogout }) {
  const [activePanel, setActivePanel] = useState('inicio')
  const [collapsed, setCollapsed] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [capabilities, setCapabilities] = useState(null)
  const [directory, setDirectory] = useState(null)
  const [offices, setOffices] = useState([])
  const [linkPlan, setLinkPlan] = useState([])
  const [linkSelection, setLinkSelection] = useState([])
  const [linkPlanLoading, setLinkPlanLoading] = useState(false)
  const [linkPlanReviewed, setLinkPlanReviewed] = useState(false)
  const [linkingOffices, setLinkingOffices] = useState(false)
  const [auditEvents, setAuditEvents] = useState([])
  const [auditAvailable, setAuditAvailable] = useState(null)
  const [auditActiveOperations, setAuditActiveOperations] = useState([])
  const [auditLoading, setAuditLoading] = useState(false)
  const [auditError, setAuditError] = useState('')
  const [officesAvailable, setOfficesAvailable] = useState(null)
  const [directoryAvailable, setDirectoryAvailable] = useState(null)
  const [openUserCreateOnMount, setOpenUserCreateOnMount] = useState(false)
  const [leaseRecovery, setLeaseRecovery] = useState(null)
  const [recoveringLease, setRecoveringLease] = useState(false)
  const [officeDraft, setOfficeDraft] = useState(null)
  const [editingOffice, setEditingOffice] = useState('')
  const [savingOffice, setSavingOffice] = useState(false)
  const [directorSearch, setDirectorSearch] = useState('')
  const [directorCandidates, setDirectorCandidates] = useState([])
  const [searchingDirectors, setSearchingDirectors] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const loadDirectory = useCallback(async (query = '') => {
    setLoading(true)
    try {
      const params = new URLSearchParams()
      if (query.trim()) params.set('search', query.trim())
      const response = await apiFetch(`/api/admin/general/directory${params.size ? `?${params}` : ''}`, { credentials: 'include' })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error('No se pudo consultar el directorio institucional.')
      setDirectory(body)
      setDirectoryAvailable(body?.source === 'alfresco' && Array.isArray(body.users))
      setError('')
    } catch (reason) {
      setDirectoryAvailable(false)
      setError(reason.message)
    } finally {
      setLoading(false)
    }
  }, [])

  const loadOfficeCatalog = useCallback(async () => {
    let officeResponse
    let auditResponse
    setAuditLoading(true)
    try { [officeResponse, auditResponse] = await Promise.all([
      apiFetch('/api/admin/general/offices', { credentials: 'include' }),
      apiFetch('/api/admin/general/audit', { credentials: 'include' }).catch(() => null),
    ]) } catch (reason) {
      setAuditAvailable(false)
      setAuditError('No se pudo consultar el historial administrativo.')
      setAuditLoading(false)
      setOfficesAvailable(false)
      throw reason
    }
    const [officeBody, auditBody] = await Promise.all([officeResponse.json().catch(() => ({})), auditResponse?.json().catch(() => ({})) || {}])
    setAuditAvailable(auditResponse?.ok === true && Array.isArray(auditBody.events))
    if (auditResponse?.ok && Array.isArray(auditBody.events)) {
      setAuditEvents(auditBody.events)
      setAuditActiveOperations(Array.isArray(auditBody.activeOperations) ? auditBody.activeOperations : [])
      setAuditError('')
    } else {
      setAuditError('No se pudo consultar el historial administrativo.')
    }
    setAuditLoading(false)
    if (!officeResponse.ok) setOfficesAvailable(false)
    if (!officeResponse.ok) throw new Error('No se pudo consultar el catálogo persistido de oficinas.')
    setOffices(Array.isArray(officeBody.offices) ? officeBody.offices : [])
    setOfficesAvailable(officeResponse.ok && Array.isArray(officeBody.offices))
  }, [])

  async function loadExistingOfficeLinkPlan() {
    if (linkPlanLoading) return
    setLinkPlanLoading(true)
    setError('')
    try {
      const response = await apiFetch('/api/admin/general/offices/link-plan', { credentials: 'include' })
      const body = await response.json().catch(() => ({}))
      if (!response.ok || !Array.isArray(body.plan)) throw new Error(body.error || 'No se pudo consultar la incorporación de oficinas existentes.')
      setLinkPlan(body.plan)
      setLinkSelection(body.plan.filter(item => item.status === 'READY').map(item => item.code))
      setLinkPlanReviewed(true)
    } catch (reason) { setLinkPlanReviewed(false); setError(reason.message) }
    finally { setLinkPlanLoading(false) }
  }

  async function linkExistingOffices() {
    if (!linkSelection.length || linkingOffices) return
    setLinkingOffices(true)
    try {
      const response = await apiFetch('/api/admin/general/offices/link-existing', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json', 'x-csrf-token': session.csrfToken || '' },
        body: JSON.stringify({ codes: linkSelection }),
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(body.error || 'No se pudieron vincular las oficinas existentes.')
      setError(''); setLinkPlan([]); setLinkSelection([]); setLinkPlanReviewed(false)
      await Promise.all([loadOfficeCatalog(), loadDirectory()])
    } catch (reason) { setError(reason.message) }
    finally { setLinkingOffices(false) }
  }

  function navigateToPanel(panel) {
    setActivePanel(panel)
    if (panel === 'ajustes' && !linkPlanReviewed && !linkPlanLoading) void loadExistingOfficeLinkPlan()
  }

  async function recoverAdminLease() {
    if (recoveringLease) return
    setRecoveringLease(true)
    setError('')
    try {
      const response = await apiFetch('/api/admin/general/pilot/recover-lease', {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': session.csrfToken || '' },
        body: JSON.stringify({}),
      })
      const body = await response.json().catch(() => ({}))
      if (body.assessment) setLeaseRecovery(body.assessment)
      if (!response.ok) {
        const messages = {
          ADMIN_GENERAL_LEGACY_RECOVERY_REQUIRES_REVIEW: 'La auditoría contiene operaciones sin cierre verificable. Revisa el detalle antes de recuperar el lease.',
          ADMIN_GENERAL_PILOT_LEASE_UNAVAILABLE: 'El lease no se pudo adquirir; puede existir otro escritor activo o no ser verificable.',
          ADMIN_GENERAL_PILOT_CONFIGURATION_UNAVAILABLE: 'La configuración administrativa no cumple los controles de escritura.',
        }
        throw new Error(messages[body.error] || 'No se pudo verificar o recuperar el lease administrativo.')
      }
      setCapabilities({ role: 'admin-general', capabilities: body.capabilities })
    } catch (reason) { setError(reason.message) }
    finally { setRecoveringLease(false) }
  }

  useEffect(() => {
    let active = true
    apiFetch('/api/admin/general/capabilities', { credentials: 'include' })
      .then(async response => {
        const body = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error('No se pudo verificar la autorización administrativa.')
        if (active) {
          setCapabilities(body)
          if (body.capabilities?.officesRead) {
            await Promise.all([loadDirectory(), loadOfficeCatalog()])
          } else {
            setDirectoryAvailable(false)
            setOfficesAvailable(false)
            setAuditAvailable(false)
          }
        }
      })
      .catch(reason => { if (active) {
        setError(reason.message)
        setDirectoryAvailable(value => value ?? false)
        setOfficesAvailable(value => value ?? false)
        setAuditAvailable(value => value ?? false)
      } })
    return () => { active = false }
  }, [loadDirectory, loadOfficeCatalog])

  async function saveOffice(event) {
    event.preventDefault()
    if (!officeDraft || savingOffice) return
    setSavingOffice(true)
    setError('')
    try {
      const isEditing = Boolean(editingOffice)
      const response = await apiFetch(isEditing ? `/api/admin/general/offices/${encodeURIComponent(editingOffice)}` : '/api/admin/general/offices', {
        method: isEditing ? 'PUT' : 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': session.csrfToken || '' },
        body: JSON.stringify(officeDraft),
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) {
        const messages = {
          ADMIN_GENERAL_GROUP_OWNERSHIP_UNVERIFIED: 'No se pudo verificar el origen del grupo. Revisa la auditoría antes de continuar.',
          ADMIN_GENERAL_ALFRESCO_UNAVAILABLE: 'Se interrumpió la comunicación con Alfresco. Para recuperar el alta, vuelve a guardar desde este formulario con los mismos datos.',
          ADMIN_GENERAL_GROUP_NOT_EMPTY: 'El grupo creado contiene miembros. Revisa la auditoría antes de continuar.',
          ADMIN_GENERAL_GROUP_NOT_APPROVED_FOR_LINKING: 'El grupo institucional existe, pero su vinculación con esta oficina requiere autorización.',
          ADMIN_GENERAL_OFFICE_ACRONYM_INVALID: 'Usa hasta 16 letras y números, empezando por una letra.',
          ADMIN_GENERAL_OFFICE_DIRECTOR_REQUIRED: 'Selecciona un Director responsable antes de guardar.',
          ADMIN_GENERAL_DIRECTOR_INVALID: 'La cuenta seleccionada no está activa o no es elegible para Dirección.',
          ADMIN_GENERAL_DIRECTOR_ALREADY_ASSIGNED: 'La cuenta ya tiene una designación o pertenencia incompatible en otra oficina.',
          ADMIN_GENERAL_DIRECTOR_RESPONSIBILITIES: 'La cuenta mantiene encargos documentales o asignaciones jerárquicas pendientes.',
          ADMIN_GENERAL_DIRECTOR_RESPONSIBILITIES_UNAVAILABLE: 'No se pudo verificar el inventario de responsabilidades; no se guardó la oficina.',
          ADMIN_GENERAL_DIRECTOR_GROUP_UPDATE_FORBIDDEN: 'Alfresco no permite administrar el grupo funcional Dirección.',
        }
        throw new Error(messages[body.error] || body.error || 'No se pudo guardar la oficina.')
      }
      setOfficeDraft(null); setEditingOffice(''); setError('')
      await Promise.all([loadOfficeCatalog(), loadDirectory()])
    } catch (reason) { setError(reason.message) }
    finally { setSavingOffice(false) }
  }

  async function searchDirectors(searchValue = directorSearch) {
    const search = searchValue.trim()
    if ((search && search.length < 2) || searchingDirectors) return
    setSearchingDirectors(true)
    setError('')
    setDirectorCandidates([])
    try { setDirectorCandidates(await fetchAllAdminGeneralUsers(search)) }
    catch (reason) { setError(reason.message) }
    finally { setSearchingDirectors(false) }
  }
  function directorBlockReason(person, officeCode = '') {
    const assigned = offices.find(item => item.directorOficina === person.id && item.codigoOficina.toUpperCase() !== officeCode.toUpperCase())
    if (assigned) return `Ya dirige ${assigned.nombreOficina || assigned.codigoOficina}`
    if (person.status !== 'enabled') return 'Cuenta inactiva o sin estado verificable'
    if (person.role && person.role !== 'direccion') return 'Tiene otra función documental asignada'
    const otherOffice = person.offices?.find(item => item.code.toUpperCase() !== officeCode.toUpperCase())
    if (person.role === 'direccion' && otherOffice) return `Ya ejerce Dirección en ${otherOffice.name}`
    return ''
  }

  function beginOfficeCreation() {
    if (!capabilities?.capabilities?.officeCreate) return
    setActivePanel('oficinas')
    setEditingOffice('')
    setDirectorSearch('')
    setDirectorCandidates([])
    setOfficeDraft({ siglaOficina: '', nombreOficina: '', descripcionOficina: '', directorOficina: '', operationId: crypto.randomUUID() })
    void searchDirectors('')
  }

  function beginUserCreation() {
    if (!(capabilities?.capabilities?.pilotLeaseReady && capabilities?.capabilities?.auditAppendAllowed)) return
    setOpenUserCreateOnMount(true)
    setActivePanel('usuarios')
  }

  const overview = adminGeneralOverviewCounts({ offices, officesAvailable, directory, directoryAvailable })
  const recentActivity = recentAdminActivity(auditEvents, offices, directory?.users || [])
  const userName = session.user?.name?.trim() || 'Administrador general'
  const metrics = [
    { id: 'offices', label: 'Oficinas registradas', value: overview.registeredOffices, icon: 'archive' },
    { id: 'users', label: 'Usuarios registrados', value: overview.registeredUsers, icon: 'users' },
    { id: 'active-offices', label: 'Oficinas activas', value: overview.activeOffices, icon: 'home' },
    { id: 'unassigned-offices', label: 'Oficinas sin Director', value: overview.officesWithoutDirector, icon: 'user' },
  ]

  const generatedCode = officeDraft?.siglaOficina.trim().toUpperCase() || ''
  const section = sections[activePanel] || sections.inicio
  const user = {
    acronym: 'ADM', office: 'Administración general', name: session.user?.name || 'Administrador general',
    position: 'Administrador general', userId: session.alfresco?.id || '',
  }

  return <div className="app-shell">
    <Sidebar activePanel={activePanel} collapsed={collapsed} isOpen={sidebarOpen} items={menu} office={user}
      roleLabel="Administrador general" onNavigate={navigateToPanel} onClose={() => setSidebarOpen(false)}
      onToggleCollapse={() => setCollapsed(value => !value)} onLogout={onLogout} />
    <div className="app-content">
      <TopBar officeName="Administración general" onMenuClick={() => setSidebarOpen(true)} notifications={[]}
        notificationLoading={false} notificationError="" onNotificationRefresh={() => {}}
        onViewNotification={() => {}} onViewAllNotifications={() => {}} pendingNotificationMessage="" />
      <main className="main-content">
        <section className="panel-page admin-general-page" aria-label={section.title}>
          <p className="breadcrumb">Administrador general</p>
          {activePanel === 'oficinas'
            ? <div className="admin-general-offices__heading"><h1>{section.title}</h1><button className="button-primary"
              disabled={!capabilities?.capabilities?.officeCreate} onClick={beginOfficeCreation} type="button"
              title={!capabilities?.capabilities?.officeCreate ? 'No disponible' : undefined}>Crear oficina</button></div>
            : <><h1>{section.title}</h1>{section.description && activePanel !== 'inicio' && <p className="panel-page__intro">{section.description}</p>}</>}
          {error && <p className="form-message form-message--error" role="alert">{error}</p>}
          {!error && !capabilities && <p className="form-message" role="status">Verificando autorización…</p>}
          {activePanel === 'inicio' && <div className="admin-general-home">
            <p className="admin-general-home__greeting">Hola, {userName}</p>
            <section aria-label="Resumen institucional" className="admin-general-home__metrics">
              {metrics.map(metric => <article className="admin-general-home__metric" key={metric.id}>
                <span className="admin-general-home__metric-icon"><Icon name={metric.icon} size={19} /></span>
                <span className="admin-general-home__metric-label">{metric.label}</span>
                <strong>{metric.value === null ? 'No disponible' : metric.value.toLocaleString('es-PE')}</strong>
              </article>)}
            </section>
            <section aria-labelledby="admin-general-quick-title" className="admin-general-home__section">
              <h2 id="admin-general-quick-title">Accesos rápidos</h2>
              <div className="admin-general-home__quick-links">
                <button className="admin-general-home__quick-link" disabled={!capabilities?.capabilities?.officeCreate} onClick={beginOfficeCreation} type="button">
                  <Icon name="archive" size={19} /><span>Crear oficina</span>
                </button>
                <button className="admin-general-home__quick-link" disabled={!(capabilities?.capabilities?.pilotLeaseReady && capabilities?.capabilities?.auditAppendAllowed)} onClick={beginUserCreation} type="button">
                  <Icon name="users" size={19} /><span>Crear usuario</span>
                </button>
                <button className="admin-general-home__quick-link" onClick={() => setActivePanel('historial-administrativo')} type="button">
                  <Icon name="inbox" size={19} /><span>Ver historial</span>
                </button>
              </div>
            </section>
            <section aria-labelledby="admin-general-recent-title" className="admin-general-home__section">
              <h2 id="admin-general-recent-title">Actividad administrativa reciente</h2>
              {auditAvailable === false ? <p className="admin-general-home__empty">No disponible</p>
                : auditAvailable === null ? <p className="admin-general-home__empty" role="status">Consultando actividad…</p>
                  : recentActivity.length === 0 ? <p className="admin-general-home__empty">No hay actividades recientes</p>
                    : <ul className="admin-general-home__activity">
                      {recentActivity.map(activity => <li key={activity.id}>
                        <span><strong>{activity.operation}</strong>{activity.related && <small>{activity.related}</small>}</span>
                        <span className="admin-general-home__activity-meta">{formatAdminActivityDate(activity.timestamp)}<small>{activity.result}</small></span>
                      </li>)}
                    </ul>}
            </section>
          </div>}
          {activePanel === 'ajustes' && capabilities && <section aria-labelledby="admin-general-maintenance-title" className="admin-general-settings">
            <h2 id="admin-general-maintenance-title">Mantenimiento del sistema</h2>
            <div className="admin-general-settings__status">
              <p><span>Conexión con Alfresco</span><strong>Verificada</strong></p>
              <p><span>Permiso para crear oficinas</span><strong>{capabilities.capabilities?.officeContainerCreateAllowed ? 'Permitido' : 'No permitido'}</strong></p>
              <p><span>Permiso para registrar auditoría</span><strong>{capabilities.capabilities?.auditAppendAllowed ? 'Permitido' : 'No permitido'}</strong></p>
              <p><span>Exclusividad administrativa</span><strong>{capabilities.capabilities?.pilotLeaseReady ? 'Lease adquirido' : 'Lease no adquirido'}</strong></p>
              <p><span>Lecturas administrativas</span><strong>{['officesRead', 'usersRead', 'auditRead'].filter(key => capabilities.capabilities?.[key]).length} de 3 disponibles</strong></p>
            </div>
            {!capabilities.capabilities?.pilotLeaseReady && <button className="button-secondary" disabled={recoveringLease}
              onClick={recoverAdminLease} type="button">{recoveringLease ? 'Revisando auditoría…' : 'Verificar auditoría y recuperar lease'}</button>}
            {leaseRecovery && <div className="admin-general-page__lease-assessment" role="status">
              <p>Lease anterior: {leaseRecovery.ownerState === 'STALE' ? 'propietario terminado' : leaseRecovery.ownerState === 'MISSING' ? 'no existía' : 'estado sin verificar'}.</p>
              <p>Auditoría consultada: {leaseRecovery.auditEventCount} eventos; {leaseRecovery.unlinkedHistoricalEventCount} eventos históricos sin identificador de operación.</p>
              <p>Operaciones abiertas: {leaseRecovery.pendingOperationCount}; registros ambiguos: {leaseRecovery.ambiguousOperationCount}.</p>
              {leaseRecovery.pendingOperations?.map(operation => <p key={operation.operationId}>
                {operation.action || 'Operación'} · {operation.officeCode || 'sin oficina'} · {operation.status} · {operation.phases.join(', ')} · oficina: {operation.resourceState} · grupo: {operation.groupState} · usuario: {operation.userState} · membresía: {operation.membershipState}
              </p>)}
              {leaseRecovery.safeToRecover && capabilities.capabilities?.pilotLeaseReady && <p>Auditoría sin operaciones abiertas; lease administrativo adquirido.</p>}
            </div>}
            <section className="admin-general-settings__office-linking" aria-labelledby="admin-general-office-linking-title">
              <div><h3 id="admin-general-office-linking-title">Incorporación de oficinas existentes</h3>
                <p>Consulta qué oficinas existentes pueden incorporarse al catálogo institucional.</p></div>
              <button className="button-secondary" disabled={linkPlanLoading || linkingOffices} onClick={loadExistingOfficeLinkPlan} type="button">
                {linkPlanLoading ? 'Consultando…' : linkPlanReviewed ? 'Actualizar consulta' : 'Consultar estado'}
              </button>
              {linkPlanReviewed && <div className="admin-general-settings__office-plan" aria-live="polite">
                {linkPlan.map(item => {
                  const status = { ALREADY_LINKED: 'Ya incorporada', READY: 'Disponible para incorporar', CONFLICT: 'Requiere revisión', BLOCKED: 'No disponible' }[item.status] || 'Estado no disponible'
                  return <label className="admin-general-settings__office-option" key={item.code}>
                    <input checked={linkSelection.includes(item.code)} disabled={item.status !== 'READY' || !capabilities.capabilities?.linkExistingOffices || linkingOffices}
                      onChange={event => setLinkSelection(current => event.target.checked ? [...current, item.code] : current.filter(code => code !== item.code))} type="checkbox" />
                    <span><strong>{item.name}</strong><small>{status}</small></span>
                  </label>
                })}
                {linkPlan.length > 0 && <button className="button-primary" disabled={!capabilities.capabilities?.linkExistingOffices || !linkSelection.length || linkingOffices}
                  onClick={linkExistingOffices} type="button">{linkingOffices ? 'Incorporando…' : 'Incorporar selección'}</button>}
              </div>}
            </section>
          </section>}
          {loading && <p role="status">Consultando el directorio de Alfresco…</p>}
          {activePanel === 'oficinas' && capabilities && <div className="admin-general-page__offices">
            {officeDraft && !editingOffice && activePanel === 'oficinas' && <form className="panel-card admin-general-page__office-form" onSubmit={saveOffice}>
              <h2>{editingOffice ? 'Editar oficina' : 'Registrar oficina'}</h2>
              <div className="admin-general-page__office-fields">
                <label className="form-field"><span>Nombre de la oficina</span>
                  <input required maxLength={160} value={officeDraft.nombreOficina} onChange={event => setOfficeDraft(value => ({ ...value, nombreOficina: event.target.value }))} />
                </label>
                <label className="form-field"><span>Sigla</span>
                  <input required readOnly={Boolean(editingOffice)} maxLength={16} pattern="[A-Za-z][A-Za-z0-9]{0,15}" value={officeDraft.siglaOficina} onChange={event => setOfficeDraft(value => ({ ...value, siglaOficina: event.target.value.toUpperCase() }))} />
                </label>
                {!editingOffice && <div className="form-field form-field--full"><span>Director responsable *</span>
                  <div className="admin-general-page__office-toolbar">
                    <input aria-label="Buscar Director por nombre o usuario" type="search" value={directorSearch} onChange={event => setDirectorSearch(event.target.value)} onKeyDown={event => {
                      if (event.key === 'Enter') { event.preventDefault(); void searchDirectors(directorSearch) }
                    }} placeholder="Nombres, apellidos o usuario" />
                    <button className="button-secondary" type="button" onClick={() => void searchDirectors(directorSearch)} disabled={searchingDirectors || Boolean(directorSearch.trim() && directorSearch.trim().length < 2)}>{searchingDirectors ? 'Buscando…' : 'Buscar'}</button>
                  </div>
                  <select required disabled={searchingDirectors} aria-label="Director responsable" aria-describedby="office-director-candidate-status" value={officeDraft.directorOficina || ''} onChange={event => setOfficeDraft(value => ({ ...value, directorOficina: event.target.value }))}>
                    <option value="">Selecciona un usuario institucional</option>
                    {directorCandidates.map(person => {
                      const blocked = directorBlockReason(person)
                      return <option key={person.id} value={person.id} disabled={Boolean(blocked)}>{person.name} · {person.id}{blocked ? ` · ${blocked}` : ''}</option>
                    })}
                  </select>
                  <small id="office-director-candidate-status" role="status">{searchingDirectors ? 'Consultando usuarios de Alfresco…'
                    : directorCandidates.length ? `${directorCandidates.length} usuario(s) en esta página. Las opciones no elegibles aparecen deshabilitadas.`
                      : 'No hay usuarios en esta página del directorio.'}</small>
                </div>}
                <label className="form-field form-field--full"><span>Descripción y funciones</span>
                  <textarea maxLength={2000} value={officeDraft.descripcionOficina} onChange={event => setOfficeDraft(value => ({ ...value, descripcionOficina: event.target.value }))} />
                </label>
                <label className="form-field admin-general-page__office-field--technical"><span>Código institucional{!editingOffice && ' (automático)'}</span>
                  <input readOnly value={editingOffice ? officeDraft.codigoOficina : generatedCode} />
                </label>
                <label className="form-field admin-general-page__office-field--technical"><span>Grupo institucional{!editingOffice && ' (automático)'}</span>
                  <input readOnly value={editingOffice ? officeDraft.grupoOficina : generatedCode && 'GROUP_GD_' + generatedCode} />
                </label>
              </div>
              {!editingOffice && <p className="admin-general-page__detail">La oficina se activará al verificar el grupo, las carpetas y sus permisos.</p>}
              <div className="admin-general-page__office-actions"><button className="button-secondary" onClick={() => { setOfficeDraft(null); setEditingOffice(''); setDirectorCandidates([]) }} type="button">Cancelar</button><button className="button-primary" disabled={!(editingOffice ? capabilities?.capabilities?.officeEdit : capabilities?.capabilities?.officeCreate) || savingOffice || !editingOffice && !officeDraft.directorOficina} type="submit">{savingOffice ? 'Guardando…' : 'Guardar oficina'}</button></div>
            </form>}
            <AdminOfficeManagement offices={offices} directory={directory?.offices || []} csrfToken={session.csrfToken}
              canEdit={capabilities?.capabilities?.officeEdit} canDirectorAssign={capabilities?.capabilities?.directorAssign}
              canRetire={capabilities?.capabilities?.officeRetire} onEdit={office => {
                setEditingOffice(office.id)
                setOfficeDraft({ ...Object.fromEntries(['codigoOficina', 'siglaOficina', 'nombreOficina', 'descripcionOficina', 'grupoOficina', 'oficinaActiva'].map(key => [key, office[key] ?? ''])), operationId: crypto.randomUUID() })
              }} onMembershipSaved={async () => { await Promise.all([loadOfficeCatalog(), loadDirectory()]) }}
              officeDraft={officeDraft} editingOffice={editingOffice} onOfficeDraftChange={setOfficeDraft} onSaveOffice={saveOffice}
              onCancelOfficeEdit={() => { setOfficeDraft(null); setEditingOffice(''); setError('') }} savingOffice={savingOffice}
              officeSaveError={editingOffice ? error : ''} />
          </div>}
          {activePanel === 'usuarios' && capabilities && <AdminUsersPage institutionalAccounts={capabilities.capabilities?.institutionalAccounts} csrfToken={session.csrfToken}
            canCreate={capabilities.capabilities?.pilotLeaseReady && capabilities.capabilities?.auditAppendAllowed}
            onAuditRefresh={loadOfficeCatalog} openCreateOnMount={openUserCreateOnMount}
            onOpenCreateHandled={() => setOpenUserCreateOnMount(false)} />}
          {activePanel === 'historial-administrativo' && capabilities && <AdminGeneralAudit activeOperations={auditActiveOperations}
            available={auditAvailable === true} error={auditError} events={auditEvents} loading={auditLoading}
            offices={offices} users={directory?.users || []} />}
          {activePanel === 'ajustes' && capabilities && <p className="admin-general-page__detail">Los ajustes no modifican las capacidades de Dirección, Jefatura ni Especialista.</p>}
        </section>
      </main>
    </div>
  </div>
}
