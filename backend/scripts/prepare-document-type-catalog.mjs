import fs from 'node:fs'
import { config } from '../src/config.js'
import { documentTypeCatalog } from '../src/documentTypeCatalog.js'
import { planDocumentTypeCatalog } from '../src/documentTypeCatalogPlan.js'

const args = process.argv.slice(2)
const apply = args.includes('--apply')
if (args.some(arg => arg !== '--apply')) throw new Error('UNSUPPORTED_ARGUMENT')
if (config.alfrescoTarget !== 'https://alfresco-dev.uandina.edu.pe') throw new Error('MODEL_TARGET_NOT_DEV')
const modelAuthorization = process.env.ALFRESCO_MODEL_AUTHORIZATION
if (apply && !modelAuthorization) throw new Error('MODEL_ADMIN_AUTHORIZATION_REQUIRED: configure an existing DEV model-admin credential locally')
const service = config.distributionService
if (!service.username || !service.password) throw new Error('MODEL_READ_CREDENTIALS_REQUIRED')
const authorization = modelAuthorization || `Basic ${Buffer.from(`${service.username}:${service.password}`).toString('base64')}`
const base = `${config.alfrescoTarget}/alfresco/api/-default-/private/alfresco/versions/1/cmm/gd_uac`
const publicApi = `${config.alfrescoTarget}/alfresco/api/-default-/public/alfresco/versions/1`
async function request(path, method = 'GET', body) {
  const response = await fetch(`${base}${path}`, {
    method, redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { Authorization: authorization, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  if (!response.ok) throw new Error(`MODEL_REQUEST_FAILED:${method}:${response.status}`)
  return response.json()
}
if (apply) {
  const identityResponse = await fetch(`${publicApi}/people/-me-`, {
    method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { Authorization: modelAuthorization, Accept: 'application/json' },
  })
  if (!identityResponse.ok) throw new Error(`MODEL_ADMIN_IDENTITY_FAILED:${identityResponse.status}`)
  const identity = (await identityResponse.json())?.entry
  if (!identity?.id || identity.enabled !== true || identity.capabilities?.isAdmin !== true) {
    throw new Error('MODEL_ADMIN_IDENTITY_REQUIRED')
  }
}
const values = JSON.parse(fs.readFileSync(new URL('../alfresco-model/gd-document-types.json', import.meta.url), 'utf8'))
const model = (await request('?select=all')).entry
const aspect = (await request('/aspects/clasificacion')).entry
const plan = planDocumentTypeCatalog(model, aspect, values)
console.log(JSON.stringify({ mode: apply ? 'apply' : 'GET-only', model: model.name, status: model.status,
  target: config.alfrescoTarget, changed: plan.changed, types: plan.values.map(({ value, label }) => ({ value, label })) }, null, 2))
if (!apply || !plan.changed) {
  console.log(apply ? 'Catalog already matches; no CMM write was needed.' : 'No changes made.')
} else {
  const originalProperties = aspect.properties.filter(property => property.name !== 'tipoDocumental')
  await request('/aspects/clasificacion?select=props', 'PUT', { name: 'clasificacion', properties: plan.properties })
  const after = (await request('/aspects/clasificacion')).entry
  const actual = after.properties.find(property => property.name === 'tipoDocumental')
  const catalog = documentTypeCatalog({ properties: { 'gd:tipoDocumental': actual } })
  if (JSON.stringify(catalog) !== JSON.stringify(plan.values)) throw new Error('DOCUMENT_TYPE_CATALOG_VERIFICATION_FAILED')
  for (const original of originalProperties) {
    if (JSON.stringify(after.properties.find(property => property.name === original.name)) !== JSON.stringify(original)) {
      throw new Error('DOCUMENT_TYPE_MODEL_UNRELATED_PROPERTY_CHANGED')
    }
  }
  const runtime = await fetch(`${config.alfrescoTarget}/alfresco/service/api/classes/gd_clasificacion`, {
    method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { Authorization: authorization, Accept: 'application/json' },
  })
  if (!runtime.ok) throw new Error(`DOCUMENT_TYPE_RUNTIME_VERIFICATION_FAILED:${runtime.status}`)
  const runtimeCatalog = documentTypeCatalog(await runtime.json())
  if (JSON.stringify(runtimeCatalog) !== JSON.stringify(plan.values)) throw new Error('DOCUMENT_TYPE_RUNTIME_CATALOG_MISMATCH')
  console.log('The CMM and runtime catalogs match; existing classification properties were preserved.')
}
