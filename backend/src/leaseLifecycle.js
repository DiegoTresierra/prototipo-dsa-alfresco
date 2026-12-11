export function createLeaseLifecycle(onCleanupError = () => {}) {
  const cleanups = []
  let released = false

  return {
    register(cleanup) {
      if (typeof cleanup !== 'function') return cleanup
      if (released) {
        try { cleanup() } catch (error) { onCleanupError(error) }
        return cleanup
      }
      cleanups.push(cleanup)
      return cleanup
    },
    releaseAll() {
      if (released) return
      released = true
      for (const cleanup of cleanups.reverse()) {
        try { cleanup() } catch (error) { onCleanupError(error) }
      }
      cleanups.length = 0
    },
  }
}
