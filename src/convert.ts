import { enableCache } from './cache.js'
import { openPages } from './pages.js'
import { scan } from './reader.js'

// A single File in, a single File or DOMException out. No remote URLs, callbacks or account data.
async function convert(source: File, port: MessagePort) {
  const state = document.querySelector('p')
  const progress = document.querySelector('progress')
  const time = document.querySelector('time')
  const started = performance.now()
  const timer = window.setInterval(() => {
    const seconds = Math.floor((performance.now() - started) / 1000)
    if (time) time.textContent = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
  }, 1000)
  const control = new AbortController()
  port.onmessage = ({ data }) => {
    if (data === 'cancel') control.abort('cancel')
  }
  window.addEventListener('pagehide', () => control.abort(), { once: true })
  try {
    const pages = await openPages(source)
    try {
      enableCache()
      const processor = location.hash.slice(1)
      const score = await scan(
        pages,
        1,
        pages.count,
        control.signal,
        (text, fraction) => {
          if (state) state.textContent = text
          if (!progress) return
          if (fraction === undefined) progress.removeAttribute('value')
          else progress.value = fraction
        },
        processor === 'cpu' || processor === 'gpu' ? processor : undefined,
      )
      const title = source.name.replace(/\.[^.]*$/, '') || 'Score'
      const xml = score.export(title)
      port.postMessage(new File([xml], title + '.musicxml', { type: xml.type }))
    } finally {
      pages.close()
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Could not read this page.'
    const offline = /failed to fetch|networkerror|module script/i.test(message)
    port.postMessage(
      new DOMException(offline ? 'Connect to finish downloading the scanner.' : message, 'DataError'),
    )
  } finally {
    clearInterval(timer)
    port.close()
  }
}

function accept(event: MessageEvent<unknown>) {
  const port = event.ports[0]
  if (event.source !== parent || !port || !(event.data instanceof File)) return
  window.removeEventListener('message', accept)
  port.postMessage(null)
  void convert(event.data, port)
}
if (parent !== window) window.addEventListener('message', accept)
else location.replace('./')
