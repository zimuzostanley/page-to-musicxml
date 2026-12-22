import { checkpoints } from './checkpoints.js'
import type { Pages } from './pages.js'
import { Score } from './score.js'

type Message =
  | { type: 'ready' }
  | { type: 'progress'; stage: 'download'; name: string; loaded: number; total: number }
  | { type: 'progress'; stage: 'retry' }
  | { type: 'result'; id: number; xml: string }
  | { type: 'error'; msg: string }
  | { type: 'log'; msg: string }

type Device = Pick<Navigator, 'userAgent' | 'platform' | 'maxTouchPoints'>

type Processor = 'cpu' | 'gpu'

export function readerOptions(device: Device, processor?: Processor) {
  const { userAgent, platform, maxTouchPoints } = device
  const ios = /iPhone|iPad|iPod/.test(userAgent) || (platform === 'MacIntel' && maxTouchPoints > 1)
  // Even in a worker, WebGPU inference can compete with the phone's screen compositor.
  const mobile = ios || /Android|Mobile/i.test(userAgent)
  const noGpu = processor ? processor === 'cpu' : mobile
  return { type: 'init', lowMemory: true, oneByOne: true, ios, noGpu }
}

export async function scan(
  pages: Pages,
  from: number,
  to: number,
  signal: AbortSignal,
  status: (label: string, fraction?: number) => void,
  processor?: Processor,
) {
  signal.throwIfAborted()
  const score = new Score()
  const key = pages.fingerprint && to > from ? [pages.fingerprint, from, to].join('/') : undefined
  const saved = key ? await checkpoints(key).catch(() => undefined) : undefined
  let index = from
  let worker: Worker | undefined
  let recovery: Worker | undefined
  try {
    for (const previous of saved?.pages ?? []) {
      if (previous.page !== index || index > to) break
      score.append(previous.xml, index++)
    }
    signal.throwIfAborted()
    if (index > to) return score
    const reader = new Worker('./omr-worker.js', { type: 'module' })
    worker = reader
    const progress = new Map<string, number>()
    return await new Promise<Score>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      reader.onerror = () =>
        reject(Error('Could not start the scanner. Check your connection and try again.'))
      const label = () => 'Reading page ' + index + ' of ' + to
      let original: Blob
      let retried = false
      let missingStaff = false
      const unreadable = () =>
        Error('Could not read page ' + index + '. Try a closer photo or a smaller crop.')
      async function recognise(blob: Blob) {
        const image = await blob.arrayBuffer()
        signal.throwIfAborted()
        reader.postMessage({ type: 'recognise', id: index, image }, [image])
      }
      async function readPage() {
        status(label())
        original = await pages.read(index)
        retried = false
        await recognise(original)
      }
      // Never substitute a guessed rhythm for one page in a pitched work.
      // Keep the initialized recognizer alive for one contrast-corrected retry.
      function retry(noStaff: boolean) {
        signal.throwIfAborted()
        if (retried && (!missingStaff || !noStaff || pages.count !== 1)) return reject(unreadable())
        missingStaff = noStaff
        if (!('OffscreenCanvas' in window)) return reject(unreadable())
        status(retried ? 'Checking rhythm' : 'Improving contrast on page ' + index)
        const task = new Worker('./recovery-worker.js', { type: 'module' })
        recovery = task
        task.onerror = () => reject(unreadable())
        task.onmessage = ({ data }: MessageEvent<Blob | string | undefined>) => {
          task.terminate()
          recovery = undefined
          if (signal.aborted) return
          if (data instanceof Blob && !retried) {
            retried = true
            status('Retrying page ' + index)
            void recognise(data).catch(reject)
          } else if (typeof data === 'string' && retried) {
            void acceptPage(data).catch(reject)
          } else reject(unreadable())
        }
        task.postMessage({ blob: original, rhythmOnly: retried })
      }
      async function acceptPage(xml: string) {
        score.append(xml, index)
        // Commit each page before advancing. If storage is full, the current
        // scan still finishes in memory and earlier checkpoints stay intact.
        if (saved) await saved.save(index, xml).catch(() => {})
        signal.throwIfAborted()
        if (++index > to) resolve(score)
        else await readPage()
      }
      reader.onmessage = ({ data }: MessageEvent<Message>) => {
        try {
          switch (data.type) {
            case 'progress': {
              if (data.stage === 'retry') {
                status('Retrying download')
                break
              }
              progress.set(data.name, data.loaded)
              const fraction = Array.from(progress.values()).reduce((a, b) => a + b, 0) / data.total
              // The worker reports progress for both cached chunks and network transfers.
              status('Loading models ' + Math.round(fraction * 100) + '%', fraction)
              break
            }
            case 'ready':
              void readPage().catch(reject)
              break
            case 'log': {
              const staff = /inference on staff image (\d+)/.exec(data.msg)
              if (staff) status(label() + ', staff ' + (Number(staff[1]) + 1))
              break
            }
            case 'error': {
              const error = data.msg
              if (/fetch|network|connection|download|compileStreaming/i.test(error))
                reject(Error('Download interrupted. Try again to resume.'))
              else if (/storage|cache|quota/i.test(error))
                reject(Error('The scanner needs browser storage. Allow site data or free some space.'))
              else if (/no staff|no stave|no system/i.test(error)) retry(true)
              else reject(unreadable())
              break
            }
            case 'result':
              if (data.id !== index) throw Error('Unexpected page order. Try scanning a single page.')
              if (!/<pitch[ >]/.test(data.xml)) retry(false)
              else void acceptPage(data.xml).catch(reject)
          }
        } catch (error) {
          reject(error)
        }
      }
      status(index === from ? 'Starting scanner' : 'Resuming page ' + index + ' of ' + to)
      reader.postMessage(readerOptions(navigator, processor))
    })
  } finally {
    recovery?.terminate()
    worker?.terminate()
    if (saved) {
      if (index > to || (signal.aborted && signal.reason === 'cancel')) await saved.clear().catch(() => {})
      saved.close()
    }
  }
}
