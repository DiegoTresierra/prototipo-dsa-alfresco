import { useCallback, useEffect, useState } from 'react'
import { Sidebar } from '../components/Sidebar'
import { TopBar } from '../components/TopBar'
import { apiFetch } from '../api/client'

const menu = [
  { id: 'inicio', label: 'Inicio', icon: 'home' },
  { id: 'oficinas', label: 'Oficinas', icon: 'archive' },
  { id: 'usuarios', label: 'Usuarios', icon: 'users' },
  { id: 'historial-administrativo', label: 'Historial administrativo', icon: 'inbox' },
  { id: 'ajustes', label: 'Ajustes', icon: 'settings' },
]

const sections = {
  inicio: { title: 'Administración general', description: 'Gestiona el directorio institucional del sistema documental.' },
  oficinas: { title: 'Oficinas', description: 'Consulta y administra oficinas institucionales registradas.' },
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
  const [linkingOffices, setLinkingOffices] = useState(false)
  const [auditEvents, setAuditEvents] = useState([])
  const [officeDraft, setOfficeDraft] = useState(null)
  const [editingOffice, setEditingOffice] = useState('')
  const [savingOffice, setSavingOffice] = useState(false)
  const [search, setSearch] = useState('')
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
      setError('')
    } catch (reason) {
      setError(reason.message)
    } finally {
      setLoading(false)
    }
  }, [])

  const loadOfficeCatalog = useCallback(async () => {
    const [officeResponse, auditResponse] = await Promise.all([
      apiFetch('/api/admin/general/offices', { credentials: 'include' }),
      apiFetch('/api/admin/general/audit', { credentials: 'include' }),
    ])
    const [officeBody, auditBody] = await Promise.all([officeResponse.json().catch(() => ({})), auditResponse.json().catch(() => ({}))])
    if (!officeResponse.ok) throw new Error('No se pudo consultar el catálogo persistido de oficinas.')
    setOffices(Array.isArray(officeBody.offices) ? officeBody.offices : [])
    if (auditResponse.ok) setAuditEvents(Array.isArray(auditBody.events) ? auditBody.events : [])
  }, [])

  async function loadExistingOfficeLinkPlan() {
    try {
      const response = await apiFetch('/api/admin/general/offices/link-plan', { credentials: 'include' })
      const body = await response.json().catch(() => ({}))
      if (!response.ok || !Array.isArray(body.plan)) throw new Error(body.error || 'No se pudo verificar la vinculación de DSA y DTI.')
      setLinkPlan(body.plan)
      setLinkSelection(body.plan.filter(item => item.status === 'READY').map(item => item.code))
    } catch (reason) { setError(reason.message) }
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
      setError(''); setLinkPlan([]); setLinkSelection([])
      await Promise.all([loadOfficeCatalog(), loadDirectory()])
    } catch (reason) { setError(reason.message) }
    finally { setLinkingOffices(false) }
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
          }
        }
      })
      .catch(reason => { if (active) setError(reason.message) })
    return () => { active = false }
  }, [loadDirectory, loadOfficeCatalog])

  async function saveOffice(event) {
    event.preventDefault()
    if (!officeDraft || savingOffice) return
    setSavingOffice(true)
    try {
      const isEditing = Boolean(editingOffice)
      const response = await apiFetch(isEditing ? `/api/admin/general/offices/${encodeURIComponent(editingOffice)}` : '/api/admin/general/offices', {
        method: isEditing ? 'PUT' : 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': session.csrfToken || '' },
        body: JSON.stringify(officeDraft),
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(body.error || 'No se pudo guardar la oficina.')
      setOfficeDraft(null); setEditingOffice(''); setError('')
      await loadOfficeCatalog()
    } catch (reason) { setError(reason.message) }
    finally { setSavingOffice(false) }
  }

  const section = sections[activePanel] || sections.inicio
  const user = {
    acronym: 'ADM', office: 'Administración general', name: session.user?.name || 'Administrador general',
    position: 'Administrador general', userId: session.alfresco?.id || '',
  }

  return <div className="app-shell">
    <Sidebar activePanel={activePanel} collapsed={collapsed} isOpen={sidebarOpen} items={menu} office={user}
      roleLabel="Administrador general" onNavigate={setActivePanel} onClose={() => setSidebarOpen(false)}
      onToggleCollapse={() => setCollapsed(value => !value)} onLogout={onLogout} />
    <div className="app-content">
      <TopBar officeName="Administración general" onMenuClick={() => setSidebarOpen(true)} notifications={[]}
        notificationLoading={false} notificationError="" onNotificationRefresh={() => {}}
        onViewNotification={() => {}} onViewAllNotifications={() => {}} pendingNotificationMessage="" />
      <main className="main-content">
        <section className="panel-page admin-general-page" aria-label={section.title}>
          <p className="breadcrumb">Administrador general</p>
          <h1>{section.title}</h1>
          <p className="panel-page__intro">{section.description}</p>
          {error && <p className="form-message form-message--error" role="alert">{error}</p>}
          {!error && !capabilities && <p className="form-message" role="status">Verificando autorización…</p>}
          {capabilities && <div className="panel-card admin-general-page__notice">
            <div className="panel-card__text">
              <h2>{activePanel === 'inicio' ? 'Acceso administrativo verificado' : 'Capacidades actuales'}</h2>
              <p>Permiso efectivo de Alfresco para crear oficina: {capabilities.capabilities?.officeContainerCreateAllowed ? 'permitido' : 'no permitido'}. Permiso para registrar auditoría: {capabilities.capabilities?.auditAppendAllowed ? 'permitido' : 'no permitido'}.</p>
              <p>Lease del piloto: {capabilities.capabilities?.pilotLeaseReady ? 'adquirido' : 'no adquirido'}. Lecturas de oficinas, usuarios e historial: {['officesRead', 'usersRead', 'auditRead'].filter(key => capabilities.capabilities?.[key]).length} disponibles.</p>
              <p>La administración de membresías y la designación de Dirección requieren validar la propiedad de los grupos y alinear la fuente institucional del rol.</p>
            </div>
          </div>}
          {loading && <p role="status">Consultando el directorio de Alfresco…</p>}
          {activePanel === 'oficinas' && directory && <div className="admin-general-page__offices">
            <div className="admin-general-page__office-toolbar">
              <button className="button-primary" disabled={!capabilities?.capabilities?.officeCreate} onClick={() => { setEditingOffice(''); setOfficeDraft({ codigoOficina: '', siglaOficina: '', nombreOficina: '', descripcionOficina: '', grupoOficina: '', oficinaActiva: false, operationId: crypto.randomUUID() }) }} type="button">Crear oficina</button>
              <button className="button-secondary" onClick={loadExistingOfficeLinkPlan} type="button">Revisar vínculo DSA / DTI</button>
              {!capabilities?.capabilities?.officeCreate && <small>Las escrituras esperan autorización de la sesión, permisos del contenedor y exclusividad del piloto.</small>}
            </div>
            {linkPlan.length > 0 && <section className="panel-card admin-general-page__office-form" aria-label="Vinculación de oficinas existentes">
              <h2>Vincular oficinas existentes</h2>
              <p className="admin-general-page__detail">La acción registra únicamente metadatos gdo:oficina y auditoría. No cambia grupos, usuarios, carpetas, documentos ni permisos.</p>
              {linkPlan.map(item => <label className="admin-general-page__link-row" key={item.code}>
                <input checked={linkSelection.includes(item.code)} disabled={item.status !== 'READY' || !capabilities?.capabilities?.linkExistingOffices} onChange={event => setLinkSelection(current => event.target.checked ? [...current, item.code] : current.filter(code => code !== item.code))} type="checkbox" />
                <span><strong>{item.name}</strong><small>{item.code} · {item.status}{item.reason ? ` · ${item.reason}` : ''}</small></span>
              </label>)}
              <div className="admin-general-page__office-actions"><button className="button-secondary" onClick={() => { setLinkPlan([]); setLinkSelection([]) }} type="button">Cancelar</button><button className="button-primary" disabled={!capabilities?.capabilities?.linkExistingOffices || !linkSelection.length || linkingOffices} onClick={linkExistingOffices} type="button">{linkingOffices ? 'Vinculando…' : 'Confirmar vínculo'}</button></div>
            </section>}
            {officeDraft && activePanel === 'oficinas' && <form className="panel-card admin-general-page__office-form" onSubmit={saveOffice}>
              <h2>{editingOffice ? 'Editar oficina' : 'Registrar oficina'}</h2>
              <div className="admin-general-page__office-fields">
                {[
                  ['codigoOficina', 'Código institucional'], ['siglaOficina', 'Sigla'], ['nombreOficina', 'Nombre de la oficina'],
                  ['grupoOficina', 'Grupo institucional existente'], ['descripcionOficina', 'Descripción y funciones'],
                ].map(([key, label]) => <label className="form-field" key={key}><span>{label}</span>
                  {key === 'grupoOficina' ? <input disabled={Boolean(editingOffice)} onChange={event => setOfficeDraft(value => ({ ...value, [key]: event.target.value }))} placeholder="GROUP_GD_... configurado para este código" required value={officeDraft[key]} />
                    : key === 'descripcionOficina' ? <textarea onChange={event => setOfficeDraft(value => ({ ...value, [key]: event.target.value }))} value={officeDraft[key]} />
                    : <input disabled={Boolean(editingOffice) && ['codigoOficina', 'siglaOficina'].includes(key)} onChange={event => setOfficeDraft(value => ({ ...value, [key]: event.target.value }))} required={key !== 'descripcionOficina'} value={officeDraft[key]} />}
                </label>)}
              </div>
              <p className="admin-general-page__detail">El registro se crea inactivo y solo acepta un grupo configurado para el mismo código de oficina. La creación de grupos y la asignación de Director aún no están habilitadas.</p>
              <div className="admin-general-page__office-actions"><button className="button-secondary" onClick={() => { setOfficeDraft(null); setEditingOffice('') }} type="button">Cancelar</button><button className="button-primary" disabled={!(editingOffice ? capabilities?.capabilities?.officeEdit : capabilities?.capabilities?.officeCreate) || savingOffice} type="submit">{savingOffice ? 'Guardando…' : 'Guardar oficina'}</button></div>
            </form>}
            {offices.map(office => <article className="panel-card admin-general-page__office" key={office.id}>
              <div className="panel-card__text"><h2>{office.nombreOficina} ({office.siglaOficina})</h2><p>{office.descripcionOficina || 'Sin descripción registrada.'}</p><p>Código: {office.codigoOficina} · Grupo: {office.grupoOficina} · {office.oficinaActiva ? 'Activa' : 'Inactiva'}</p>
                <button className="button-secondary" disabled={!capabilities?.capabilities?.officeEdit || !office.allowableOperations?.includes('update')} onClick={() => {
                  setEditingOffice(office.id)
                  setOfficeDraft({ ...Object.fromEntries(['codigoOficina','siglaOficina','nombreOficina','descripcionOficina','grupoOficina','oficinaActiva'].map(key => [key, office[key] ?? ''])), operationId: crypto.randomUUID() })
                }} type="button">Editar oficina</button>
              </div>
            </article>)}
            {directory.offices.filter(item => !offices.some(persisted => persisted.codigoOficina.toUpperCase() === item.id.toUpperCase())).map(office => <article className="panel-card admin-general-page__office" key={office.id}>
              <div className="panel-card__text">
                <h2>{office.name} ({office.acronym})</h2>
                <p>{office.description || 'Descripción institucional no registrada en la fuente consultada.'}</p>
                <p>Dirección: {office.directorResolution === 'UNIQUE' ? office.directors[0]?.displayName : office.directorResolution === 'AMBIGUOUS' ? 'Titular no determinado: hay varias personas con función de Dirección.' : 'Sin titular identificado.'}</p>
                <p>{office.units.length} unidades activas · {office.members.length} miembros con función documental identificada</p>
                <p>Catálogo de directorio: {office.source === 'CONFIGURED_ALFRESCO_GROUP' ? 'grupo institucional configurado' : 'registro persistido en Alfresco'}.</p>
              </div>
            </article>)}
            {!directory.offices.length && <p>No hay oficinas en el catálogo configurado de Alfresco.</p>}
          </div>}
          {activePanel === 'usuarios' && directory && <>
            <label className="form-field admin-general-page__search"><span>Buscar por nombre, usuario u oficina</span>
              <input onChange={event => setSearch(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') loadDirectory(search) }} value={search} />
            </label>
            <div className="table-scroll"><table className="document-table"><thead><tr><th>Usuario</th><th>Nombre</th><th>Oficina</th><th>Función</th><th>Unidad</th><th>Estado</th></tr></thead>
              <tbody>{directory.users.map(person => <tr key={`${person.officeCode}:${person.id}`}><td>{person.id}</td><td>{person.displayName}</td><td>{person.officeName}</td><td>{person.role}</td><td>{person.unit?.name || 'Sin asignación a unidad'}</td><td>Activo</td></tr>)}</tbody>
            </table></div>
            {!directory.users.length && <p>No hay miembros que coincidan con la búsqueda.</p>}
            <p className="admin-general-page__detail">El listado usa grupos y asignaciones configurados actualmente. No permite cambiar membresías.</p>
          </>}
          {activePanel === 'oficinas' && capabilities && <p className="admin-general-page__detail">Las oficinas se consultan desde Alfresco. La creación o edición solo se habilita cuando el backend confirma permisos y las condiciones del piloto; la activación y los cambios de grupo siguen sujetos a sus controles específicos.</p>}
          {activePanel === 'usuarios' && capabilities && <p className="admin-general-page__detail">No se modifican cuentas institucionales ni grupos sincronizados.</p>}
          {activePanel === 'historial-administrativo' && capabilities && <div className="table-scroll"><table className="document-table"><thead><tr><th>Fecha</th><th>Operación</th><th>Responsable</th><th>Oficina</th><th>Resultado</th></tr></thead><tbody>{auditEvents.map(event => <tr key={event.id}><td>{event.properties['gdo:fechaOperacion'] || '—'}</td><td>{event.properties['gdo:accionAdministrativa'] || '—'}</td><td>{event.properties['gdo:usuarioResponsable'] || '—'}</td><td>{event.properties['gdo:oficinaAfectada'] || '—'}</td><td>{event.properties['gdo:resultadoOperacion'] || '—'}</td></tr>)}</tbody></table>{!auditEvents.length && <p>No hay eventos administrativos registrados.</p>}</div>}
          {activePanel === 'ajustes' && capabilities && <p className="admin-general-page__detail">Los ajustes no modifican las capacidades de Dirección, Jefatura ni Especialista.</p>}
        </section>
      </main>
    </div>
  </div>
}
