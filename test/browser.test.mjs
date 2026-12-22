import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { stat, readFile } from 'node:fs/promises'
import { chromium } from 'playwright'

let browser, server, site
const modelRequests = []
before(async () => {
  server = createServer(async (req, res) => {
    const name = new URL(req.url, 'http://localhost').pathname.slice(1) || 'index.html'
    if (name === 'host.html') {
      res.setHeader('Content-Type', 'text/html')
      res.end('<main></main>')
      return
    }
    try {
      const file = new URL('../dist/' + name, import.meta.url)
      if (name.startsWith('models/')) {
        const { size } = await stat(file)
        const match = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? '')
        const start = match ? Number(match[1]) : 0
        const end = match ? Number(match[2]) : size - 1
        modelRequests.push({ name, start, end })
        if (match) res.writeHead(206, { 'Content-Range': 'bytes ' + start + '-' + end + '/' + size })
        createReadStream(file, { start, end }).pipe(res)
        return
      }
      const body = await readFile(file)
      res.setHeader(
        'Content-Type',
        {
          js: 'text/javascript',
          mjs: 'text/javascript',
          css: 'text/css',
          wasm: 'application/wasm',
          html: 'text/html',
        }[name.split('.').at(-1)] ?? 'application/octet-stream',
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

test(
  'a second reader loads models from storage and repairs only a missing chunk',
  { timeout: 60000 },
  async () => {
    const context = await browser.newContext()
    async function start() {
      const page = await context.newPage()
      await page.goto(site)
      const messages = await page.evaluate(async () => {
        const { scan } = await import('./reader.js')
        const log = []
        // Stop once the real reader has finished loading, before inference begins.
        const pages = {
          read() {
            throw Error('ready')
          },
        }
        try {
          await scan(pages, 1, 1, new AbortController().signal, (text) => log.push(text), 'cpu')
        } catch (e) {
          if (e.message !== 'ready') throw e
        }
        return log
      })
      assert.equal(messages.at(-1), 'Reading page 1 of 1')
      return { page, messages }
    }
    try {
      modelRequests.length = 0
      const cold = await start()
      assert.ok(modelRequests.length > 5)
      const first = modelRequests[0]
      await cold.page.close()
      modelRequests.length = 0
      const warm = await start()
      assert.deepEqual(modelRequests, [])
      assert.ok(warm.messages.includes('Loading models 100%'))
      assert.ok(warm.messages.every((text) => !/download/i.test(text)))
      await warm.page.evaluate(async (name) => {
        for (const id of await caches.keys()) {
          if (await (await caches.open(id)).delete(name + '?piece=0')) return
        }
        throw Error('Missing cached model')
      }, first.name)
      await warm.page.close()
      await start()
      assert.deepEqual(modelRequests, [first])
    } finally {
      await context.close()
    }
  },
)

test('retry keeps pitched music, isolates rhythm recovery and refuses uneven or empty pages', async () => {
  const page = await browser.newPage()
  try {
    await page.goto(site + 'host.html')
    const read = async (mode, count = 1) => {
      await page.route('**/omr-worker.js', (route) =>
        route.fulfill({
          contentType: 'text/javascript',
          body: `
   let attempts=0
   onmessage=({data})=>{
     if(data.type==='init') return postMessage({type:'ready'})
     const mode=${JSON.stringify(mode)}
     attempts++
     if(mode==='first'||(mode==='second'&&attempts===2)){
       postMessage({type:'result',id:data.id,xml:'<score-partwise><part id="P1"><measure><note><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration></note></measure></part></score-partwise>'})
     }else postMessage({type:'error',msg:'No staffs found'})
   }`,
        }),
      )
      return page.evaluate(
        async ({ mode, count }) => {
          const { scan } = await import('./reader.js')
          const image = new OffscreenCanvas(800, 200),
            ctx = image.getContext('2d')
          ctx.fillStyle = 'white'
          ctx.fillRect(0, 0, 800, 200)
          ctx.fillStyle = 'black'
          function head(x, y = 132) {
            ctx.beginPath()
            ctx.ellipse(x, y, 12, 9, -0.25, 0, Math.PI * 2)
            ctx.fill()
            ctx.fillRect(x + 9, 50, 3, y - 50)
          }
          if (mode !== 'blank') {
            for (const x of [65, 155, 245, 335, 465, 555, 645, 735]) head(x)
            ctx.fillRect(399, 30, 4, 137)
            if (mode === 'uneven') ctx.fillRect(474, 50, 93, 6)
            if (mode === 'beams') {
              for (const x of [65, 465]) {
                ctx.fillRect(x + 9, 50, 93, 6)
                ctx.fillRect(x + 62, 65, 40, 5)
                ctx.beginPath()
                ctx.arc(x + 25, 132, 3.5, 0, Math.PI * 2)
                ctx.fill()
              }
            }
          }
          const blob = await image.convertToBlob()
          const status = []
          try {
            const score = await scan(
              { count, read: async () => blob },
              1,
              count,
              new AbortController().signal,
              (label) => status.push(label),
            )
            const xml = await score.export('Example').text()
            const doc = new DOMParser().parseFromString(xml, 'application/xml')
            return {
              status,
              issues: score.issues,
              durations: Array.from(doc.querySelectorAll('duration'), (d) => Number(d.textContent)),
              unpitched: doc.querySelectorAll('unpitched').length,
              onLine:
                doc.querySelectorAll('unpitched > display-step').length > 0 &&
                [...doc.querySelectorAll('unpitched')].every((note) => note.textContent === 'E4'),
              pitched: doc.querySelectorAll('pitch').length,
              bars: score.bars,
            }
          } catch (e) {
            return { status, error: e.message }
          }
        },
        { mode, count },
      )
    }
    const first = await read('first')
    assert.equal(first.pitched, 1)
    assert.ok(!first.status.some((s) => /contrast|rhythm/.test(s)))
    const second = await read('second')
    assert.equal(second.pitched, 1)
    assert.ok(second.status.includes('Retrying page 1'))
    assert.ok(!second.status.includes('Checking rhythm'))
    const rhythm = await read('beams')
    assert.equal(rhythm.bars, 2, JSON.stringify(rhythm))
    assert.equal(rhythm.pitched, 0)
    assert.equal(rhythm.unpitched, 8)
    assert.equal(rhythm.onLine, true)
    assert.deepEqual(rhythm.durations, [3, 1, 4, 4, 3, 1, 4, 4])
    assert.match(rhythm.issues.join(' '), /Rhythm only/)
    for (const mode of ['uneven', 'blank']) assert.match((await read(mode)).error, /Could not read/)
    const multi = await read('beams', 2)
    assert.ok(!multi.status.includes('Checking rhythm'))
    assert.match(multi.error, /Could not read/)
  } finally {
    await page.close()
  }
})

test('published credits link to the license, source archives and each local notice', async () => {
  const page = await browser.newPage()
  try {
    await page.goto(site + 'credits.html')
    const urls = await page
      .locator('a')
      .evaluateAll((links) =>
        links.map((link) => link.href).filter((url) => url.startsWith(location.origin + '/')),
      )
    for (const name of [
      'LICENSE',
      'sources/scanner.zip',
      'sources/reader.zip',
      'reader-notices.txt',
      'sources/LICENSE_WEIGHTS.md',
    ])
      assert.ok(urls.includes(site + name), name)
    for (const url of urls) {
      const response = await page.request.get(url)
      assert.ok(response.ok(), url)
      assert.ok((await response.body()).length > 0, url)
    }
  } finally {
    await page.close()
  }
})

test('rhythm survives resizing, uneven stem tips and faint notebook lines', async () => {
  const page = await browser.newPage()
  try {
    await page.goto(site + 'host.html')
    const readings = await page.evaluate(async () => {
      const { contrast, rhythmXML } = await import('./rhythm.js')
      return [1, 1.5, 2].map((scale) => {
        const w = 800 * scale,
          h = 200 * scale
        const canvas = new OffscreenCanvas(w, h)
        const c = canvas.getContext('2d')
        c.scale(scale, scale)
        c.fillStyle = '#fff'
        c.fillRect(0, 0, 800, 200)
        c.fillStyle = '#bbb'
        // A gray rule crosses the last two stems and continues through the barline.
        c.fillRect(185, 55, 282, 1)
        c.fillStyle = '#333'
        c.fillRect(398, 20, 4, 146)
        for (const shift of [0, 400]) {
          for (const offset of [55, 145, 235, 325]) {
            const x = shift + offset
            c.beginPath()
            c.ellipse(x, 130, 12, 9, -0.2, 0, Math.PI * 2)
            c.fill()
            const top = offset === 55 ? 44 : 55
            c.fillRect(x + 9, top, 3, 130 - top)
          }
          // The first stem extends one head radius beyond the beam.
          c.fillRect(shift + 64, 55, 93, 5)
          c.fillRect(shift + 115, 72, 42, 5)
          c.beginPath()
          c.arc(shift + 76, 141, 3, 0, Math.PI * 2)
          c.fill()
        }
        const pixels = c.getImageData(0, 0, w, h).data
        const gray = Uint8Array.from({ length: w * h }, (_, i) => pixels[i * 4])
        const xml = rhythmXML(contrast(gray, w, h))
        return [...(xml ?? '').matchAll(/<duration>(\d+)<\/duration>/g)].map((m) => Number(m[1]))
      })
    })
    for (const result of readings) assert.deepEqual(result, [3, 1, 4, 4, 3, 1, 4, 4])
  } finally {
    await page.close()
  }
})
