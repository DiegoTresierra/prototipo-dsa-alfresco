import { useEffect, useId, useRef } from 'react'

/* eslint-disable react/prop-types */
export function DocumentResultDialog({ title, heading, message, kind, facts = [], action = 'Aceptar', onClose, children }) {
  const ref = useRef(null)
  const id = useId()
  useEffect(() => {
    if (!ref.current.open) ref.current.showModal()
  }, [])
  return <dialog ref={ref} className="document-result-dialog" aria-labelledby={id} onCancel={event => {
    event.preventDefault()
    onClose()
  }}>
    <header className="document-result-dialog__header"><h2 id={id}>{title}</h2></header>
    <div className="document-result-dialog__body">
      {kind && <div className="document-result-dialog__result">
        <span aria-hidden="true" className={'document-result-dialog__icon is-' + kind}>{kind === 'success' ? '✓' : '!'}</span>
        <strong>{heading}</strong>
      </div>}
      {message && <p>{message}</p>}
      {facts.some(([, value]) => value) && <dl>{facts.filter(([, value]) => value).map(([label, value]) =>
        <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
      {children}
      <div className="form-actions"><button type="button" className={kind === 'success' ? 'button-primary' : 'button-secondary'}
        onClick={onClose}>{action}</button></div>
    </div>
  </dialog>
}
