interface PDFPage {
  getViewport(options: { scale: number }): { width: number; height: number }
  render(options: { canvas: HTMLCanvasElement; viewport: unknown; intent: 'print' }): {
    promise: Promise<void>
  }
  cleanup(): void
}
interface PDFDocument {
  numPages: number
  getPage(index: number): Promise<PDFPage>
}
export interface Pages {
  count: number
  fingerprint?: string
  read(index: number): Promise<Blob>
  close(): void
}
export async function openPages(file: File): Promise<Pages> {
  if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') {
    if (
      !file.type.startsWith('image/') &&
      !/\.(jpe?g|png|webp|heif|heic|avif|gif|bmp|tiff?)$/i.test(file.name)
    )
      throw Error('Choose a PDF or photo.')
    const image = new Image()
    image.src = URL.createObjectURL(file)
    let raster: Blob = file
    try {
      await image.decode()
      // Convert other browser-readable formats to a single, opaque PNG.
      if (
        !['image/jpeg', 'image/png'].includes(file.type) ||
        Math.max(image.naturalWidth, image.naturalHeight) > 3800
      ) {
        const scale = Math.min(1, 3200 / Math.max(image.naturalWidth, image.naturalHeight))
        const canvas = document.createElement('canvas')
        canvas.width = Math.round(scale * image.naturalWidth)
        canvas.height = Math.round(scale * image.naturalHeight)
        const context = canvas.getContext('2d')
        if (!context) throw Error('No canvas')
        context.fillStyle = 'white'
        context.fillRect(0, 0, canvas.width, canvas.height)
        context.drawImage(image, 0, 0, canvas.width, canvas.height)
        raster = await new Promise<Blob>((resolve, reject) =>
          canvas.toBlob((blob) => (blob ? resolve(blob) : reject())),
        )
        canvas.width = canvas.height = 0
      }
    } catch {
      throw Error('This browser could not read that photo. Try a JPEG or PNG.')
    } finally {
      URL.revokeObjectURL(image.src)
    }
    return { count: 1, read: async () => raster, close() {} }
  }
  const base = new URL('./lib/pdfjs-dist@6.4.299/', import.meta.url)
  const pdf = await import(new URL('build/pdf.min.mjs', base).href)
  pdf.GlobalWorkerOptions.workerSrc = new URL('build/pdf.worker.min.mjs', base).href
  const data = new Uint8Array(await file.arrayBuffer())
  const digest = await crypto.subtle.digest('SHA-256', data)
  const fingerprint = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  )
  const task = pdf.getDocument({
    data,
    wasmUrl: new URL('wasm/', base).href,
    isEvalSupported: false,
    useSystemFonts: true,
    enableXfa: false,
  })
  const doc: PDFDocument = await task.promise.catch(async () => {
    await task.destroy()
    throw Error('Could not read this PDF. Check that it opens without a password.')
  })
  return {
    count: doc.numPages,
    fingerprint,
    close: () => {
      void task.destroy()
    },
    async read(index) {
      const page = await doc.getPage(index)
      const canvas = document.createElement('canvas')
      try {
        const size = page.getViewport({ scale: 1 })
        const viewport = page.getViewport({ scale: 2030 / Math.max(size.width, size.height) })
        canvas.width = Math.ceil(viewport.width)
        canvas.height = Math.ceil(viewport.height)
        // PDF.js display rendering waits for animation frames, which stop
        // when the host hides the scanner. Print rendering runs offscreen.
        await page.render({ canvas, viewport, intent: 'print' }).promise
        return await new Promise<Blob>((resolve, reject) =>
          canvas.toBlob(
            (blob) => (blob ? resolve(blob) : reject(Error('Could not render this page.'))),
            'image/png',
          ),
        )
      } finally {
        page.cleanup()
        canvas.width = canvas.height = 0
      }
    },
  }
}
