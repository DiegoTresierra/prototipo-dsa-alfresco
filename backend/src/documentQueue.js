// Process-local only. This does not serialize another process or external writer.
export function createDocumentQueue() {
  const tails = new Map()
  return async (documentId, operation, { wait = true } = {}) => {
    const previous = tails.get(documentId)
    if (previous && !wait) throw Object.assign(new Error('DOCUMENT_WRITE_BUSY'), { status: 409 })
    let release
    const next = new Promise((resolve) => { release = resolve })
    tails.set(documentId, next)
    await previous
    try { return await operation() } finally {
      release()
      if (tails.get(documentId) === next) tails.delete(documentId)
    }
  }
}

// Shared by all in-process writers that update a document envelope. Pilot
// leases still provide cross-process exclusivity; this queue prevents two
// services in the same BFF from overwriting each other's envelope changes.
const queueDocument = createDocumentQueue()
export const documentMutationQueue = (documentId, operation, options) => queueDocument(documentId.toLowerCase(), operation, options)
