import { contrast, rhythmXML } from './rhythm.js'

async function recover(blob: Blob, rhythmOnly: boolean) {
  const image = await createImageBitmap(blob)
  try {
    const scale = Math.min(1, 2100 / Math.max(image.width, image.height))
    const w = Math.max(1, Math.round(image.width * scale)),
      h = Math.max(1, Math.round(image.height * scale))
    const canvas = new OffscreenCanvas(w, h)
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, w, h)
    ctx.drawImage(image, 0, 0, w, h)
    const raw = ctx.getImageData(0, 0, w, h)
    const gray = new Uint8Array(w * h)
    const data = raw.data
    for (let i = 0; i < gray.length; i++)
      gray[i] = (data[i * 4]! + 2 * data[i * 4 + 1]! + data[i * 4 + 2]!) / 4
    const ink = contrast(gray, w, h)
    if (rhythmOnly) return rhythmXML(ink)
    // Suppress uneven lighting and increase local contrast without discarding thin staff lines.
    for (let i = 0; i < gray.length; i++) {
      const value = 255 - Math.max(0, ink.pixels[i]! - 8) * 2
      data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = value
    }
    ctx.putImageData(raw, 0, 0)
    return canvas.convertToBlob()
  } finally {
    image.close()
  }
}
self.onmessage = ({ data }: MessageEvent<{ blob: Blob; rhythmOnly: boolean }>) => {
  void recover(data.blob, data.rhythmOnly).then(
    (result) => self.postMessage(result),
    () => self.postMessage(undefined),
  )
}
