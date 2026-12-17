import { useCallback, useEffect, useRef, useState } from 'react'
import { Sidebar } from '../components/Sidebar'
import { TopBar } from '../components/TopBar'
import { AdminOfficeManagement } from './AdminOfficeManagement'
import { AdminUsersPage, UserMaintenance } from './AdminUsersPage'
import { AdminGeneralAudit } from './AdminGeneralAudit'
import { apiFetch } from '../api/client'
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
  usuarios: { title: 'Usuarios' },
  'historial-administrativo': { title: 'Historial administrativo', description: 'Consulta la trazabilidad de las operaciones administrativas.' },
  ajustes: { title: 'Ajustes', description: 'Configuración del ámbito de administración general.' },
}

/* eslint-disable react/prop-types */
const adminWriteMessages = {
  ADMIN_GENERAL_WRITES_DISABLED: 'Las escrituras administrativas están deshabilitadas en el backend.',
  ADMIN_GENERAL_MULTIPLE_WORKERS: 'El backend está configurado con varios procesos. La administración requiere un único escritor.',
  ADMIN_GENERAL_PILOT_CONFIGURATION_UNAVAILABLE: 'El destino, los contenedores o la confirmación de exclusividad no cumplen la configuración requerida.',
  ADMIN_GENERAL_LEASE_PATH_UNAVAILABLE: 'La carpeta del lease local no existe o el backend no puede acceder a ella.',
  ADMIN_GENERAL_WRITER_KEY_REQUIRED: 'Falta configurar la clave del equipo escritor.',
  ADMIN_GENERAL_RESERVATION_REQUIRED: 'Verifica la auditoría en Ajustes para reservar el escritor en Alfresco.',
  ADMIN_GENERAL_RESERVATION_OTHER_HOST: 'Otro equipo conserva la reserva en Alfresco. Se requiere un traspaso controlado.',
  ADMIN_GENERAL_RESERVATION_JOURNAL_MISMATCH: 'La reserva remota corresponde a otro archivo de operaciones. Recupera la ruta configurada antes de continuar.',
  ADMIN_GENERAL_RESERVATION_ACTIVE: 'Otro proceso conserva la reserva del escritor en Alfresco.',
  ADMIN_GENERAL_RESERVATION_BUSY: 'Hay una verificación o adquisición de reserva en curso. Vuelve a comprobarla.',
  ADMIN_GENERAL_RESERVATION_FORBIDDEN: 'La sesión no tiene los permisos requeridos sobre la reserva del escritor en Alfresco.',
  ADMIN_GENERAL_RESERVATION_UNAVAILABLE: 'No se pudo consultar o adquirir la reserva del escritor en Alfresco.',
  ADMIN_GENERAL_RESERVATION_UNVERIFIABLE: 'No se pudo verificar la identidad del propietario de la reserva.',
  ADMIN_GENERAL_RESERVATION_LOST: 'La reserva del escritor cambi?. Las escrituras están bloqueadas.',
  ADMIN_GENERAL_AUDIT_CREATE_FORBIDDEN: 'Alfresco no permite registrar auditoría con esta sesión.',
  ADMIN_GENERAL_LEGACY_RECOVERY_REQUIRES_REVIEW: 'La auditoría contiene operaciones sin cierre verificable. Revisa el detalle antes de recuperar el lease.',
  LEASE_OWNER_ACTIVE: 'El lease local pertenece a un proceso activo.',
  LEASE_OWNER_HOST_MISMATCH: 'El lease local pertenece a otro equipo y requiere revisión.',
  LEASE_OWNER_IDENTITY_UNVERIFIABLE: 'No se pudo verificar el proceso propietario del lease local.',
  ADMIN_GENERAL_LEGACY_OWNER_UNVERIFIABLE: 'No se pudo leer o verificar el propietario del lease local.',
}

const writeBlockMessage = code => adminWriteMessages[code] || 'No se pudo verificar la exclusividad del escritor administrativo.'
const cannotRecoverUntilConfigured = new Set(['ADMIN_GENERAL_WRITES_DISABLED', 'ADMIN_GENERAL_MULTIPLE_WORKERS',
  'ADMIN_GENERAL_PILOT_CONFIGURATION_UNAVAILABLE', 'ADMIN_GENERAL_LEASE_PATH_UNAVAILABLE', 'ADMIN_GENERAL_WRITER_KEY_REQUIRED'])

export function AdminGeneralPage({ session, onLogout }) {
  const [activePanel, setActivePanel] = useState('inicio')
  const [collapsed, setCollapsed] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [capabilities, setCapabilities] = useState(null)
  const [verificationError, setVerificationError] = useState('')
  const [verification, setVerification] = useState(0)
  const [retirementNotice, setRetirementNotice] = useState('')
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
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')



  const directoryRevision = useRef(0)
  const catalogRevision = useRef(0)
  const loadDirectory = useCallback(async (query = '') => {
    const revision = ++directoryRevision.current
    setLoading(true)
    try {
      const params = new URLSearchParams()
      if (query.trim()) params.set('search', query.trim())
      const response = await apiFetch(`/api/admin/general/directory${params.size ? `?${params}` : ''}`, { credentials: 'include' })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) {
        const code = typeof body.error === 'string' && /^[A-Z0-9_]+$/.test(body.error) ? body.error : null
        throw new Error('No se pudo consultar el directorio institucional.' + (code ? ' ' + code : ''))
      }
      if (revision !== directoryRevision.current) return
      setDirectory(body)
      setDirectoryAvailable(body?.source === 'alfresco' && Array.isArray(body.users))
      setError('')
    } catch (reason) {
      if (revision !== directoryRevision.current) return
      setDirectoryAvailable(false)
      setError(reason.message)
    } finally {
      if (revision === directoryRevision.current) setLoading(false)
    }
  }, [])

  const loadOfficeCatalog = useCallback(async () => {
    const revision = ++catalogRevision.current
    let officeResponse
    let auditResponse
    setAuditLoading(true)
    try { [officeResponse, auditResponse] = await Promise.all([
      apiFetch('/api/admin/general/offices', { credentials: 'include' }),
      apiFetch('/api/admin/general/audit', { credentials: 'include' }).catch(() => null),
    ]) } catch (reason) {
      if (revision !== catalogRevision.current) return
      setAuditAvailable(false)
      setAuditError('No se pudo consultar el historial administrativo.')
      setAuditLoading(false)
      setOfficesAvailable(false)
      throw reason
    }
    const [officeBody, auditBody] = await Promise.all([officeResponse.json().catch(() => ({})), auditResponse?.json().catch(() => ({})) || {}])
    if (revision !== catalogRevision.current) return
    setAuditAvailable(auditResponse?.ok === true && Array.isArray(auditBody.events))
    if (auditResponse?.ok && Array.isArray(auditBody.events)) {
      setAuditEvents(auditBody.events)
      setAuditActiveOperations(Array.isArray(auditBody.activeOperations) ? auditBody.activeOperations : [])
      setAuditError('')
    } else {
      setAuditError('No se pudo consultar el historial administrativo.')
    }
    setAuditLoading(false)
    if (!officeResponse.ok) { setOfficesAvailable(false); setOffices([]) }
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

  async function linkExistingOffices(singleCode) {
    const codes = singleCode ? [singleCode] : linkSelection
    if (!codes.length || linkingOffices || !capabilities?.capabilities?.linkExistingOffices) return false
    setLinkingOffices(true)
    try {
      const response = await apiFetch('/api/admin/general/offices/link-existing', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json', 'x-csrf-token': session.csrfToken || '' },
        body: JSON.stringify({ codes }),
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(body.error || 'No se pudieron vincular las oficinas existentes.')
      if (singleCode && !body.offices?.some(item => item.code === singleCode && ['LINKED', 'ALREADY_LINKED'].includes(item.status))) {
        throw new Error('No se pudo confirmar la vinculación. Revisa el historial.')
      }
      setError(''); setLinkPlan([]); setLinkSelection([]); setLinkPlanReviewed(false)
      await Promise.all([loadOfficeCatalog(), loadDirectory()])
      return true
    } catch (reason) {
      if (singleCode) throw reason
      setError(reason.message)
      return false
    }
    finally { setLinkingOffices(false) }
  }

  function navigateToPanel(panel) {
    setActivePanel(panel)
    if (panel === 'ajustes' && !capabilities?.capabilities?.pilotLeaseReady) setVerification(value => value + 1)
    if (panel === 'ajustes' && !linkPlanReviewed && !linkPlanLoading) void loadExistingOfficeLinkPlan()
  }

  async function recoverAdminLease(reconcileRegistration = false) {
    if (recoveringLease) return
    setRecoveringLease(true)
    setError('')
    try {
      const response = await apiFetch('/api/admin/general/pilot/recover-lease', {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': session.csrfToken || '' },
        body: JSON.stringify({ reconcileRegistration: reconcileRegistration === true }),
      })
      const body = await response.json().catch(() => ({}))
      if (body.assessment) setLeaseRecovery(body.assessment)
      if (!response.ok) {
        setVerification(value => value + 1)
        throw new Error(writeBlockMessage(body.error))
      }
      setCapabilities({ role: 'admin-general', capabilities: body.capabilities })
      setVerification(value => value + 1)
    } catch (reason) { setError(reason.message) }
    finally { setRecoveringLease(false) }
  }

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let checking = false
    let retry
    let initialized = false
    let failures = 0
    let previous
    let automaticAttempted = false
    const verify = async () => {
      if (checking || signal.aborted) return
      checking = true
      clearTimeout(retry)
      try {
        const response = await apiFetch('/api/admin/general/capabilities', { signal, credentials: 'include', cache: 'no-store' })
        const body = await response.json().catch(() => ({}))
        if (signal.aborted) return
        if (!response.ok || typeof body.capabilities?.officesRead !== 'boolean') {
          const message = response.status === 401 ? 'La sesión venció. Vuelve a iniciar sesión.' :
            response.status === 403 ? 'La cuenta no tiene autorización administrativa vigente.' :
              'No se pudieron verificar los permisos administrativos. Se volverán a consultar.'
          throw Object.assign(new Error(message), { denied: [401, 403].includes(response.status) })
        }
        let current = body.capabilities
        if (!automaticAttempted && session.csrfToken && !current.pilotLeaseReady && current.auditAppendAllowed &&
            current.writeBlockReason === 'ADMIN_GENERAL_RESERVATION_REQUIRED') {
          automaticAttempted = true
          const recovery = await apiFetch('/api/admin/general/pilot/recover-lease', {
            signal, credentials: 'include', method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-csrf-token': session.csrfToken },
            body: JSON.stringify({ reconcileRegistration: false }),
          })
          const result = await recovery.json().catch(() => ({}))
          if (signal.aborted) return
          if (result.assessment) setLeaseRecovery(result.assessment)
          if (recovery.ok && result.recovered && result.capabilities?.pilotLeaseReady) current = result.capabilities
          else if (result.error) current = { ...current, writeBlockReason: result.error }
        }
        const fingerprint = JSON.stringify(current)
        const refresh = !initialized || previous !== fingerprint || failures > 0
        initialized = true
        failures = 0
        previous = fingerprint
        setCapabilities({ ...body, capabilities: current })
        setVerificationError(!current.pilotLeaseReady ? writeBlockMessage(current.writeBlockReason) :
          !current.auditAppendAllowed ? 'Alfresco no permite registrar auditoría con esta sesión.' :
            !current.officesRead ? 'El catálogo de oficinas no está disponible. Puedes consultar Usuarios.' :
            !current.generalUsersGroupReady ? 'No se pudo verificar el grupo general de usuarios.' : '')
        if (refresh) {
          const results = await Promise.allSettled([loadDirectory(), loadOfficeCatalog()])
          if (results.some(result => result.status === 'rejected')) initialized = false
        }
      } catch (reason) {
        if (signal.aborted) return
        failures++
        setCapabilities(previousState => previousState ? { ...previousState, capabilities: {} } : null)
        setVerificationError(reason.denied ? reason.message : 'No se pudieron comprobar los permisos. Se reintentará automáticamente.')
      } finally {
        checking = false
        if (!signal.aborted) retry = setTimeout(verify, failures || !initialized ? Math.min(30000, 3000 * (failures || 1)) : 60000)
      }
    }
    const onVisible = () => { if (!document.hidden) void verify() }
    void verify()
    window.addEventListener('focus', onVisible)
    window.addEventListener('online', onVisible)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      controller.abort()
      clearTimeout(retry)
      window.removeEventListener('focus', onVisible)
      window.removeEventListener('online', onVisible)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [session.csrfToken, session.alfresco?.id, verification, loadDirectory, loadOfficeCatalog])

  async function officeRetired(office) {
    setOffices(items => items.filter(item => item.id !== office.id))
    setDirectory(current => current ? { ...current, offices: current.offices?.filter(item => item.id !== office.codigoOficina) } : current)
    setLinkPlan([])
    setLinkSelection([])
    setLinkPlanReviewed(false)
    if (editingOffice === office.id) { setEditingOffice(''); setOfficeDraft(null) }
    setRetirementNotice('Oficina eliminada correctamente del catálogo operativo')
    const results = await Promise.allSettled([loadOfficeCatalog(), loadDirectory()])
    if (results.some(result => result.status === 'rejected')) setVerification(value => value + 1)
  }

  async function saveOffice(event) {
    event.preventDefault()
    if (!officeDraft || savingOffice || !(editingOffice ? capabilities?.capabilities?.officeEdit : capabilities?.capabilities?.officeCreate)) return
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
          ADMIN_GENERAL_OPERATION_PENDING: 'Hay una operación pendiente. Revisa Ajustes y el historial antes de continuar.',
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

  function beginOfficeCreation() {
    if (!capabilities?.capabilities?.officeCreate) return
    setActivePanel('oficinas')
    setEditingOffice('')
    setOfficeDraft({ siglaOficina: '', nombreOficina: '', descripcionOficina: '', operationId: crypto.randomUUID() })
  }

  function beginUserCreation() {
    if (capabilities?.capabilities?.userCreate !== true) return
    setOpenUserCreateOnMount(true)
    setActivePanel('usuarios')
  }

  const overview = adminGeneralOverviewCounts({ offices, officesAvailable, directory, directoryAvailable })
  const recentActivity = recentAdminActivity(auditEvents, offices, directory?.users || [])
  const userName = session.user?.name?.trim() || 'Administrador general'
  const metrics = [
    { id: 'offices', label: 'Oficinas registradas', value: overview.registeredOffices, icon: 'archive' },
    { id: 'users', label: 'Usuarios registrados', value: capabilities?.capabilities?.generalUserCount ?? null, icon: 'users' },
    { id: 'active-offices', label: 'Oficinas activas', value: overview.activeOffices, icon: 'home' },
    { id: 'unassigned-offices', label: 'Oficinas sin Director', value: overview.officesWithoutDirector, icon: 'user' },
  ]

  const generatedCode = officeDraft?.siglaOficina.trim().toUpperCase() || ''
  const canSaveNewOffice = Boolean(officeDraft?.nombreOficina.trim() &&
    /^[A-Z][A-Z0-9]{0,15}$/.test(generatedCode))
  const section = sections[activePanel] || sections.inicio
  const permissions = capabilities?.capabilities
  const writeReason = !permissions?.pilotLeaseReady ? 'Verifica la exclusividad y la auditoría en Ajustes.' :
    !permissions.auditAppendAllowed ? 'Falta autorización para registrar auditoría.' : ''
  const createOfficeReason = permissions?.officeCreate ? undefined : writeReason ||
    'Comprueba el catálogo de oficinas y el permiso para crear fichas.'
  const createUserReason = permissions?.userCreate ? undefined : writeReason ||
    'No se pudo verificar la lectura o actualización del grupo general.'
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
              title={createOfficeReason}>Crear oficina</button></div>
            : activePanel === 'usuarios' ? <div className="admin-general-offices__heading">
              <h1>Usuarios</h1><button type="button" className="button-primary" disabled={!capabilities?.capabilities?.userCreate}
                title={createUserReason} onClick={beginUserCreation}>Crear usuario</button></div>
            : <><h1>{section.title}</h1>{section.description && activePanel !== 'inicio' && <p className="panel-page__intro">{section.description}</p>}</>}
          {error && <p className="form-message form-message--error" role="alert">{error}</p>}
          {verificationError && <p role="alert" className="form-message form-message--error">{verificationError}{' '}
            <button type="button" className="button-secondary" onClick={() => setVerification(value => value + 1)}>Volver a verificar</button></p>}
          {directory?.offices?.some(office => office.hierarchyIssue) && <p role="status">
            Algunas oficinas tienen asignaciones sin verificar. Sus relaciones no se muestran como válidas.
          </p>}
          {!error && !verificationError && !capabilities && <p className="form-message" role="status">Verificando autorización…</p>}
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
                <button className="admin-general-home__quick-link" title={createOfficeReason} disabled={!capabilities?.capabilities?.officeCreate} onClick={beginOfficeCreation} type="button">
                  <Icon name="archive" size={19} /><span>Crear oficina</span>
                </button>
                <button className="admin-general-home__quick-link" title={createUserReason} disabled={!capabilities?.capabilities?.userCreate} onClick={beginUserCreation} type="button">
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
            {!!capabilities.capabilities?.writeBlockReason && <p>{writeBlockMessage(capabilities.capabilities.writeBlockReason)}</p>}
            {!capabilities.capabilities?.pilotLeaseReady && !cannotRecoverUntilConfigured.has(capabilities.capabilities?.writeBlockReason) && <button className="button-secondary" disabled={recoveringLease}
              onClick={() => recoverAdminLease()} type="button">{recoveringLease ? 'Revisando auditoría…' : 'Verificar auditoría y reservar escritor'}</button>}
            {!capabilities.capabilities?.pilotLeaseReady && leaseRecovery?.canReconcileRegistration &&
              <button className="button-primary" disabled={recoveringLease} onClick={() => recoverAdminLease(true)} type="button">
                Verificar y cerrar incorporación pendiente</button>}
            <UserMaintenance />
            {leaseRecovery && <div className="admin-general-page__lease-assessment" role="status">
              {leaseRecovery.ownerState && <p>Lease anterior: {leaseRecovery.ownerState === 'STALE' ? 'propietario terminado' : leaseRecovery.ownerState === 'MISSING' ? 'no existía' : 'estado sin verificar'}.</p>}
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
                  onClick={() => linkExistingOffices()} type="button">{linkingOffices ? 'Incorporando…' : 'Incorporar selección'}</button>}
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
                <label className="form-field form-field--full"><span>Descripción y funciones</span>
                  <textarea maxLength={2000} value={officeDraft.descripcionOficina} onChange={event => setOfficeDraft(value => ({ ...value, descripcionOficina: event.target.value }))} />
                </label>
              </div>
              <div className="admin-general-page__office-actions"><button className="button-secondary" onClick={() => { setOfficeDraft(null); setEditingOffice('') }} type="button">Cancelar</button><button className="button-primary" disabled={!(editingOffice ? capabilities?.capabilities?.officeEdit : capabilities?.capabilities?.officeCreate) || savingOffice || !editingOffice && !canSaveNewOffice} type="submit">{savingOffice ? 'Guardando…' : 'Guardar oficina'}</button></div>
            </form>}
            {retirementNotice && <p role="status" className="form-message">{retirementNotice}</p>}
            <AdminOfficeManagement administrator={session.alfresco?.id} provider={session.provider} onOfficeRetired={officeRetired}
              onLinkOffice={capabilities.capabilities?.linkExistingOffices && !linkingOffices ? linkExistingOffices : null}
              writeReason={writeReason} onReviewOffice={() => setRetirementNotice('')} offices={offices} directory={directory?.offices || []} csrfToken={session.csrfToken}
              canManageMembers={capabilities?.capabilities?.membershipManage === true}
              canActivate={capabilities?.capabilities?.officeActivate}
              canEdit={capabilities?.capabilities?.officeEdit} canDirectorAssign={capabilities?.capabilities?.directorAssign}
              canRetire={capabilities?.capabilities?.officeRetire} onEdit={office => {
                setEditingOffice(office.id)
                setOfficeDraft({ ...Object.fromEntries(['codigoOficina', 'siglaOficina', 'nombreOficina', 'descripcionOficina', 'grupoOficina', 'oficinaActiva'].map(key => [key, office[key] ?? ''])), operationId: crypto.randomUUID() })
              }} onMembershipSaved={async () => { await Promise.all([loadOfficeCatalog(), loadDirectory()]) }}
              officeDraft={officeDraft} editingOffice={editingOffice} onOfficeDraftChange={setOfficeDraft} onSaveOffice={saveOffice}
              onCancelOfficeEdit={() => { setOfficeDraft(null); setEditingOffice(''); setError('') }} savingOffice={savingOffice}
              officeSaveError={editingOffice ? error : ''} />
          </div>}
          {activePanel === 'usuarios' && capabilities && <AdminUsersPage minimum={capabilities.capabilities?.localPasswordMinLength} csrfToken={session.csrfToken}
            canCreate={capabilities.capabilities?.userCreate === true}
            onAuditRefresh={async () => { setVerification(value => value + 1); await loadOfficeCatalog() }} openCreateOnMount={openUserCreateOnMount}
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
