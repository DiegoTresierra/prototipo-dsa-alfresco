import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'

test('office management renders the searchable table, detail tabs and persisted hierarchy', async () => {
  const server = await createServer({
    root: fileURLToPath(new URL('../../', import.meta.url)),
    configFile: false, plugins: [react()], server: { middlewareMode: true, hmr: false, watch: null },
    appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true, include: [] },
  })
  try {
    const { OfficeTable, OfficeDetail, OfficeStructure } = await server.ssrLoadModule('/src/pages/AdminOfficeManagement.jsx')
    const office = { id: 'fixture-office', codigoOficina: 'DA', siglaOficina: 'DA', nombreOficina: 'Admisiones', grupoOficina: 'GROUP_GD_DA', allowableOperations: ['update'] }
    const other = { codigoOficina: 'XYZ', siglaOficina: 'XYZ', nombreOficina: 'Otra oficina' }
    const table = renderToStaticMarkup(createElement(OfficeTable, { rows: [office, other], counts: { DA: 3 }, search: 'admis', canRetire: true }))
    assert.match(table, /<table/)
    assert.match(table, /Admisiones/)
    assert.doesNotMatch(table, /Otra oficina/)
    assert.match(table, /Ver y administrar oficina/)
    assert.match(table, /Retirar oficina/)
    assert.doesNotMatch(table, /disabled=""/)
    const blockedTable = renderToStaticMarkup(createElement(OfficeTable, { rows: [office], counts: { DA: 3 }, search: '', canRetire: false }))
    assert.match(blockedTable, /disabled=""/)
    const { AdminOfficeManagement } = await server.ssrLoadModule('/src/pages/AdminOfficeManagement.jsx')
    const management = renderToStaticMarkup(createElement(AdminOfficeManagement, { offices: [], directory: [], csrfToken: '', canEdit: false, canDirectorAssign: false }))
    assert.match(management, /placeholder="Buscar oficina por nombre o sigla"/)
    assert.match(management, /aria-label="Buscar oficina por nombre o sigla"/)
    assert.match(management, /<th>Nombre de la oficina<\/th><th>Sigla<\/th><th>Director responsable<\/th><th>Integrantes<\/th><th>Estado<\/th><th>Acciones<\/th>/)
    const { AdminUsersTable, LocalUserForm } = await server.ssrLoadModule('/src/pages/AdminUsersPage.jsx')
    const users = renderToStaticMarkup(createElement(AdminUsersTable, { users: [{
      id: 'PILOTO_fixture', name: 'Cuenta local', offices: [], origin: 'local', status: 'enabled',
    }] }))
    assert.match(users, /Usuario local/)
    assert.match(users, /Sin asignar/)
    assert.match(users, /Sin oficina asignada/)
    assert.match(users, /Ver detalle/)
    assert.match(users, /Función organizacional/)
    const devForm = renderToStaticMarkup(createElement(LocalUserForm, { minimum: 6 }))
    assert.match(devForm, /minLength="6"/i)
    assert.doesNotMatch(devForm, /Identificador en Alfresco/)
    const userForm = renderToStaticMarkup(createElement(LocalUserForm))
    assert.match(userForm, /Crear usuario local/)
    assert.match(userForm, /Mostrar contraseña temporal/)
    assert.match(userForm, /Mostrar confirmar contraseña/)
    assert.match(userForm, /Sin asignar/)

    const detail = renderToStaticMarkup(createElement(OfficeDetail, { office, canEdit: true }))
    for (const title of ['Información general', 'Estructura organizacional', 'Integrantes', 'Admisiones', 'Editar información', 'admin-office-detail-modal']) assert.ok(detail.includes(title))
    assert.doesNotMatch(detail, /GROUP_GD_DA|UUID|lease/i)
    assert.match(detail, /Sin Director asignado/)
    assert.match(detail, /Asignar Director/)
    const withoutDirector = renderToStaticMarkup(createElement(OfficeDetail, { office: { ...office, oficinaActiva: false }, canActivate: true, canDirectorAssign: true }))
    assert.doesNotMatch(withoutDirector, /Habilitar oficina/)
    assert.match(withoutDirector, /Inactiva · Pendiente de Director/)
    const pending = renderToStaticMarkup(createElement(OfficeDetail, {
      office: { ...office, directorOficina: 'fixture-director', oficinaActiva: false }, canActivate: true,
    }))
    assert.match(pending, /Habilitar oficina/)
    assert.match(pending, /Cambiar Director/)
    assert.doesNotMatch(detail, /Habilitar oficina/)
    const chart = renderToStaticMarkup(createElement(OfficeStructure, { office: { directorOficina: 'fixture-director', directorDisplayName: 'Directora de prueba' },
      members: [{ id: 'fixture-head', name: 'Jefatura de prueba' }, { id: 'unassigned', name: 'Sin asignación' }], structure: {
        directors: [{ id: 'fixture-director', displayName: 'Directora de prueba' }], units: [{ id: 'unit', name: 'Unidad de prueba', code: 'U-01' }],
        assignments: [{ unitId: 'unit', userId: 'fixture-head', laneId: 'jefes' }, { unitId: 'unit', userId: 'fixture-specialist', laneId: 'especialistas' }],
      } }))
    for (const name of ['Unidad de prueba', 'U-01', 'Jefatura de prueba', 'Especialistas · 1', 'Sin asignación organizacional', 'Sin asignación']) assert.ok(chart.includes(name))
  } finally {
    await server.close()
  }
})
