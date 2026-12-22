interface Meter {
  beats: number
  unit: number
}
function inspect(measures: Element[], page: number): string[] {
  const issues: string[] = []
  let divisions = 1
  let meter: Meter | undefined
  const irregular: string[] = []
  for (const bar of measures) {
    let position = 0
    let length = 0
    for (const item of bar.children) {
      if (item.localName === 'attributes') {
        divisions = Number(item.querySelector('divisions')?.textContent ?? divisions)
        const time = item.querySelector('time')
        if (time) {
          const beats = Number(time.querySelector('beats')?.textContent)
          const unit = Number(time.querySelector('beat-type')?.textContent)
          meter = { beats, unit }
          if (!beats || beats > 12 || ![1, 2, 4, 8, 16].includes(unit))
            issues.push(
              'Check the time signature at bar ' +
                bar.getAttribute('number') +
                ' (' +
                beats +
                '/' +
                unit +
                ').',
            )
        }
      }
      if (item.localName === 'note' && item.querySelector('chord, grace')) continue
      if (['note', 'backup', 'forward'].includes(item.localName)) {
        position +=
          ((item.localName === 'backup' ? -1 : 1) * Number(item.querySelector('duration')?.textContent)) /
          divisions
        length = Math.max(length, position)
      }
    }
    if (
      meter &&
      bar.getAttribute('implicit') !== 'yes' &&
      Math.abs(length - (4 * meter.beats) / meter.unit) > 0.0001
    )
      irregular.push(bar.getAttribute('number') ?? '?')
  }
  if (!meter) issues.push('No time signature found.')
  if (irregular.length)
    issues.push(
      'Check the length of ' +
        (irregular.length === 1 ? 'bar ' : 'bars ') +
        irregular.slice(0, 6).join(', ') +
        (irregular.length > 6 ? ' and ' + (irregular.length - 6) + ' more' : '') +
        '.',
    )
  return issues.map((text) => 'Page ' + page + ' — ' + text)
}

/** Stitch whole pages only when each part has the same identity and staff count. */
export class Score {
  private document?: XMLDocument
  private layout?: string
  private signature?: string
  bars = 0
  readonly issues: string[] = []

  append(xml: string, page: number) {
    const current = new DOMParser().parseFromString(xml, 'application/xml')
    const root = current.documentElement
    const parts = Array.from(root.querySelectorAll(':scope > part'))
    if (
      root.localName !== 'score-partwise' ||
      !parts.length ||
      !root.querySelector('note > pitch, note > unpitched')
    )
      throw Error('No readable music on page ' + page + '. Try a clearer image or scan a smaller range.')
    if (root.querySelector('note > unpitched') && !root.querySelector('note > pitch'))
      this.issues.push('Rhythm only. Check the timing and inferred meter.')
    const layout = JSON.stringify(
      parts.map((part) => [
        part.id,
        part.querySelector('staves')?.textContent ?? '1',
        Array.from(root.querySelectorAll('part-list > score-part'))
          .find((el) => el.id === part.id)
          ?.querySelector('part-name')?.textContent,
      ]),
    )
    const rows = parts.map((part) => Array.from(part.querySelectorAll(':scope > measure')))
    const first = rows[0]
    if (
      !first?.length ||
      rows.some((row) => row.length !== first.length) ||
      (this.layout && layout !== this.layout)
    )
      throw Error('Parts differ on page ' + page + '. Scan the pages separately.')
    const time = first[0]?.querySelector('time')?.textContent
    if (time && this.signature && this.signature !== time)
      this.issues.push('Page ' + page + ' — Check the new time signature.')
    const target = this.document?.querySelectorAll('score-partwise > part')
    for (const [i, row] of rows.entries()) {
      row.forEach((m, j) => m.setAttribute('number', String(this.bars + j + 1)))
      if (i === 0) this.issues.push(...inspect(row, page))
      if (target) {
        const dest = target.item(i)
        for (const m of row) dest.append(m)
      }
    }
    this.document ??= current
    this.layout = layout
    this.signature =
      first.flatMap((bar) => Array.from(bar.querySelectorAll('time'), (t) => t.textContent)).at(-1) ??
      this.signature ??
      ''
    this.bars += first.length
  }

  export(title: string) {
    const doc = this.document
    if (!doc) throw Error('Scan a page first.')
    const name = doc.querySelector('work-title')
    if (name && !name.textContent) name.textContent = title
    const text = new XMLSerializer().serializeToString(doc.documentElement)
    return new Blob(['<?xml version="1.0" encoding="UTF-8"?>\n', text], {
      type: 'application/vnd.recordare.musicxml+xml',
    })
  }
}
