import { apiFetch } from './client'

const endpoint = '/api/documents/official-drafts'
const errors = {
  OFFICIAL_DRAFT_POLICY_OR_VERSION_CHANGED: 'El borrador cambió. Consulta la versión actual.',
  OFFICIAL_DRAFT_CONTENT_UNCHANGED: 'El borrador ya contiene estos datos.',
  OFFICIAL_DRAFT_SCOPE_DENIED: 'Tu sesión no tiene acceso a este borrador.',
  OFFICIAL_DRAFT_FOLDER_FORBIDDEN: 'Tu cuenta no puede guardar en la carpeta de borradores.',
  OFFICIAL_DRAFT_WRITES_DISABLED: 'El guardado de borradores no está habilitado para tu sesión.',
  NUMBERING_RETRY_CONFLICT: 'Ya hay una formalización con otros datos para esta versión.',
  NUMBERING_RESULT_UNCERTAIN: 'La formalización sigue pendiente de confirmación.',
  OFFICIAL_DRAFT_KEY_CONFLICT: 'Para comprobar el borrador, conserva los datos y el PDF del intento original.',
}

export async function draftRequest(path, options) {
  let response
  try { response = await apiFetch(endpoint + path, { credentials: 'include', cache: 'no-store', ...options }) }
  catch { throw Object.assign(new Error('No se pudo consultar el resultado en Alfresco.'), { uncertain: Boolean(options?.method) }) }
  const data = await response.json().catch(() => ({}))
  if (!response.ok || (path === '/formalize' ? !data.officialEmission : data.persistence !== 'alfresco')) {
    if (data.error) console.warn('[Borradores]', data.error)
    throw Object.assign(new Error(errors[data.error] || 'No se pudo verificar la operación de borradores.'), {
      uncertain: Boolean(options?.method && (response.ok || response.status >= 500 || data.uncertain ||
        /UNCERTAIN|KEY_CONFLICT|NUMBERING_RETRY_CONFLICT/.test(data.error || ''))),
    })
  }
  return data
}
