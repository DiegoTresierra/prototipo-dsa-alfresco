// Run with node scripts/verify-admin-director.mjs. Only the isolated fixture handles API calls.
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const root = fileURLToPath(new URL('..', import.meta.url))
const folder = mkdtempSync(join(tmpdir(), 'admin-director-test-'))
const browser = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const fixture = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import { AdminUsersPage } from './src/pages/AdminUsersPage.jsx'
import { HierarchyManagementPage } from './src/pages/HierarchyManagementPage.jsx'
import { AdminGeneralPage } from './src/pages/AdminGeneralPage.jsx'
import { OfficeDetail, AdminOfficeManagement } from './src/pages/AdminOfficeManagement.jsx'
import './src/index.css'
import './src/App.css'
import './src/pages/AdminGeneralPage.css'

const office = { id:'test', codigoOficina:'ABC', siglaOficina:'ABC', nombreOficina:'Pruebas', allowableOperations:['update'] }
const users = [
  { id:'ana', name:'Ana Pérez', eligible:true, offices:[], roles:[] },
  { id:'otro', name:'Otra persona', eligible:false, offices:[{code:'DSA',name:'Soporte'}], roles:['especialista'], otherOffice:true,
    ineligibilityReason:'ADMIN_GENERAL_OTHER_OFFICE' },
  { id:'relevo', name:'Segunda persona', eligible:true, offices:[], roles:[] }
]
let loads = 0, posts = 0, refresh = 0
const staff = new Map()
const additions = []
const candidates = Array.from({length:11}, (_,i) => ({id:'staff'+i, name:'Persona '+i, eligible:true, offices:[], roles:[]}))
candidates[2] = {...users[1], ineligibilityReason:'ADMIN_GENERAL_PARTICIPANT_OTHER_OFFICE'}
window.fetch = async (url, options) => {
  if (url.includes('director-candidates')) {
    loads++
    if (loads === 5) return Response.json({ error:'ADMIN_GENERAL_MEMBERSHIP_UNAVAILABLE' }, {status:503})
    if (loads === 6) return Response.json({ candidates:[] })
    if (loads === 7) return Response.json({ candidates:Array.from({length:11}, (_,i) => ({...users[1],id:'blocked'+i})) })
    return Response.json({ candidates:users.map(u => u.id === office.directorOficina ?
      {...u, eligible:false, ineligibilityReason:'ADMIN_GENERAL_DIRECTOR_UNCHANGED'} : u) })
  }
  if (url.endsWith('/director')) {
    const input = JSON.parse(options.body)
    if (options.method !== 'POST' || !input.operationId || input.expectedDirector !== (office.directorOficina || '')) throw Error('payload')
    office.directorOficina = input.directorOficina
    office.directorDisplayName = users.find(u => u.id === input.directorOficina).name
    posts++
    return Response.json(office)
  }
  if (url.includes('/candidates?')) return Response.json(candidates.map(p => staff.has(p.id) ?
    {...p,eligible:false,ineligibilityReason:'ADMIN_GENERAL_PARTICIPANT_DUPLICATE'} : p))
  if (url.includes('/removal-status')) return Response.json({allowed:true})
  if (url.endsWith('/members')) {
    if (options.method === 'POST') {
      const item = JSON.parse(options.body)
      additions.push(item)
      if (item.userId === 'staff10' && additions.length === 2) return Response.json({error:'ADMIN_GENERAL_MEMBERSHIP_OUTCOME_UNKNOWN'},{status:502})
      staff.set(item.userId,candidates.find(p => p.id === item.userId))
      return Response.json({id:item.userId})
    }
    if (options.method === 'DELETE') {
      staff.delete(JSON.parse(options.body).userId)
      return Response.json({removed:true})
    }
    const director = users.find(p => p.id === office.directorOficina)
    return Response.json({members:[...(director?[director,director]:[]),...staff.values()],canAdd:true,canRemove:true})
  }
  if (url.endsWith('/structure')) return Response.json({ units:[], assignments:[] })
  throw Error('unexpected request')
}
const root = createRoot(document.querySelector('main'))
function render() {
  root.render(<OfficeDetail office={{...office}} canDirectorAssign canManageMembers onClose={() => root.unmount()}
    onSaved={() => { refresh++; render() }} />)
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const query = sel => document.querySelector(sel)
const check = (ok, message) => { if (!ok) throw Error(message) }
async function until(fn, name) {
  for (let i = 0; i < 100; i++) { if (fn()) return; await wait(20) }
  throw Error(name)
}
const modal = () => query('.admin-director-modal')
const opener = () => query('.admin-office-director button')
async function open() {
  opener().focus()
  opener().click()
  await until(() => query('input[value="ana"]'), 'auto load')
  const r = modal().getBoundingClientRect()
  check(Math.abs(r.x + r.width / 2 - innerWidth / 2) < 2 && Math.abs(r.y + r.height / 2 - innerHeight / 2) < 2, 'center')
  check(r.width <= 750 && (innerWidth < 800 || r.width >= 650) && r.width < innerWidth && r.height < innerHeight, 'size')
  check(modal().scrollWidth <= modal().clientWidth && modal().parentElement === document.body, 'portal layout')
  check(document.activeElement.type === 'search' && document.body.style.overflow === 'hidden', 'focus')
  check(query('input[value="otro"]').disabled && modal().innerText.includes('Especialista'), 'incompatible')
}
async function search(value, id) {
  const field = query('input[type=search]')
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,value)
  field.dispatchEvent(new Event('input',{bubbles:true}))
  await until(() => document.querySelectorAll('input[type=radio]').length === 1 && query('input[type=radio]').value === id,'search '+value)
}
async function save(id) {
  query('input[value="'+id+'"]').click()
  await wait(40)
  query('footer .button-primary').click()
  await until(() => !modal() && query('.admin-office-director strong').innerText === office.directorDisplayName,'refresh')
}
async function run() {
  render()
  await until(() => query('dialog[open]'), 'detail')
  await open()
  check(!modal().innerText.includes('anterior') && !modal().innerText.includes('Confirmar cambio'), 'initial')
  await search('perez','ana')
  await search('DSA','otro')
  await search('relevo','relevo')
  modal().dispatchEvent(new Event('cancel',{cancelable:true}))
  await until(() => !modal(), 'escape')
  check(query('dialog[open]') && document.activeElement === opener(), 'focus restore')
  await open()
  query('.admin-director-modal footer .button-secondary').click()
  await until(() => !modal(), 'cancel')
  await open()
  await save('ana')
  check(opener().innerText === 'Cambiar Director', 'toggle')
  await open()
  check(modal().innerText.includes('Director anterior') && query('input[value="ana"]').disabled, 'change')
  await save('relevo')
  check(posts === 2 && refresh === 2 && loads === 4 && query('dialog[open]'), 'detail retained')
  opener().click()
  await until(() => modal()?.innerText.includes('Error al verificar membresías'), 'membership error')
  query('.admin-director-modal [role=alert] button').click()
  await until(() => modal()?.innerText.includes('No existen integrantes'), 'empty')
  query('.admin-director-modal header button').click()
  await until(() => !modal(), 'close')
  opener().click()
  await until(() => modal()?.innerText.includes('Ninguno'), 'all restricted')
  query('.admin-director-modal nav button:last-child').click()
  await until(() => query('input[value=blocked10]'), 'pagination')
  const field = query('input[type=search]')
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'missing')
  field.dispatchEvent(new Event('input',{bubbles:true}))
  await until(() => modal().innerText.includes('No se encontraron coincidencias'), 'no matches')
  query('.admin-director-modal header button').click()
  await until(() => !modal(),'close picker')
  query('.admin-office-tabs button:last-child').click()
  const toolbar = () => query('.admin-office-members__toolbar')
  const rowCount = () => document.querySelectorAll('.admin-office-members tbody tr').length
  await until(toolbar,'member tab')
  check(rowCount() === 1 && query('.admin-office-members tbody').innerText.includes('Director responsable') &&
    !query('.admin-office-members tbody button'),'protected director')
  const openStaff = async () => {
    toolbar().querySelector('button').click()
    await until(() => query('input[value=staff0]'),'staff auto load')
    const box = modal().getBoundingClientRect()
    check(Math.abs(box.x+box.width/2-innerWidth/2)<2 && Math.abs(box.y+box.height/2-innerHeight/2)<2,'center staff')
  }
  await openStaff()
  query('.admin-member-picker header button').click()
  await until(() => !modal() && toolbar(),'cancel staff')
  await openStaff()
  check(query('input[value=otro]').disabled && query('.admin-member-picker footer .button-primary').disabled,'disabled')
  query('input[value=staff0]').click()
  const staffSearch = async value => {
    const input = query('.admin-member-picker input[type=search]')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value)
    input.dispatchEvent(new Event('input',{bubbles:true}))
    await wait(320)
  }
  await staffSearch('especialista')
  check(query('input[value=otro]') && !query('input[value=staff0]'),'role search')
  await staffSearch('')
  check(query('input[value=staff0]').checked,'preserve search selection')
  query('.admin-member-picker nav button:last-child').click()
  await until(() => query('input[value=staff10]'),'staff pagination')
  query('input[value=staff10]').click()
  await until(() => modal().innerText.includes('2 usuarios seleccionados'),'multi-select')
  query('.admin-member-picker footer .button-primary').click()
  await until(() => query('.admin-member-picker .admin-director-modal__warning button:enabled'),'partial')
  check(modal().innerText.includes('1 de 2') && rowCount() === 2,'partial count')
  query('.admin-member-picker .admin-director-modal__warning button').click()
  await until(() => !modal() && rowCount() === 3,'successful retry')
  check(additions.length===3 && additions[1].operationId===additions[2].operationId &&
    additions[0].batchId===additions[1].batchId && !additions[0].functionalRole,'idempotent retry')
  check(toolbar().innerText.includes('3 integrantes') && query('.admin-office-members tbody').innerText.includes('Sin unidad asignada'),'member count')
  query('.admin-office-members tbody button').click()
  await until(() => query('.admin-member-removal'),'remove confirmation')
  check(modal().innerText.includes('Sin asignar') && modal().innerText.includes('grupo general'),'removal consequences')
  query('.admin-member-removal .admin-general-page__office-actions button:nth-child(2)').click()
  await until(() => query('.admin-member-removal .button-primary:enabled'),'verified')
  query('.admin-member-removal .button-primary').click()
  await until(() => !modal() && rowCount()===2,'removal refresh')
  let checks = 0, deletes = 0, auth = 0
  window.fetch = async (url, options) => {
    if (url.includes('summary')) return Response.json({count:0})
    if (url.endsWith('removal-status')) return Response.json({allowed:++checks>1,
      blockers:['ADMIN_GENERAL_ACTIVE_UNITS_EXIST'],office:{id:'test',code:'ABC',name:'Pruebas',acronym:'ABC',directorId:null,active:false}})
    if (url.endsWith('removal-reauth')) return ++auth===1 ?
      Response.json({error:'ADMIN_GENERAL_REAUTH_FAILED'},{status:401}) : Response.json({token:'mock'})
    if (options.method==='DELETE' && JSON.parse(options.body).authorizationToken==='mock') {
      deletes++
      return Response.json({retired:true,office:{id:'test',oficinaActiva:false}})
    }
    throw Error('unexpected request')
  }
  const show = offices => root.render(<AdminOfficeManagement offices={offices} directory={[]} canRetire administrator="test"
    onOfficeRetired={() => show([])} />)
  show([{...office,directorOficina:null,oficinaActiva:false}])
  const trash = () => query('button[aria-label="Retirar oficina"]')
  const removal = () => query('.admin-office-removal[open]')
  const submit = () => removal().querySelector('[type=submit]').click()
  const secret = () => query('.admin-office-removal input[type=password]')
  await until(trash,'trash')
  trash().click()
  await until(removal,'dialog')
  const rect = removal().getBoundingClientRect()
  check(Math.abs(rect.left+rect.width/2-innerWidth/2)<2 && Math.abs(rect.top+rect.height/2-innerHeight/2)<2,'centering')
  removal().querySelector('.button-secondary').click()
  await until(() => !removal(),'cancel')
  check(!checks,'cancel checks')
  trash().click()
  await until(removal,'reopen')
  submit()
  await until(() => removal().textContent.includes('unidades activas'),'blockers')
  submit()
  await until(secret,'password')
  secret().value='mock'
  submit()
  await until(() => removal().textContent.includes('Verifica tus credenciales'),'invalid password')
  check(!secret().value && !deletes,'failed grant')
  secret().value='mock'
  submit()
  submit()
  await until(() => !trash() && !removal(),'catalog refresh')
  check(auth===2 && deletes===1,'duplicate')
  let attempts = 0, recoveries = 0
  const permissions = {officesRead:true,pilotLeaseReady:true,auditAppendAllowed:true,generalUsersGroupReady:true,
    officeCreate:true,userCreate:true}
  window.fetch = async (url, options) => {
    if (url.endsWith('/capabilities')) {
      attempts++
      if (attempts === 1) return Response.json({}, {status:503})
      return Response.json({capabilities:recoveries ? permissions : {officesRead:true,pilotLeaseReady:false,auditAppendAllowed:true,writeBlockReason:'ADMIN_GENERAL_RESERVATION_REQUIRED'}})
    }
    if (url.endsWith('/recover-lease') && options.method==='POST' && options.headers['x-csrf-token']==='mock') {
      recoveries++
      return Response.json({recovered:true,capabilities:permissions})
    }
    if (url.endsWith('/group-status')) return Response.json({exists:false,pendingRegularization:[]})
    if (url.endsWith('/link-plan')) return Response.json({plan:[]})
    return Response.json({offices:[],events:[],users:[],source:'alfresco'})
  }
  root.render(<AdminGeneralPage session={{csrfToken:'mock',alfresco:{id:'test'},user:{name:'Test'}}} />)
  const quick = () => query('.admin-general-home__quick-link')
  await until(() => quick() && query('[role=alert]'),'transient failure')
  check(quick().disabled,'fail closed')
  window.dispatchEvent(new Event('online'))
  await until(() => !quick().disabled,'automatic authenticated recovery')
  const reserve = () => [...document.querySelectorAll('.admin-general-settings button')].find(item=>item.textContent.includes('reservar escritor'))
  check(recoveries===1,'lease recovery')
  window.dispatchEvent(new Event('focus'))
  await until(() => attempts>=3,'refresh')
  check(recoveries===1,'held lease')
  let created = false, refreshed = false, lastSearch = '', failed = false
  const record = {id:'PILOTO_mock',name:'Cuenta simulada',origin:'local',status:'enabled',groupMembership:'direct',
    offices:[],relations:[],hierarchyAvailable:true}
  window.fetch = async (url,options) => {
    if (url.endsWith('/local/offices')) return Response.json({offices:[]})
    if (url.endsWith('/local') && options.method==='POST') {
      created=true
      return Response.json({result:'COMPLETADA',user:record})
    }
    if (failed) return Response.json({},{status:503})
    lastSearch = new URL(url, 'https://example.invalid').searchParams.get('search')
    return Response.json({users:created?[record]:[],offices:[],next:null,counts:{total:Number(created),assigned:0,unassigned:Number(created)}})
  }
  root.render(<AdminUsersPage canCreate minimum={6} openCreateOnMount csrfToken="mock" onAuditRefresh={async()=>{ refreshed=true }} />)
  await until(() => query('.admin-users form input[type=password]'),'open form')
  const updateInput = (field,value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,value)
    field.dispatchEvent(new Event('input',{bubbles:true}))
  }
  const fields = [...document.querySelectorAll('.admin-users form input')]
  check(fields.length===6 && fields[4].minLength===6 && fields[5].type==='password','password policy')
  fields.forEach((field,i)=>updateInput(field,['Cuenta','Simulada','mock','mock@example.invalid','123456','654321'][i]))
  await wait(30)
  query('.admin-users form button[type=submit]').click()
  await until(()=>query('.admin-users form [role=alert]'),'mismatch')
  check(!created,'no post for mismatch')
  updateInput(fields[5],'123456')
  await wait(30)
  query('.admin-users form button[type=submit]').click()
  await until(()=>query('.admin-users-table button'),'user refresh')
  check(refreshed && !query('.admin-users form') && query('.admin-users-metrics strong').textContent==='1','metrics')
  const eye=query('.admin-users-table button')
  eye.focus()
  eye.click()
  await until(()=>query('.admin-user-detail[open]'),'detail')
  const detail=query('.admin-user-detail')
  const box=detail.getBoundingClientRect()
  check(Math.abs(box.left+box.width/2-innerWidth/2)<2 && Math.abs(box.top+box.height/2-innerHeight/2)<2,'user centering')
  check(detail.textContent.includes('Usuarios de Gestión Documental UAC') && !detail.textContent.includes('GROUP_'),'membership')
  detail.dispatchEvent(new Event('cancel',{cancelable:true}))
  await until(()=>!query('.admin-user-detail') && document.activeElement===eye,'detail focus')
  updateInput(query('.admin-users input[type=search]'),'simulada')
  await until(()=>lastSearch==='simulada','live search')
  failed=true
  const filter=query('.admin-users-filters select')
  filter.value='SIN_DEPENDENCIA'
  filter.dispatchEvent(new Event('change',{bubbles:true}))
  await until(()=>query('.admin-users-metrics strong').textContent==='No disponible','unavailable')
  let completed=false, savedId=''
  const editable={...office,id:'node-123',oficinaActiva:false,directorOficina:null}
  let links=0
  const dsa={id:'dsa-node',codigoOficina:'DSA',siglaOficina:'DSA',nombreOficina:'Servicios',oficinaActiva:true,allowableOperations:['update']}
  permissions.linkExistingOffices=true
  permissions.officeEdit=true
  permissions.membershipManage=true
  permissions.directorAssign=true
  window.fetch=async(url,options)=>{
    if (url.endsWith('/capabilities')) return Response.json({capabilities:completed ? permissions : {officesRead:true,pilotLeaseReady:false}})
    if (url.endsWith('/recover-lease')) {
      if (!JSON.parse(options.body).reconcileRegistration) return Response.json({assessment:{canReconcileRegistration:true,pendingOperationCount:1,
        pendingOperations:[{operationId:'mock',action:'CREAR_USUARIO_LOCAL',officeCode:'SIN_DEPENDENCIA',phases:['CUENTA_CREADA']}] }},{status:409})
      completed=true
      return Response.json({recovered:true,capabilities:permissions,assessment:{safeToRecover:true,pendingOperations:[]}})
    }
    if (url.endsWith('/directory')) return Response.json({source:'alfresco',users:[],offices:[{id:'DSA',name:'Servicios',acronym:'DSA'}]})
    if (url.endsWith('/offices/link-existing')) {
      check(JSON.stringify(JSON.parse(options.body).codes)==='["DSA"]' && options.method==='POST','DSA only')
      links++
      return Response.json({offices:[{code:'DSA',status:'LINKED'}]})
    }
    if (url.endsWith('/offices')) return Response.json({offices:links?[editable,dsa]:[editable]})
    if (url.endsWith('/DSA/members')) return Response.json({members:[],canAdd:links===1})
    if (url.includes('/DSA/candidates')) return Response.json({candidates:[]})
    if (url.endsWith('/members')) return Response.json({members:[],canAdd:true})
    if (url.endsWith('/structure')) return Response.json({units:[],assignments:[]})
    if (options.method==='PUT') {
      savedId=url.split('/').at(-1)
      editable.nombreOficina=JSON.parse(options.body).nombreOficina
      return Response.json({office:editable})
    }
    if (url.endsWith('/group-status')) return Response.json({exists:true,group:{memberCount:1,directMemberCount:1,indirectMemberCount:0},
      pendingRegularization:[],regularizationSourcesComplete:true})
    return Response.json({offices:[],events:[],users:[],source:'alfresco'})
  }
  root.render(<AdminGeneralPage session={{csrfToken:'mock',alfresco:{id:'test'},user:{name:'Test'}}} />)
  await until(()=>query('.sidebar__nav') && query('[role=alert]'),'blocked lease')
  const nav = name => [...document.querySelectorAll('.sidebar__nav button')].find(item=>item.textContent.includes(name)).click()
  nav('Ajustes')
  await until(()=>reserve() && query('[aria-label="Grupo general de usuarios"]'),'maintenance')
  reserve().click()
  await until(()=>query('.admin-general-settings .button-primary'),'pending registration')
  check(!completed,'no automatic reconciliation')
  query('.admin-general-settings .button-primary').click()
  await until(()=>completed && query('.admin-general-settings').textContent.includes('Lease adquirido'),'manual recovery')
  nav('Usuarios')
  await until(()=>query('.admin-general-offices__heading button') && !query('.admin-general-offices__heading button').disabled,'creation enabled')
  check(!query('[aria-label="Grupo general de usuarios"]'),'no maintenance in users')
  nav('Oficinas')
  await until(()=>query('.admin-office-actions button'),'registered office')
  query('.admin-office-actions button').click()
  await until(()=>query('.admin-office-general__edit button'),'edit action')
  query('.admin-office-general__edit button').click()
  await until(()=>query('.admin-office-edit-form input'),'edit by Alfresco node id')
  updateInput(query('.admin-office-edit-form input'),'Oficina actualizada')
  await wait(30)
  query('.admin-office-edit-form button[type=submit]').click()
  await until(()=>savedId==='node-123' && !query('.admin-office-edit-form') && query('.admin-office-detail-modal h2').textContent==='Oficina actualizada','save without director')
  check(!query('.admin-office-director button').disabled,'director independent')
  query('.admin-office-detail-modal__close').click()
  await until(()=>!query('.admin-office-detail-modal'),'close edited')
  query('[aria-label="Ver y administrar Servicios"]').click()
  await until(()=>query('.admin-office-tabs button:last-child'),'DSA tabs')
  query('.admin-office-tabs button:last-child').click()
  const addDSA=()=>query('.admin-office-members__toolbar button')
  await until(()=>addDSA() && !addDSA().disabled,'link DSA')
  window.confirm=()=>false
  addDSA().click()
  check(links===0,'cancel DSA')
  window.confirm=()=>true
  addDSA().click()
  await until(()=>query('.admin-member-picker[open]'),'DSA picker')
  check(links===1 && !query('.admin-office-detail-modal__status').textContent.includes('Pendiente'),'linked once')
  const joined = {id:'new-person',displayName:'Persona incorporada',functionalRole:null}
  window.fetch = async (url) => {
    if (!url.endsWith('/api/hierarchy')) throw Error('unexpected hierarchy request')
    return Response.json({ director:{id:'director',displayName:'Dirección'}, recipients:[], assignments:[],
      units:[{id:'fixture-unit',name:'Unidad de prueba',dependency:'dsa',status:'ACTIVA'}], unassignedMembers:[joined],
      capabilities:{ assignHeads:true, assignSpecialists:true } })
  }
  root.render(<HierarchyManagementPage office={{office:'Servicios',dependencyId:'dsa'}} csrfToken="mock" />)
  const button = label => [...document.querySelectorAll('button')].find(item=>item.textContent.trim()===label)
  await until(()=>query('.settings-entry-card'),'office entry')
  query('.settings-entry-card').click()
  await until(()=>button('Editar mi organigrama') && !button('Editar mi organigrama').disabled,'edit hierarchy')
  button('Editar mi organigrama').click()
  await until(()=>document.querySelectorAll('select option[value="new-person"]').length===2,'both assignment selectors')
  let activationCalls = 0, firstOperation
  let activationOffice = {...office,id:'activation-node',oficinaActiva:false,directorOficina:'director'}
  window.fetch = async (url, options = {}) => {
    if (url.endsWith('/provision')) {
      const { operationId } = JSON.parse(options.body)
      activationCalls++
      if (activationCalls === 1) {
        firstOperation = operationId
        return Response.json({error:'OFFICE_ACL_INVALID'}, {status:409})
      }
      check(operationId===firstOperation,'reuse activation operation')
      activationOffice = {...activationOffice,oficinaActiva:true}
      return Response.json(activationOffice)
    }
    if (url.includes('/members')) return Response.json({members:[],count:0})
    if (url.endsWith('/structure')) return Response.json({units:[],assignments:[]})
    throw Error('unexpected activation request')
  }
  const renderActivation = () => root.render(<AdminOfficeManagement offices={[activationOffice]} directory={[]} canActivate
    onMembershipSaved={renderActivation} />)
  renderActivation()
  await until(()=>query('.admin-office-actions button'),'activation entry')
  query('.admin-office-actions button').click()
  const activation = () => query('.admin-office-activation-action button')
  const confirmActivation = () => query('.admin-office-activation-confirmation[open]')
  await until(activation,'enable office')
  activation().click()
  await until(confirmActivation,'activation confirmation')
  confirmActivation().querySelector('.button-secondary').click()
  await until(()=>!confirmActivation(),'activation cancellation')
  check(activationCalls===0,'cancel leaves office unchanged')
  activation().click()
  await until(confirmActivation,'activation confirmation after cancel')
  confirmActivation().querySelector('.button-primary').click()
  await until(()=>query('.admin-office-detail-modal [role=alert]')?.textContent.includes('permisos'),'activation error')
  check(query('.admin-office-detail-modal__status').textContent==='Inactiva' && activationCalls===1,'remains inactive')
  activation().click()
  await until(confirmActivation,'activation retry confirmation')
  confirmActivation().querySelector('.button-primary').click()
  await until(()=>query('.admin-office-detail-modal__status')?.textContent==='Activa' && !activation(),'activation refresh')
  check(activationCalls===2,'two explicit activation attempts')
}
run().then(() => document.title = 'passed').catch(error => document.title = 'failed '+error.message)
`
const bundle = await build({ stdin: { contents: fixture, loader: 'jsx', resolveDir: root }, jsx: 'automatic',
  define: { 'import.meta.env.DEV': 'false', 'import.meta.env.VITE_INSTITUTION_NAME': '"Test"', 'import.meta.env.VITE_API_BASE_URL': '""', 'process.env.NODE_ENV': '"production"' },
  bundle: true, write: false, outdir: folder, loader: { '.woff2': 'dataurl', '.svg': 'dataurl' } })
const html = join(folder, 'test.html')
writeFileSync(html, '<!doctype html><meta charset="utf-8"><title>pending</title><main class="admin-general-page"></main><link rel="stylesheet" href="stdin.css"><script src="stdin.js"></script>')
for (const file of bundle.outputFiles) writeFileSync(file.path, file.contents)
for (const size of ['1280,900', '390,740']) {
  const output = execFileSync(browser, ['--headless=new', '--no-first-run', '--disable-gpu', '--disable-background-networking',
    '--user-data-dir=' + join(folder, 'profile-' + size), '--window-size=' + size, '--virtual-time-budget=12000',
    '--dump-dom', pathToFileURL(html).href], { timeout: 30000, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  assert.equal(output.match(/<title>(.*?)<\/title>/)?.[1], 'passed', output.slice(0, 550))
  console.log('Admin permissions, director, membership, retirement and users passed', size)
}
