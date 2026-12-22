import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'

let browser, server, site
before(async () => {
  server = createServer(async (req, res) => {
    const name = new URL(req.url, 'http://localhost').pathname.slice(1) || 'index.html'
    if (name === 'host.html') {
      res.setHeader('Content-Type', 'text/html')
      res.end('<main></main>')
      return
    }
    try {
      const body = await readFile(new URL('../dist/' + name, import.meta.url))
      res.setHeader(
        'Content-Type',
        { js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', html: 'text/html' }[
          name.split('.').at(-1)
        ] ?? 'application/octet-stream',
      )
      res.end(body)
    } catch {
      res.writeHead(404).end()
    }
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  site = 'http://127.0.0.1:' + server.address().port + '/'
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE })
})
after(async () => {
  await browser?.close()
  server?.close()
})

test('multi-page output keeps durations, bar numbers and staff changes honest', async () => {
  const page = await browser.newPage()
  await page.goto(site)
  const result = await page.evaluate(async () => {
    const { Score } = await import('./score.js')
    const xml = (staves, duration) =>
      '<score-partwise><work><work-title/></work><part id="P1"><measure number="1"><attributes><divisions>2</divisions><staves>' +
      staves +
      '</staves><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note><pitch><step>C</step><octave>4</octave></pitch><duration>' +
      duration +
      '</duration></note></measure></part></score-partwise>'
    const score = new Score()
    score.append(xml(2, 8), 1)
    score.append(xml(2, 10), 2)
    const failures = []
    for (const content of [xml(1, 8), '<invalid>', '<score-partwise/>']) {
      try {
        score.append(content, 3)
      } catch (e) {
        failures.push(e.message)
      }
    }
    const text = await score.export('A & B').text()
    return { bars: score.bars, failures, issues: score.issues, text }
  })
  assert.equal(result.bars, 2)
  assert.equal(result.failures.length, 3)
  assert.equal(result.issues.length, 1)
  assert.match(result.issues[0], /bar 2/)
  assert.match(result.text, /A &amp; B/)
  assert.match(result.text, /measure number="2".+<duration>10/)
  await page.close()
})

test('no model loads before scanning, unreadable images can be replaced', async () => {
  const page = await browser.newPage({ viewport: { width: 320, height: 640 } })
  const requests = []
  page.on('request', (r) => requests.push(r.url()))
  await page.goto(site)
  await page.setInputFiles('#file', {
    name: 'bad.jpg',
    mimeType: 'image/jpeg',
    buffer: Buffer.from('invalid'),
  })
  await page.waitForFunction(() => document.querySelector('#state').textContent.includes('JPEG'))
  assert.equal(await page.locator('#file').inputValue(), '')
  assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true)
  assert.equal(
    requests.some((url) => url.includes('/models/')),
    false,
  )
  await page.close()
})

test('the embedded converter accepts only a local file and answers on the supplied port', async () => {
  const page = await browser.newPage()
  await page.goto(site)
  const values = await page.evaluate(async () => {
    const frame = document.createElement('iframe')
    frame.src = './convert.html'
    const loaded = new Promise((resolve) => (frame.onload = resolve))
    document.body.append(frame)
    await loaded
    const { port1, port2 } = new MessageChannel()
    const events = []
    const finished = new Promise((resolve) => {
      port1.onmessage = ({ data }) => {
        events.push(data === null ? 'received' : data.name)
        if (events.length === 2) resolve(events)
      }
    })
    frame.contentWindow.postMessage('https://invalid.example/', location.origin)
    frame.contentWindow.postMessage(new File([''], 'bad.txt'), location.origin, [port2])
    return finished
  })
  assert.deepEqual(values, ['received', 'DataError'])
  await page.close()
})

test('the offline converter reopens after the first install without copying input files into the cache', async () => {
  const context = await browser.newContext()
  try {
    const page = await context.newPage()
    await page.goto(site)
    const keys = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.register('./offline.js')
      const worker = registration.installing
      if (worker) {
        await new Promise((resolve, reject) => {
          worker.onstatechange = () => {
            if (worker.state === 'activated') resolve()
            if (worker.state === 'redundant') reject(Error('Install failed'))
          }
        })
      }
      const name = (await caches.keys()).find((name) => name.startsWith('page-to-musicxml-static-'))
      return (await (await caches.open(name)).keys()).map((req) => req.url)
    })
    assert.ok(keys.includes(site + 'convert.html'))
    assert.ok(keys.includes(site + 'omr/partsong_omr.wasm'))
    assert.equal(
      keys.some((key) => key.includes('/models/') || key.startsWith('blob:')),
      false,
    )
    await page.close()
    await context.setOffline(true)
    const next = await context.newPage()
    await next.goto(site)
    assert.equal(await next.title(), 'Page to MusicXML')
    for (const mode of ['cpu', 'gpu']) {
      const frame = await next.evaluateHandle((choice) => {
        const child = document.createElement('iframe')
        child.src = './convert.html#' + choice
        document.body.append(child)
        return child
      }, mode)
      const converter = await frame.asElement().contentFrame()
      await converter.waitForSelector('#state', { timeout: 3000 })
      assert.equal(await converter.title(), 'MusicXML converter')
    }
  } finally {
    await context.close()
  }
})

test('reload resumes at the first unfinished PDF page and keeps every bar in order', async () => {
  const page = await browser.newPage()
  await page.route('**/omr-worker.js', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: `onmessage = ({ data }) => {
      if (data.type === 'init') return postMessage({ type: 'ready' })
      const xml = '<score-partwise><part id="p"><measure><note><pitch><step>' +
        ['C', 'D', 'E'][data.id - 1] +
        '</step><octave>4</octave></pitch><duration>1</duration></note></measure></part></score-partwise>'
      postMessage({ type: 'result', id: data.id, xml })
    }`,
    }),
  )
  const scan = async (interrupt = false, fingerprint = 'document-a') =>
    page.evaluate(
      async ({ interrupt, fingerprint }) => {
        const { scan } = await import('./reader.js')
        const reads = []
        const controller = new AbortController()
        const pages = {
          count: 3,
          fingerprint,
          async read(index) {
            reads.push(index)
            if (index === 2 && interrupt) controller.abort()
            return new Blob(['page'])
          },
        }
        try {
          const score = await scan(pages, 1, 3, controller.signal, () => {})
          const xml = await score.export('Test').text()
          const doc = new DOMParser().parseFromString(xml, 'application/xml')
          const notes = [...doc.querySelectorAll('measure')].map(
            (bar) => bar.getAttribute('number') + bar.querySelector('step').textContent,
          )
          return { reads, notes }
        } catch (e) {
          if (e.name !== 'AbortError') throw e
          return { reads }
        }
      },
      { interrupt, fingerprint },
    )
  await page.goto(site)
  assert.deepEqual(await scan(true), { reads: [1, 2] })
  await page.reload()
  const notes = ['1C', '2D', '3E']
  assert.deepEqual(await scan(false, 'document-b'), { reads: [1, 2, 3], notes })
  assert.deepEqual(await scan(), { reads: [2, 3], notes })
  assert.deepEqual(await scan(), { reads: [1, 2, 3], notes })
  await page.close()
})

test(
  'a hidden scanner can rasterize the next PDF page without a screen repaint',
  { timeout: 15000 },
  async () => {
    const page = await browser.newPage()
    try {
      const pdf = await page.pdf({ pageRanges: '1' })
      const host = site.replace('127.0.0.1', 'localhost')
      await page.goto(host + 'host.html')
      const loaded = page.waitForEvent('framenavigated', (f) => f.url() === site + 'convert.html')
      await page.evaluate((url) => {
        const frame = document.createElement('iframe')
        frame.src = url
        frame.hidden = true
        document.body.append(frame)
      }, site + 'convert.html')
      const frame = await loaded
      const output = await frame.evaluate(async (bytes) => {
        const { openPages } = await import('./pages.js')
        const pages = await openPages(new File([new Uint8Array(bytes)], 'sheet.pdf'))
        try {
          const result = await pages.read(1)
          return result.type
        } finally {
          pages.close()
        }
      }, Array.from(pdf))
      assert.equal(output, 'image/png')
    } finally {
      await page.close()
    }
  },
)
