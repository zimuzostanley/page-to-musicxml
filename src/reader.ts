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
  const worker = new Worker('./omr-worker.js', { type: 'module' })
  const score = new Score()
  const progress = new Map<string, number>()
  try {
    return await new Promise<Score>((resolve, reject) => {
      let index = from
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      worker.onerror = () =>
        reject(Error('Could not start the scanner. Check your connection and try again.'))
      const label = () => 'Reading page ' + index + ' of ' + to
      async function readPage() {
        status(label())
        const image = await (await pages.read(index)).arrayBuffer()
        signal.throwIfAborted()
        worker.postMessage({ type: 'recognise', id: index, image }, [image])
      }
      worker.onmessage = ({ data }: MessageEvent<Message>) => {
        try {
          switch (data.type) {
            case 'progress': {
              if (data.stage === 'retry') {
                status('Retrying download')
                break
              }
              progress.set(data.name, data.loaded)
              const fraction = Array.from(progress.values()).reduce((a, b) => a + b, 0) / data.total
              status('Downloading models ' + Math.round(fraction * 100) + '%', fraction)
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
              else reject(Error('Could not read page ' + index + '. Try a clearer image or a shorter PDF.'))
              break
            }
            case 'result':
              if (data.id !== index) throw Error('Unexpected page order. Try scanning a single page.')
              score.append(data.xml, index)
              if (++index > to) resolve(score)
              else void readPage().catch(reject)
          }
        } catch (error) {
          reject(error)
        }
      }
      status('Starting scanner')
      worker.postMessage(readerOptions(navigator, processor))
    })
  } finally {
    worker.terminate()
  }
}
