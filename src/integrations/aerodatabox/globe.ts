import type { FlightDisplayData } from '../../types/aerodatabox/types.js'
import { BORDERS, LAND } from './land.js'
import { planeArcPath } from './formatters.js'

type Vec = [number, number, number]
type Pt = { x: number; y: number; z: number }
type GlobeRoute = NonNullable<FlightDisplayData['route']>

const RAD = Math.PI / 180
const W = 1020
const H = 250 // the route fits in this band, the land continues below it
const BLEED = 540
const FRAME_R = W * 1.5
const GLOBE_MIN_RAD = 2500 / 6371 // shorter routes get a flat map inside the same curved frame
const ROUTE_MIN_RAD = 150 / 6371
const MAP_MAX_R = 5000 // keeps enough coastline in view to recognize the place

const toVec = (lat: number, lon: number): Vec => [
  Math.cos(lat * RAD) * Math.cos(lon * RAD),
  Math.cos(lat * RAD) * Math.sin(lon * RAD),
  Math.sin(lat * RAD),
]
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const angleBetween = (a: Vec, b: Vec) => Math.acos(Math.max(-1, Math.min(1, dot(a, b))))

function slerp(a: Vec, b: Vec, t: number): Vec {
  const w = angleBetween(a, b)
  if (w < 1e-6) return a
  const p = Math.sin((1 - t) * w) / Math.sin(w)
  const q = Math.sin(t * w) / Math.sin(w)
  return [p * a[0] + q * b[0], p * a[1] + q * b[1], p * a[2] + q * b[2]]
}

const greatCircle = (a: Vec, b: Vec) => Array.from({ length: 41 }, (_, i) => slerp(a, b, i / 40))

// Long edges are split so that they follow the curve of the globe.
function decode(data: string, closed: boolean): Vec[][] {
  return data.split(';').map((line) => {
    let lon = 0
    let lat = 0
    const points = line.split(' ').map((step) => {
      const [dLon, dLat] = step.split(',').map(Number)
      lon += dLon
      lat += dLat
      return toVec(lat / 50, lon / 50)
    })
    return points.flatMap((p, i) => {
      const next = points[i + 1] ?? (closed ? points[0] : p)
      const steps = Math.ceil(angleBetween(p, next) / (2 * RAD)) || 1
      return Array.from({ length: steps }, (_, j) => slerp(p, next, j / steps))
    })
  })
}

const LAND_RINGS = decode(LAND, true)
const BORDER_LINES = decode(BORDERS, false)

type View = { r: number; cy: number; project: (v: Vec) => Pt }

const combine = (a: Vec, p: number, b: Vec, q: number): Vec => [a[0] * p + b[0] * q, a[1] * p + b[1] * q, a[2] * p + b[2] * q]
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

// `roll` turns the globe away from north-up, `tilt` moves `mid` toward the horizon. Both are in degrees.
function makeView(mid: Vec, r: number, tilt: number, roll: number, cy = r + 4): View {
  const lon = Math.atan2(mid[1], mid[0])
  const east: Vec = [-Math.sin(lon), Math.cos(lon), 0]
  const midUp = combine(cross(mid, east), Math.cos(roll * RAD), east, Math.sin(roll * RAD))
  const front = combine(mid, Math.cos(tilt * RAD), midUp, -Math.sin(tilt * RAD))
  const up = combine(midUp, Math.cos(tilt * RAD), mid, Math.sin(tilt * RAD))
  const right = cross(up, front)
  return { r, cy, project: (v) => ({ x: W / 2 + r * dot(v, right), y: cy - r * dot(v, up), z: dot(v, front) }) }
}

const ROLLS = [0, 15, -15, 30, -30, 45, -45, 60, -60, 75, -75, 90]

const fits = (p: Pt) => p.z >= 0.08 && p.x >= 170 && p.x <= W - 170 && p.y >= 40 && p.y <= H - 25

function fitMap(route: Vec[], distance: number): View {
  const mid = route[Math.floor(route.length / 2)]
  let r = Math.max(MAP_MAX_R, 220 / distance)
  while (!route.every((v) => fits(makeView(mid, r, 0, 0, H * 0.55).project(v)))) r *= 0.95
  return makeView(mid, r, 0, 0, H * 0.55)
}

// The largest globe that shows the whole route inside the band, rolled only when north-up does not fit.
function fitView(route: Vec[]): View | null {
  const mid = route[Math.floor(route.length / 2)]
  const samples = route.filter((_, i) => i % 5 === 0 || i === route.length - 1)
  for (const roll of ROLLS) {
    for (let r = FRAME_R; r >= 240; r *= 0.95) {
      let best: { view: View; offset: number } | null = null
      for (let tilt = 0; tilt <= 80; tilt += 2) {
        const view = makeView(mid, r, tilt, roll)
        const points = samples.map(view.project)
        if (!points.every(fits)) continue
        const ys = points.map((p) => p.y)
        const offset = Math.abs((Math.min(...ys) + Math.max(...ys)) / 2 - H * 0.55)
        if (!best || offset < best.offset) best = { view, offset }
      }
      if (best) return best.view
    }
  }
  return null
}

const clamp = (v: number, max: number) => Math.round(Math.max(-200, Math.min(max + 200, v)))

function toPath(points: { x: number; y: number }[], minStep = 2): string {
  let d = ''
  let count = 0
  let last = { x: Infinity, y: Infinity }
  let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity]
  for (const point of points) {
    const p = { x: clamp(point.x, W), y: clamp(point.y, BLEED) }
    if (Math.hypot(p.x - last.x, p.y - last.y) < minStep) continue
    d += d ? `${count++ ? ' ' : 'l'}${p.x - last.x},${p.y - last.y}` : `M${p.x},${p.y}`
    last = p
    left = Math.min(left, p.x)
    right = Math.max(right, p.x)
    top = Math.min(top, p.y)
    bottom = Math.max(bottom, p.y)
  }
  return count && right > 0 && left < W && bottom > 0 && top < BLEED ? d : ''
}

type Run = { points: Pt[]; start: number; end: number; used?: boolean }

function landPath({ r, cy, project }: View, minStep: number): string {
  const limbPoint = (angle: number): Pt => ({ x: W / 2 + r * Math.cos(angle), y: cy - r * Math.sin(angle), z: 0 })
  const angleOf = (p: Pt) => Math.atan2(cy - p.y, p.x - W / 2)
  const crossing = (a: Pt, b: Pt) => {
    const t = a.z / (a.z - b.z)
    return angleOf({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: 0 })
  }
  const shapes: Pt[][] = []
  const runs: Run[] = []

  for (const ring of LAND_RINGS) {
    const points = ring.map(project)
    const firstHidden = points.findIndex((p) => p.z <= 0)
    if (firstHidden < 0) {
      shapes.push(points)
      continue
    }
    let run: Run | null = null
    for (let i = 0; i < points.length; i++) {
      const a = points[(firstHidden + i) % points.length]
      const b = points[(firstHidden + i + 1) % points.length]
      if (a.z <= 0 && b.z > 0) {
        const start = crossing(a, b)
        run = { points: [limbPoint(start)], start, end: 0 }
      }
      if (b.z > 0) run?.points.push(b)
      else if (run) {
        run.end = crossing(a, b)
        run.points.push(limbPoint(run.end))
        runs.push(run)
        run = null
      }
    }
  }

  // Land is on the right of each outline, so hidden parts close clockwise along the horizon.
  const clockwise = (from: number, to: number) => (from - to + 4 * Math.PI) % (2 * Math.PI)
  for (const first of runs) {
    if (first.used) continue
    const shape: Pt[] = []
    let current: Run = first
    do {
      current.used = true
      shape.push(...current.points)
      const { end } = current
      const next = runs
        .filter((run) => !run.used || run === first)
        .reduce((a, b) => (clockwise(end, b.start) < clockwise(end, a.start) ? b : a))
      const sweep = clockwise(end, next.start)
      for (let s = 0.03; s < sweep; s += 0.03) shape.push(limbPoint(end - s))
      current = next
    } while (current !== first)
    shapes.push(shape)
  }

  return shapes
    .map((shape) => toPath(shape, minStep))
    .filter((d) => d.split(' ').length > 2)
    .map((d) => d + 'Z')
    .join('')
}

const HALO = 'stroke="white" stroke-width="7" stroke-linejoin="round" paint-order="stroke"'

function label(text: string, x: number, y: number, anchor: 'start' | 'middle' | 'end'): string {
  return `<text x="${Math.round(x)}" y="${Math.round(y)}" text-anchor="${anchor}" font-size="30" font-weight="800" ${HALO}>${text}</text>`
}

// Null when the route is too short to read or does not fit. `from` and `to` must already be escaped.
export function buildGlobeSvg(
  route: GlobeRoute,
  opts: { from: string; to: string; progressPct: number; pctLabel?: string }
): string | null {
  const from = toVec(route.from.lat, route.from.lon)
  const to = toVec(route.to.lat, route.to.lon)
  const distance = angleBetween(from, to)
  if (distance < ROUTE_MIN_RAD || distance > 175 * RAD) return null

  const { progressPct } = opts
  const plane = route.plane ? toVec(route.plane.lat, route.plane.lon) : slerp(from, to, progressPct / 100)
  const flown = greatCircle(from, plane)
  const remaining = greatCircle(plane, to)
  const isMap = distance < GLOBE_MIN_RAD
  const path = [...greatCircle(from, to), ...(route.plane ? [...flown, ...remaining] : [])]
  const view = isMap ? fitMap(path, distance) : fitView(path)
  if (!view) return null

  const { project } = view
  const frameR = isMap ? FRAME_R : view.r
  const a = project(from)
  const b = project(to)
  const p = project(plane)
  const [tail, nose] = progressPct < 50 ? [p, project(slerp(plane, to, 0.03))] : [project(slerp(plane, from, 0.03)), p]
  const angle = Math.atan2(nose.y - tail.y, nose.x - tail.x)
  const heading = (angle / RAD).toFixed(0)

  // The percentage sits beside the plane, on the upper side of the route.
  const side = Math.cos(angle) < 0 ? -1 : 1
  const pctX = Math.sin(angle) * side
  const pctY = -Math.cos(angle) * side
  const pctAnchor = Math.abs(pctX) < 0.4 ? 'middle' : pctX > 0 ? 'start' : 'end'

  const flownPath = progressPct > 0 ? toPath(flown.map(project)) : ''
  const remainingPath = progressPct < 100 ? toPath(remaining.map(project)) : ''
  const airportLabel = (text: string, at: Pt, other: Pt, parked: boolean) => {
    if (parked) return label(text, at.x, at.y - 44, 'middle')
    return at.x < other.x ? label(text, at.x - 18, at.y + 10, 'end') : label(text, at.x + 18, at.y + 10, 'start')
  }

  return `<svg class="globe-svg" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
      <clipPath id="globe-frame"><circle cx="${W / 2}" cy="${Math.round(frameR + 4)}" r="${Math.round(frameR)}" /></clipPath>
      <g clip-path="url(#globe-frame)" stroke-linejoin="round">
        <path d="${landPath(view, isMap ? 3 : 4)}" fill="#c4c4c4" stroke="#777" stroke-width="1.5" fill-rule="evenodd" />
        ${
          isMap
            ? `<path d="${BORDER_LINES.map((line) => line.map(project))
                .filter((line) => line.every((p) => p.z > 0))
                .map((line) => toPath(line, 4))
                .join('')}" fill="none" stroke="white" stroke-width="2.5" />`
            : ''
        }
      </g>
      <circle cx="${W / 2}" cy="${Math.round(frameR + 4)}" r="${Math.round(frameR)}" fill="none" stroke="black" stroke-width="4" />
      <g fill="none" stroke-linecap="round" stroke-linejoin="round">
        <path d="${flownPath}${remainingPath}" stroke="white" stroke-width="13" />
        <path d="${remainingPath}" stroke="black" stroke-width="5" stroke-dasharray="1 12" />
        <path d="${flownPath}" stroke="black" stroke-width="6" />
      </g>
      <circle cx="${Math.round(a.x)}" cy="${Math.round(a.y)}" r="9" stroke="white" stroke-width="3" />
      <circle cx="${Math.round(b.x)}" cy="${Math.round(b.y)}" r="8" fill="white" stroke="black" stroke-width="5" />
      <g transform="translate(${Math.round(p.x)},${Math.round(p.y)}) rotate(${heading})" stroke="white" stroke-width="2.4" paint-order="stroke">${planeArcPath(3.2)}</g>
      ${airportLabel(opts.from, a, b, progressPct === 0)}
      ${airportLabel(opts.to, b, a, progressPct === 100)}
      ${opts.pctLabel ? label(opts.pctLabel, p.x + pctX * 38, p.y + 10 + pctY * 54, pctAnchor) : ''}
    </svg>`
}
