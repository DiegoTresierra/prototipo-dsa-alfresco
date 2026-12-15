const active = new Map()

export function trackAdminGeneralInFlight(operation) {
  const token = Symbol('admin-general-operation')
  active.set(token, operation)
  let released = false
  return () => {
    if (released) return
    released = true
    active.delete(token)
  }
}

export function listAdminGeneralInFlight() {
  return [...active.values()].map(operation => ({ ...operation }))
}
