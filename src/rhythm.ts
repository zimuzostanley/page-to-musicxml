// Read isolated rows of stemmed rhythm notation. All geometric tests below
// are relative to a detected notehead, so the camera scale can vary on a page.
type Head = { x: number; y: number; r: number }
type Stem = Head & { open: boolean; top: number; end: number; direction: number; slope: number }
type Ink = { width: number; height: number; pixels: Uint8Array }
const median = (list: number[]) => list.sort((a, b) => a - b)[Math.floor(list.length / 2)]!

// A box mean estimates the local paper brightness. The integral image makes
// that estimate independent of the window area, even on a large phone photo.
export function contrast(gray: Uint8Array, width: number, height: number): Ink {
  const stride = width + 1
  const sums = new Uint32Array(stride * (height + 1))
  const pixels = new Uint8Array(gray.length)
  for (let y = 0; y < height; y++) {
    let total = 0
    for (let x = 0; x < width; x++) {
      total += gray[y * width + x]!
      sums[(y + 1) * stride + x + 1] = sums[y * stride + x + 1]! + total
    }
  }
  const radius = Math.max(12, Math.round(Math.max(width, height) / 32))
  for (let y = 0; y < height; y++) {
    const top = Math.max(0, y - radius),
      bottom = Math.min(height, y + radius + 1)
    for (let x = 0; x < width; x++) {
      const left = Math.max(0, x - radius),
        right = Math.min(width, x + radius + 1)
      const sum =
        sums[bottom * stride + right]! -
        sums[top * stride + right]! -
        sums[bottom * stride + left]! +
        sums[top * stride + left]!
      const mean = sum / ((right - left) * (bottom - top))
      const i = y * width + x
      pixels[i] = Math.max(0, Math.round((255 * (mean - gray[i]!)) / Math.max(32, mean)))
    }
  }
  return { pixels, width, height }
}

// Flood the paper from the edges, then measure the distance to paper.
// This finds centers of both hollow and filled heads, independent of stems.
function heads({ width: w, height: h, pixels }: Ink, threshold: number) {
  const size = pixels.length
  const d = new Uint16Array(size).fill(65535)
  const queue = new Uint32Array(size)
  let count = 0
  function push(i: number) {
    if (pixels[i]! >= threshold || !d[i]) return
    d[i] = 0
    queue[count++] = i
  }
  for (let x = 0; x < w; x++) {
    push(x)
    push(size - w + x)
  }
  for (let i = 0; i < size; i += w) {
    push(i)
    push(i + w - 1)
  }
  for (let j = 0; j < count; j++) {
    const i = queue[j]!
    if (i >= w) push(i - w)
    if (i < size - w) push(i + w)
    if (i % w) push(i - 1)
    if (i % w < w - 1) push(i + 1)
  }
  // A two-pass chamfer distance with axial and diagonal weights 3 and 4.
  for (let i = w + 1; i < size - w - 1; i++)
    if (d[i]) d[i] = Math.min(d[i]!, d[i - w]! + 3, d[i - 1]! + 3, d[i - w - 1]! + 4, d[i - w + 1]! + 4)
  for (let i = size - w - 2; i > w; i--)
    if (d[i]) d[i] = Math.min(d[i]!, d[i + w]! + 3, d[i + 1]! + 3, d[i + w - 1]! + 4, d[i + w + 1]! + 4)
  const peaks: Head[] = []
  // Ignore tiny specks. Distances are in thirds of a pixel.
  const min = Math.max(11, Math.max(w, h) / 100)
  for (let i = w + 1; i < size - w - 1; i++) {
    const a = d[i]!
    if (a < min || a <= d[i - w]! || a <= d[i - 1]! || a < d[i + 1]! || a < d[i + w]!) continue
    const x = i % w,
      y = Math.floor(i / w),
      r = a / 3
    if (x < 2 * r || x + 2 * r >= w || y < r || y + r >= h || r > Math.min(w, h) / 8) continue
    peaks.push({ x, y, r })
    if (peaks.length > 8000) return []
  }
  const result: Head[] = []
  for (const p of peaks.sort((a, b) => b.r - a.r)) {
    if (result.length > 500) return []
    if (!result.some((o) => (p.x - o.x) ** 2 + (p.y - o.y) ** 2 < (o.r * 2) ** 2)) result.push(p)
  }
  return result
}

function sample(ink: Ink, x: number, y: number) {
  const u = Math.round(x),
    v = Math.round(y)
  if (u < 0 || v < 0 || u >= ink.width || v >= ink.height) return 0
  return ink.pixels[v * ink.width + u]!
}

function density(ink: Ink, p: Head, lo: number, hi: number, threshold: number) {
  let sum = 0,
    area = 0
  for (let y = -Math.ceil(hi * p.r); y <= hi * p.r; y++)
    for (let x = -Math.ceil(hi * p.r); x <= hi * p.r; x++) {
      const rr = (x * x + y * y) / (p.r * p.r)
      if (rr > hi * hi || rr < lo * lo) continue
      if (sample(ink, p.x + x, p.y + y) >= threshold) sum++
      area++
    }
  return sum / area
}

// Search a fan of nearly vertical lines on both sides of the head.
// Require support along the stem, not just at its ends.
function stem(ink: Ink, p: Head, threshold: number): Stem | undefined {
  const { x, y, r } = p
  const core = density(ink, p, 0, 0.64, threshold)
  const open = core < 0.25
  if (
    open &&
    ![-1, 1].every((sign) => {
      for (let dy = r * 0.62; dy <= 1.65 * r; dy++)
        if (sample(ink, x, y + sign * dy) >= threshold * 0.8) return true
      return false
    })
  )
    return
  if ((core < 0.5 && !open) || (open && density(ink, p, 0.7, 1.25, threshold) < 0.18)) return
  if (density(ink, p, 1.55, 2, threshold) > 0.34) return
  let best = 0,
    chosen: Stem | undefined
  const step = Math.max(1, r / 6)
  for (const direction of [1, -1]) {
    for (let dx = 0.55; dx <= 1.94; dx += 0.15)
      for (let slope = -0.3; slope <= 0.301; slope += 0.05) {
        const start = x + dx * r * direction
        let last = r,
          hits = 0
        for (let dy = r; dy <= 12 * r; dy += step) {
          const u = start + slope * dy,
            v = y - direction * dy
          if (v < 0 || v >= ink.height || u < 0 || u >= ink.width) break
          if (
            Math.max(sample(ink, u, v), sample(ink, u - 0.17 * r, v), sample(ink, u + 0.17 * r, v)) >
            threshold * 0.66
          ) {
            hits++
            last = dy
          } else if (dy - last > r * 0.84) break
        }
        const score = (hits * step) / r
        if (last < r * 3 || score < 1.9 || score < 0.64 * (last / r - 1) || score <= best) continue
        best = score
        chosen = { ...p, open, top: y - last * direction, end: start + slope * last, direction, slope }
      }
  }
  return chosen
}

// Fit near-horizontal baselines by consensus, allowing perspective and
// different handwriting sizes. A vertical stack is never a rhythm row.
function rows(candidates: Stem[]) {
  const result: Stem[][] = []
  let points = [...candidates].sort((a, b) => a.x - b.x)
  // The line fit considers pairs. Decline crowded pages outside this reader’s scope.
  while (points.length >= 3 && points.length <= 200) {
    let best: Stem[] = []
    for (const a of points)
      for (const b of points) {
        if (b.x - a.x < 6 * a.r || a.direction !== b.direction) continue
        const slope = (b.y - a.y) / (b.x - a.x)
        if (Math.abs(slope) > 0.25) continue
        const row: Stem[] = []
        for (const n of points) {
          if (
            n.direction !== a.direction ||
            n.r < a.r * 0.5 ||
            n.r > 2 * a.r ||
            Math.abs(n.y - a.y - slope * (n.x - a.x)) > 1.25 * n.r
          )
            continue
          const last = row.at(-1)
          if (last && n.x - last.x < 2 * Math.max(n.r, last.r)) {
            if (n.r > last.r) row.pop()
            else continue
          }
          row.push(n)
        }
        if (row.length > best.length) best = row
      }
    if (best.length < 3) break
    result.push(best)
    const r = median(best.map((n) => n.r))
    points = points.filter(
      (p) => !best.some((n) => Math.abs(p.x - n.x) < 2 * r && Math.abs(p.y - n.y) < 3 * r),
    )
  }
  return result.sort((a, b) => a[0]!.y - b[0]!.y)
}

// Measure horizontal ink between two stem tips, following the beam angle.
// A separate shorter beam at either end halves that note's duration again.
function beams(ink: Ink, a: Stem, b: Stem) {
  const r = (a.r + b.r) / 2
  const span = b.end - a.end
  if (a.open || b.open || span < 1.6 * r || span > 16 * r || Math.abs(a.top - b.top) > 3 * r) return
  // Measure the ink across a narrow strip. A thin ruling can be dark
  // enough at its center to look like a beam when sampled at just one pixel.
  function support(offset: number, rise: number, start: number, stop: number) {
    let hits = 0
    for (let i = 0; i < 24; i++) {
      const t = start + ((stop - start) * i) / 23
      const x = a.end + span * t
      const y = a.top + (b.top - a.top) * t + a.direction * (offset + rise * t)
      const center = sample(ink, x, y)
      const edge = Math.max(sample(ink, x, y - r * 0.16), sample(ink, x, y + r * 0.16))
      if ((center + edge) / 2 >= 50) hits++
    }
    return hits / 24
  }
  // The stem detector can follow a ruling past a beam at one end.
  // Fit both ends independently, preferring the stem-tip alignment for equal support.
  let first = 0,
    level = 0,
    rise = 0
  const step = Math.max(1, r / 6)
  for (let delta = 0; delta <= 2 * r && first < 1; delta += step) {
    for (const slope of delta ? [-delta, delta] : [0]) {
      for (let d = Math.max(-r, -r - slope); d <= Math.min(1.5 * r, 1.5 * r - slope); d += step) {
        const hits = support(d, slope, 0.14, 0.86)
        if (hits > first) {
          first = hits
          level = d
          rise = slope
        }
      }
    }
  }
  if (first < 0.6) return
  // A ruled line extends in both directions past the stems.
  if (support(level, rise, -0.75, -0.15) > 0.4 && support(level, rise, 1.15, 1.75) > 0.4) return
  function second(start: number, stop: number) {
    let gap = false
    for (let d = level; d <= level + 3 * r; d += Math.max(1, r / 7)) {
      const hits = support(d, rise, start, stop)
      if (hits < 0.22) gap = true
      if (gap && hits > 0.6) return true
    }
    return false
  }
  return [second(0.13, 0.43), second(0.57, 0.87)] as const
}

function barline(ink: Ink, a: Stem, b: Stem) {
  const r = (a.r + b.r) / 2
  const start = Math.max(a.x, a.end) + r
  const end = Math.min(b.x, b.end) - r
  // A barline continues below the noteheads. A stem stops at the head.
  for (let x = start; x < end; x += Math.max(1, r / 6)) {
    const center = a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x)
    for (let slope = -0.35; slope <= 0.35; slope += 0.05) {
      let hits = 0
      for (let i = -8; i < 24; i++) {
        const dx = x + (slope * i * r) / 5,
          y = center - (a.direction * i * r) / 5
        if (Math.max(sample(ink, dx, y), sample(ink, dx - r * 0.12, y), sample(ink, dx + r * 0.12, y)) >= 37)
          hits++
      }
      if (hits >= 27) return true
    }
  }
  return false
}

// A short secondary beam alone is not evidence for a dot. Look for a
// compact, detached ink component on the right side of the notehead.
function augmentation(ink: Ink, { x, y, r }: Stem) {
  const seen = new Set<number>()
  const w = ink.width
  const left = Math.max(0, Math.floor(x + 1.3 * r)),
    right = Math.min(w - 1, Math.ceil(x + 4.4 * r))
  const top = Math.max(0, Math.floor(y - 2 * r)),
    bottom = Math.min(ink.height - 1, Math.ceil(y + 2 * r))
  for (let v = top; v <= bottom; v++)
    for (let u = left; u <= right; u++) {
      const start = v * w + u
      if (seen.has(start) || ink.pixels[start]! < 60) continue
      const queue = [start]
      seen.add(start)
      const minY = v
      let minX = u,
        maxX = u,
        maxY = v
      for (const index of queue) {
        const a = index % w,
          b = Math.floor(index / w)
        minX = Math.min(minX, a)
        maxX = Math.max(maxX, a)
        maxY = Math.max(maxY, b)
        for (const next of [index - 1, index + 1, index - w, index + w]) {
          const nx = next % w,
            ny = Math.floor(next / w)
          if (nx < left || nx > right || ny < top || ny > bottom || seen.has(next) || ink.pixels[next]! < 60)
            continue
          seen.add(next)
          queue.push(next)
        }
      }
      if (minX === left || maxX === right || minY === top || maxY === bottom) continue
      const dx = ((minX + maxX) / 2 - x) / r,
        dy = Math.abs((minY + maxY) / 2 - y) / r
      const width = maxX - minX + 1,
        height = maxY - minY + 1
      // Use the distance to the usual dot position. An off-center mark
      // is plausible close to the head, less so farther out on a diagonal.
      if (dx < 1.8 || Math.hypot(dx - 2, dy) > 1.5 || Math.max(width, height) > 1.15 * r) continue
      if (
        Math.min(width, height) > 0.2 * r &&
        queue.length > 0.09 * r * r &&
        queue.length > 0.4 * width * height
      )
        return true
    }
  return false
}

// An unconnected flag can look like a quarter note if only its stem
// is considered. Decline the row when the tip has an unexplained stroke.
function hasFlag(ink: Ink, n: Stem) {
  const { r, direction, top, end, slope } = n
  const step = Math.max(1, r / 5)
  const height = Math.abs(n.y - top) - 1.8 * r
  let run = 0
  // A hand-drawn flag may branch halfway down the stem. Track the
  // stem's slope, stopping before the head, and require a sustained stroke.
  for (let dy = 0; dy < height; dy += step) {
    const y = top + direction * dy
    const center = end - slope * dy
    let inkBesideStem = false
    for (let dx = 0.75 * r; dx <= 2.5 * r; dx += step) {
      if (sample(ink, center + direction * dx, y) > 64) {
        inkBesideStem = true
        break
      }
    }
    run = inkBesideStem ? run + step : 0
    if (run >= r) return true
  }
  return false
}

function durations(ink: Ink, row: Stem[]) {
  const links = row.map((n, i) => row[i + 1] && beams(ink, n, row[i + 1]!))
  const bars: number[][] = [[]]
  for (let i = 0; i < row.length; i++) {
    const left = links[i - 1],
      right = links[i],
      n = row[i]!
    const length = n.open ? 8 : left?.[1] || right?.[0] ? 1 : left || right ? 2 : 4
    if (!left && !right && hasFlag(ink, n)) return []
    const dotted = augmentation(ink, n)
    if (length === 1 && dotted) return []
    bars.at(-1)!.push(dotted ? length * 1.5 : length)
    if (!right && row[i + 1] && barline(ink, n, row[i + 1]!)) bars.push([])
  }
  return bars
}
function readRows(ink: Ink) {
  const points: Stem[] = []
  // Merge detections across pale pencil and dark ink before fitting rows.
  for (const threshold of [42, 56, 74]) {
    for (const note of heads(ink, threshold).flatMap((p) => stem(ink, p, threshold) ?? [])) {
      const other = points.find((n) => Math.hypot(n.x - note.x, n.y - note.y) < 1.6 * Math.max(n.r, note.r))
      if (!other) points.push(note)
      else if (other.r < note.r) Object.assign(other, note)
    }
  }
  return rows(points).map((row) => durations(ink, row))
}

// A rhythm exercise has no pitch reference. MusicXML's display position is
// purely graphical. Mark the inferred meter as such rather than printing it.
// With percussion clef, MusicXML uses treble-clef coordinates. E4 is the first line.
const typeByDuration = new Map([
  [1, '16th'],
  [2, 'eighth'],
  [3, 'eighth'],
  [4, 'quarter'],
  [6, 'quarter'],
  [8, 'half'],
  [12, 'half'],
])
export function rhythmXML(ink: Ink): string | undefined {
  const systems = readRows(ink)
  if (systems.some((s) => !s.length) || !systems.some((s) => s.length > 1)) return
  const bars = systems.flat()
  // Require repeated evidence of meter. A pair of isolated marks cannot
  // establish whether we missed the rest of a bar.
  if (bars.some((bar) => bar.length < 3)) return
  const widths = bars.map((bar) => bar.reduce((a, b) => a + b, 0))
  const length = widths[0]!
  if (widths.some((w) => w !== length) || length < 6 || length > 32 || length % 2) return
  const unit = length % 4 === 0 ? 4 : 8
  const attributes =
    '<attributes><divisions>4</divisions><time print-object="no"><beats>' +
    (length * unit) / 16 +
    '</beats><beat-type>' +
    unit +
    '</beat-type></time><clef><sign>percussion</sign></clef><staff-details><staff-lines>1</staff-lines></staff-details></attributes>'
  const measures = bars
    .map(
      (bar, i) =>
        '<measure number="' +
        (i + 1) +
        '">' +
        (i === 0 ? attributes : '') +
        bar
          .map(
            (d) =>
              '<note><unpitched><display-step>E</display-step><display-octave>4</display-octave></unpitched><duration>' +
              d +
              '</duration><type>' +
              typeByDuration.get(d) +
              '</type>' +
              ([3, 6, 12].includes(d) ? '<dot/>' : '') +
              '<stem>up</stem></note>',
          )
          .join('') +
        '</measure>',
    )
    .join('')
  return (
    '<score-partwise version="4.0"><work><work-title/></work><identification><encoding><software>Page to MusicXML</software><encoding-description>Rhythm only. Meter inferred from duration totals.</encoding-description></encoding></identification><part-list><score-part id="P1"><part-name>Rhythm</part-name></score-part></part-list><part id="P1">' +
    measures +
    '</part></score-partwise>'
  )
}
