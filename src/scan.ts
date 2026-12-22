import { openPages, type Pages } from './pages.js'
import { enableCache } from './cache.js'
import { scan } from './reader.js'

function element<T extends HTMLElement = HTMLElement>(id: string) {
  const el = document.getElementById(id)
  if (!el) throw Error('Missing element ' + id)
  return el as T
}
const file = element<HTMLInputElement>('file')
const first = element<HTMLInputElement>('first')
const last = element<HTMLInputElement>('last')
const start = element<HTMLButtonElement>('start')
const cancel = element<HTMLButtonElement>('cancel')
const save = element<HTMLAnchorElement>('save')
const preview = element<HTMLImageElement>('page')
const progress = element<HTMLProgressElement>('progress')
const remove = element<HTMLButtonElement>('remove')
const state = element('state')
const report = element('report')
let pages: Pages | undefined
let run: AbortController | undefined
let generation = 0

function clearOutput() {
  if (save.hasAttribute('href')) URL.revokeObjectURL(save.href)
  save.removeAttribute('href')
  save.hidden = true
  element('hint').hidden = false
  state.textContent = ''
  report.replaceChildren()
  start.hidden = false
}
function clear() {
  generation++
  pages?.close()
  pages = undefined
  file.value = ''
  if (preview.src) URL.revokeObjectURL(preview.src)
  preview.removeAttribute('src')
  clearOutput()
  element('selection').hidden = true
  element('open').hidden = false
  file.focus()
}
function message(e: unknown) {
  state.textContent = e instanceof Error ? e.message : 'Could not read the page.'
}
async function showPage() {
  if (!pages || !first.validity.valid) return
  const token = ++generation
  start.disabled = true
  try {
    const image = await pages.read(first.valueAsNumber)
    if (token !== generation) return
    if (preview.src) URL.revokeObjectURL(preview.src)
    preview.src = URL.createObjectURL(image)
    start.disabled = false
  } catch (e) {
    if (token === generation) message(e)
  }
}

file.onchange = async () => {
  const source = file.files?.[0]
  if (!source) return
  file.disabled = true
  state.textContent = 'Opening file'
  try {
    pages = await openPages(source)
    first.max = last.max = String(pages.count)
    first.value = last.min = '1'
    last.value = String(pages.count)
    element('range').hidden = pages.count === 1
    element('filename').textContent = source.name
    element('open').hidden = true
    element('selection').hidden = false
    state.textContent = ''
    await showPage()
    start.focus()
  } catch (e) {
    clear()
    message(e)
  } finally {
    file.disabled = false
  }
}
remove.onclick = clear
first.oninput = () => {
  clearOutput()
  if (!first.validity.valid) return
  last.min = first.value
  if (last.valueAsNumber < first.valueAsNumber) last.value = first.value
  void showPage()
}
last.oninput = clearOutput
cancel.onclick = () => run?.abort('cancel')
element('form').onsubmit = async (event) => {
  event.preventDefault()
  const source = file.files?.[0]
  if (!pages || !source || run) return
  clearOutput()
  enableCache()
  run = new AbortController()
  first.disabled = last.disabled = remove.disabled = start.hidden = true
  progress.hidden = cancel.hidden = false
  cancel.focus()
  try {
    const result = await scan(
      pages,
      first.valueAsNumber,
      last.valueAsNumber,
      run.signal,
      (label, fraction) => {
        state.textContent = label
        if (fraction === undefined) progress.removeAttribute('value')
        else progress.value = fraction
      },
    )
    const title = source.name.replace(/\.[^.]*$/, '') || 'Score'
    save.href = URL.createObjectURL(result.export(title))
    save.download = title + '.musicxml'
    save.hidden = false
    element('hint').hidden = true
    state.textContent =
      result.bars +
      (result.bars === 1 ? ' bar' : ' bars') +
      ' detected. Check rhythm and fingerings against the original.'
    for (const text of result.issues) {
      const item = document.createElement('li')
      item.textContent = text
      report.append(item)
    }
    save.focus()
  } catch (e) {
    if (run.signal.aborted) state.textContent = 'Scan canceled.'
    else message(e)
    start.hidden = false
    start.focus()
  } finally {
    run = undefined
    first.disabled = last.disabled = remove.disabled = false
    progress.hidden = cancel.hidden = true
  }
}
