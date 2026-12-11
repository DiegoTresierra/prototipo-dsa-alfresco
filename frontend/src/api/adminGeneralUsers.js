import { apiFetch } from './client'

export async function fetchAllAdminGeneralUsers(search = '') {
  const term = String(search || '').trim()
  if (term && term.length < 2) return []

  const users = []
  const knownIds = new Set()
  let skip = 0
  let pages = 0
  for (;;) {
    const params = new URLSearchParams({ skip: String(skip), limit: '100' })
    if (term) params.set('search', term)
    const response = await apiFetch('/api/admin/general/users?' + params, { credentials: 'include' })
    const body = await response.json().catch(() => ({}))
    if (!response.ok) {
      const error = new Error(body.error || 'No se pudo consultar el directorio de usuarios.')
      error.code = body.error
      throw error
    }
    if (!Array.isArray(body.users) || body.next !== null && !Number.isSafeInteger(body.next)) {
      throw new Error('El directorio devolvió una paginación no válida.')
    }
    for (const user of body.users) {
      if (user?.id && !knownIds.has(user.id)) {
        knownIds.add(user.id)
        users.push(user)
      }
    }
    if (body.next === null) return users
    if (body.next <= skip || body.next > 1_000_000 || !body.users.length || ++pages >= 100) {
      throw new Error('No se pudo completar la carga de todos los usuarios; prueba con una búsqueda más específica.')
    }
    skip = body.next
  }
}
