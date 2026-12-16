export function syncAdminAuditDialog(dialog, hasSelection, focusCloseButton) {
  if (hasSelection && dialog && !dialog.open) {
    dialog.showModal()
    focusCloseButton?.()
  } else if (!hasSelection && dialog?.open) {
    dialog.close()
  }
}

export function handleAdminAuditDialogCancel(event, closeDetail) {
  event.preventDefault()
  closeDetail()
}
