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
    const table = renderToStaticMarkup(createElement(OfficeTable, { rows: [office, other], counts: { DA: 3 }, search: 'admis' }))
    assert.match(table, /<table/)
    assert.match(table, /Admisiones/)
    assert.doesNotMatch(table, /Otra oficina/)
    assert.match(table, /Ver y administrar oficina/)
    assert.match(table, /Eliminar oficina y grupo/)
    const { AdminUsersTable, LocalUserForm } = await server.ssrLoadModule('/src/pages/AdminUsersPage.jsx')
    const users = renderToStaticMarkup(createElement(AdminUsersTable, { users: [{
      id: 'PILOTO_fixture', name: 'Cuenta local', offices: [], origin: 'local', status: 'enabled',
    }] }))
    assert.match(users, /Usuario local/)
    assert.match(users, /Sin asignar/)
    assert.match(users, /Sin función/)
    const userForm = renderToStaticMarkup(createElement(LocalUserForm))
    assert.match(userForm, /Crear usuario local/)
    assert.match(userForm, /Mostrar contraseña temporal/)
    assert.match(userForm, /Mostrar confirmar contraseña/)
    assert.match(userForm, /Sin asignar/)

    const detail = renderToStaticMarkup(createElement(OfficeDetail, { office, canEdit: true }))
    for (const title of ['Información general', 'Estructura organizacional', 'Integrantes', 'GROUP_GD_DA', 'Editar información']) assert.ok(detail.includes(title))
    const chart = renderToStaticMarkup(createElement(OfficeStructure, { structure: { directors: [], units: [{ id: 'unit', name: 'Unidad de prueba' }],
      assignments: [{ unitId: 'unit', userId: 'fixture-head', laneId: 'jefes' }, { unitId: 'unit', userId: 'fixture-specialist', laneId: 'especialistas' }] } }))
    for (const name of ['Unidad de prueba', 'Jefatura: fixture-head', 'Especialista: fixture-specialist']) assert.ok(chart.includes(name))
  } finally {
    await server.close()
  }
})
