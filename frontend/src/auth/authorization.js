export function getDashboardRoleId(session) {
  if (session?.authorizationStatus !== 'active' || !session.roleId) return null
  if (session.roleId === 'admin-general') return session.functionalRole === 'administrador-general' ? 'admin-general' : null
  const role = session.functionalRole
  if (!['direccion', 'jefe-unidad', 'especialista'].includes(role) || !session.dependency) return null
  const profile = role === 'direccion' ? 'director' : role
  return session.roleId === profile + '-' + session.dependency.toLowerCase() || session.roleId === profile ? profile : null
}
