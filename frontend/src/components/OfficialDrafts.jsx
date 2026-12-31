/* eslint-disable react/prop-types */
export function OfficialDrafts({ items, onRefresh, onSelect, busy, error, writesEnabled, formalizationEnabled }) {
  return <>
    <button type="button" className="button-secondary" onClick={onRefresh} disabled={busy}>Actualizar borradores</button>
    {busy && <p role="status">Consultando borradores…</p>}
    {error && <p role="alert">{error}</p>}
    {!busy && !error && items?.length === 0 && <p>No tienes borradores registrados.</p>}
    {!!items?.length && <ul className="document-drafts-list">{items.map(draft => <li key={draft.id}>
      <div><strong>{draft.title}</strong><small>{draft.status === 'DRAFT' ? draft.documentType : 'Con registro de numeración'}</small></div>
      {((writesEnabled && draft.canEdit && draft.status === 'DRAFT') || (formalizationEnabled && draft.canFormalize)) &&
        <button type="button" className="button-secondary" disabled={busy} onClick={() => onSelect(draft)}>
          {draft.status === 'DRAFT' ? 'Abrir borrador' : 'Verificar formalización'}
        </button>}
    </li>)}</ul>}
  </>
}
