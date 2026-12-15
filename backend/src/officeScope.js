import { AsyncLocalStorage } from 'node:async_hooks'

// Shared pure contracts use the same immutable-by-convention office snapshot as the request.
const context = new AsyncLocalStorage()
const legacy = { DTI: {}, DSA: {} }
export const officeContext = () => context.getStore()
export const withOfficeScope = (snapshot, work) => context.run(snapshot, work)
export const officeCodes = () => Object.keys(officeContext()?.officeInboxNodeIds || legacy)
export const officeCode = value => typeof value === 'string' && officeCodes().includes(value)
export const officeKey = value => typeof value === 'string' && value === value.toLowerCase() && officeCode(value.toUpperCase())
export const validAcronym = code => typeof code === 'string' && /^[A-Z][A-Z0-9]{0,15}$/.test(code) &&
  !['DIRECCION', 'ESPECIALISTA', 'ADMIN', 'CONSTRUCTOR'].includes(code)
