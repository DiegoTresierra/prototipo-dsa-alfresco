import { useEffect, useState } from 'react'
export function useDeadlineClock() {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const cadence = 15_000
    let timer
    function refresh() {
      clearTimeout(timer)
      const current = Date.now()
      setNow(current)
      // Align refreshes to the wall clock so an open tab includes midnight in Lima.
      timer = setTimeout(refresh, cadence - (current % cadence))
    }
    refresh()
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])
  return now
}
