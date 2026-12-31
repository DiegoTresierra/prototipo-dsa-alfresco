import test from 'node:test'
import assert from 'node:assert/strict'
import { getDashboardRoleId } from './authorization.js'
import { roleDefinitions } from '../config/roles.js'

test('the same three menus serve every office and reject conflicting profiles', () => {
  for (const dependency of ['DTI', 'DSA', 'TST']) {
    for (const functionalRole of ['direccion', 'jefe-unidad', 'especialista']) {
      const profile = functionalRole === 'direccion' ? 'director' : functionalRole
      const session = { authorizationStatus: 'active', dependency, functionalRole, roleId: profile + '-' + dependency.toLowerCase() }
      assert.equal(getDashboardRoleId(session), profile)
      const ids = roleDefinitions[profile].menu.map(item => item.id)
      assert.ok(ids.includes('documentos-enviados') && ids.includes('documentos-recibidos'))
      assert.equal(ids.includes('gestion-jerarquia'), profile === 'director')
      assert.equal(ids.includes('derivaciones-enviadas'), profile === 'jefe-unidad')
      assert.equal(ids.includes('mis-asignaciones'), profile === 'especialista')
      assert.ok(ids.includes('mis-documentos'))
      assert.equal(getDashboardRoleId({ ...session, dependency: 'OTHER' }), null)
      assert.equal(getDashboardRoleId({ ...session, authorizationStatus: 'ambiguous' }), null)
    }
  }
  assert.equal(getDashboardRoleId({ authorizationStatus: 'active', roleId: 'admin-general',
    functionalRole: 'administrador-general' }), 'admin-general')
  assert.ok(roleDefinitions['admin-general'].menu.every(item => item.id !== 'mis-documentos'))
  assert.equal(getDashboardRoleId({ authorizationStatus: 'active', functionalRole: 'colaborador', roleId: 'colaborador-dti', dependency: 'DTI' }), null)
})
