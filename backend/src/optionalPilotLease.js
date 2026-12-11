export function acquireOptionalPilotLease(acquire, onUnavailable = () => {}) {
  try { return { release: acquire(), ready: true } }
  catch (error) {
    onUnavailable(error)
    return { release: () => {}, ready: false, error }
  }
}
