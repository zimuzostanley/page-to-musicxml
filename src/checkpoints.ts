// Temporary recognition results belong to this browser. Never store the PDF
// here or identify it by filename. Different revisions can have the same name.
type SavedPage = { document: string; page: number; xml: string; saved: number }
const lifetime = 24 * 60 * 60 * 1000

function openStore(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('musicxml-checkpoints', 1)
    req.onupgradeneeded = () => {
      const pages = req.result.createObjectStore('pages', { keyPath: ['document', 'page'] })
      pages.createIndex('saved', 'saved')
    }
    req.onerror = () => reject(req.error)
    req.onsuccess = () => resolve(req.result)
  })
}

export async function checkpoints(document: string) {
  const db = await openStore()
  const range = IDBKeyRange.bound([document, 1], [document, Number.MAX_SAFE_INTEGER])
  function update(action: (store: IDBObjectStore) => void) {
    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction('pages', 'readwrite')
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error)
      action(tx.objectStore('pages'))
    })
  }
  try {
    await update((store) => {
      const expired = IDBKeyRange.upperBound(Date.now() - lifetime)
      const cursor = store.index('saved').openKeyCursor(expired)
      cursor.onsuccess = () => {
        if (!cursor.result) return
        store.delete(cursor.result.primaryKey)
        cursor.result.continue()
      }
    })
    const pages = await new Promise<SavedPage[]>((resolve, reject) => {
      const req = db.transaction('pages').objectStore('pages').getAll(range)
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    return {
      pages,
      save: (page: number, xml: string) =>
        update((store) => store.put({ document, page, xml, saved: Date.now() } satisfies SavedPage)),
      clear: () => update((store) => store.delete(range)),
      close: () => db.close(),
    }
  } catch (error) {
    db.close()
    throw error
  }
}
