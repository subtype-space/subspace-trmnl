import type { FlightDisplayData, NearbyPlane } from '../../types/aerodatabox/types.js'
import type { MarkupVariant } from '../../types/trmnl/types.js'
import { LAND } from './land.js'
import { planeArcPath } from './formatters.js'

type Vec = [number, number, number]
type Pt = { x: number; y: number }
type GlobeRoute = NonNullable<FlightDisplayData['route']>

const RAD = Math.PI / 180
const BLEED = 540
const HORIZON_Y = 4
const MIN_ROUTE = 150 / 6371
const LOW_ORBIT = 0.2
const LOWEST = 0.035

// The route fits in the width and height, and the land continues below it. `margin` keeps space for the labels.
type Frame = { width: number; height: number; margin: number; minRadius: number }
const FRAMES: Record<MarkupVariant, Frame> = {
  full: { width: 1020, height: 250, margin: 170, minRadius: 240 },
  half_vertical: { width: 510, height: 250, margin: 95, minRadius: 150 },
  half_horizontal: { width: 510, height: 205, margin: 95, minRadius: 150 },
  quadrant: { width: 250, height: 270, margin: 95, minRadius: 150 },
}

const toVec = (lat: number, lon: number): Vec => [
  Math.cos(lat * RAD) * Math.cos(lon * RAD),
  Math.cos(lat * RAD) * Math.sin(lon * RAD),
  Math.sin(lat * RAD),
]
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const combine = (a: Vec, p: number, b: Vec, q: number): Vec => [a[0] * p + b[0] * q, a[1] * p + b[1] * q, a[2] * p + b[2] * q]
const angleBetween = (a: Vec, b: Vec) => Math.acos(Math.max(-1, Math.min(1, dot(a, b))))

function slerp(a: Vec, b: Vec, t: number): Vec {
  const w = angleBetween(a, b)
  if (w < 1e-6) return a
  return combine(a, Math.sin((1 - t) * w) / Math.sin(w), b, Math.sin(t * w) / Math.sin(w))
}

const greatCircle = (a: Vec, b: Vec) => Array.from({ length: 41 }, (_, i) => slerp(a, b, i / 40))

// A curve from the airport to the plane that arrives in the direction of the destination.
// Sharper turns bend less, so a plane that has passed its destination does not draw a loop.
function flownCurve(from: Vec, plane: Vec, to: Vec): Vec[] {
  const flown = angleBetween(from, plane)
  const left = angleBetween(plane, to)
  const turn = (Math.cos(flown) * Math.cos(left) - dot(from, to)) / (Math.sin(flown) * Math.sin(left)) || 0 // cosine
  const bend = slerp(plane, to, (-Math.min(flown / 2, left) * Math.max(0, Math.min(1, turn))) / left)
  return Array.from({ length: 41 }, (_, i) => slerp(slerp(from, bend, i / 40), slerp(bend, plane, i / 40), i / 40))
}

// Long edges are split so that they follow the curve of the globe.
const LAND_RINGS: Vec[][] = LAND.split(';').map((line) => {
  let lon = 0
  let lat = 0
  const points = line.split(' ').map((step) => {
    const [dLon, dLat] = step.split(',').map(Number)
    lon += dLon
    lat += dLat
    return toVec(lat / 50, lon / 50)
  })
  return points.flatMap((p, i) => {
    const next = points[(i + 1) % points.length]
    const steps = Math.ceil(angleBetween(p, next) / (2 * RAD)) || 1
    return Array.from({ length: steps }, (_, j) => slerp(p, next, j / steps))
  })
})
const COAST_SAMPLE = LAND_RINGS.flatMap((ring) => ring.filter((_, i) => i % 6 === 0))

type Camera = {
  frame: Frame
  globeRadius: number // in the image
  project: (v: Vec) => Pt
  visible: (v: Vec) => number // positive on the near side of the horizon
  horizonAt: (angle: number) => Vec
  horizonAngle: (v: Vec) => number
}

// Looks across the globe at `mid` from `height` (in earth radii), with the horizon fixed at the top of the image.
// `share` is how far the camera stands back, as a part of the distance to its horizon. `roll` turns it from north-up.
function makeCamera(frame: Frame, mid: Vec, height: number, share: number, midY: number, roll: number): Camera {
  const distance = 1 + height
  const horizon = Math.acos(1 / distance)
  const back = share * horizon
  const lon = Math.atan2(mid[1], mid[0])
  const east: Vec = [-Math.sin(lon), Math.cos(lon), 0]
  const midUp = combine(cross(mid, east), Math.cos(roll * RAD), east, Math.sin(roll * RAD))
  const nadir = combine(mid, Math.cos(back), midUp, -Math.sin(back))
  const up = combine(midUp, Math.cos(back), mid, Math.sin(back))
  const right = cross(up, nadir)

  // Angles from the center of the globe. The lens is stereographic, because a flat lens bends the horizon out of round.
  const midAngle = Math.atan2(Math.sin(back), distance - Math.cos(back))
  const edgeAngle = Math.PI / 2 - horizon
  // Low cameras aim above the horizon, which makes its curve flatter.
  const aim = height < LOW_ORBIT ? edgeAngle + 0.75 * (edgeAngle - midAngle) : 0
  const forward = combine(up, Math.sin(aim), nadir, -Math.cos(aim))
  const imageUp = combine(up, Math.cos(aim), nadir, Math.sin(aim))
  const lens = (angle: number) => 2 * Math.tan((angle - aim) / 2)
  const focal = (midY - HORIZON_Y) / (lens(edgeAngle) - lens(midAngle))
  const centerY = HORIZON_Y + focal * lens(edgeAngle)
  const fromCamera = (v: Vec) => combine(v, 1, nadir, -distance)

  return {
    frame,
    globeRadius: (focal * (lens(edgeAngle) - lens(-edgeAngle))) / 2,
    project: (v) => {
      const d = fromCamera(v)
      const scale = (2 * focal) / (Math.hypot(...d) + dot(d, forward))
      return { x: frame.width / 2 + dot(d, right) * scale, y: centerY - dot(d, imageUp) * scale }
    },
    visible: (v) => dot(v, nadir) - 1 / distance,
    horizonAt: (angle) => combine(nadir, 1 / distance, combine(right, Math.cos(angle), up, Math.sin(angle)), Math.sin(horizon)),
    horizonAngle: (v) => Math.atan2(dot(v, up), dot(v, right)),
  }
}

const ROLLS = [0, 15, -15, 30, -30, 45, -45, 60, -60, 75, -75, 90]

const inBand = (p: Pt, { width, height, margin }: Frame) =>
  p.x >= margin && p.x <= width - margin && p.y >= 40 && p.y <= height - 35

function showsCoast(camera: Camera): boolean {
  const { width, height, margin } = camera.frame
  let count = 0
  for (const v of COAST_SAMPLE) {
    if (camera.visible(v) <= 0) continue
    const p = camera.project(v)
    if (p.x > margin - 20 && p.x < width - margin + 20 && p.y > 60 && p.y < height && ++count >= 12) return true
  }
  return false
}

// The lowest camera that shows the whole route. It goes higher when there is no coastline near the route.
function fitCamera(route: Vec[], frame: Frame): Camera | null {
  const mid = route[20]
  const ends = [route[0], route[40]]
  const samples = route.filter((_, i) => i % 5 === 0)
  const length = angleBetween(ends[0], ends[1])
  const lowest = Math.max(LOWEST, Math.min(length * 0.9, 0.09 + length * 0.3))
  let closest: Camera | null = null
  for (const roll of ROLLS) {
    for (let height = lowest; height < 20; height *= 1.08) {
      const camera = [150, 120, 90, 60]
        .flatMap((midY) => [0.25, 0.35, 0.45, 0.55].map((share) => makeCamera(frame, mid, height, share, midY, roll)))
        .find(
          (c) => c.globeRadius >= frame.minRadius && samples.every((v) => c.visible(v) > 0.01 && inBand(c.project(v), frame))
        )
      if (!camera) continue
      closest ??= camera
      const [a, b] = ends.map(camera.project)
      if (Math.hypot(a.x - b.x, a.y - b.y) < 130) return closest
      if (showsCoast(camera)) return camera
    }
    if (closest) return closest
  }
  return null
}

const toLine = (points: Pt[]) => points.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join('')

const clamp = (v: number, max: number) => Math.round(Math.max(-200, Math.min(max + 200, v)))

function toShape(points: Pt[], width: number): string {
  const kept: Pt[] = []
  for (const point of points) {
    const p = { x: clamp(point.x, width), y: clamp(point.y, BLEED) }
    const last = kept[kept.length - 1]
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) >= 3) kept.push(p)
  }
  const xs = kept.map((p) => p.x)
  const ys = kept.map((p) => p.y)
  const onScreen = Math.max(...xs) > 0 && Math.min(...xs) < width && Math.max(...ys) > 0 && Math.min(...ys) < BLEED
  if (kept.length < 4 || !onScreen) return ''
  const steps = kept.slice(1).map((p, i) => `${p.x - kept[i].x},${p.y - kept[i].y}`)
  return `M${kept[0].x},${kept[0].y}l${steps.join(' ')}Z`
}

type Run = { points: Vec[]; start: number; end: number; used?: boolean }

function landPath(camera: Camera): string {
  const { visible, horizonAt, horizonAngle } = camera
  const crossing = (a: Vec, b: Vec) => {
    const t = visible(a) / (visible(a) - visible(b))
    return horizonAngle(combine(a, 1 - t, b, t))
  }
  const shapes: Vec[][] = []
  const runs: Run[] = []

  for (const ring of LAND_RINGS) {
    const firstHidden = ring.findIndex((p) => visible(p) <= 0)
    if (firstHidden < 0) {
      shapes.push(ring)
      continue
    }
    let run: Run | null = null
    for (let i = 0; i < ring.length; i++) {
      const a = ring[(firstHidden + i) % ring.length]
      const b = ring[(firstHidden + i + 1) % ring.length]
      if (visible(a) <= 0 && visible(b) > 0) {
        const start = crossing(a, b)
        run = { points: [horizonAt(start)], start, end: 0 }
      }
      if (visible(b) > 0) run?.points.push(b)
      else if (run) {
        run.end = crossing(a, b)
        run.points.push(horizonAt(run.end))
        runs.push(run)
        run = null
      }
    }
  }

  // Land is on the right of each outline, so hidden parts close clockwise along the horizon.
  // The tolerance stops an island on the horizon from closing the long way around.
  const clockwise = (from: number, to: number) => ((from - to + 4 * Math.PI + 0.05) % (2 * Math.PI)) - 0.05
  for (const first of runs) {
    if (first.used) continue
    const shape: Vec[] = []
    let current: Run = first
    do {
      current.used = true
      shape.push(...current.points)
      const { end } = current
      const next = runs
        .filter((run) => !run.used || run === first)
        .reduce((a, b) => (clockwise(end, b.start) < clockwise(end, a.start) ? b : a))
      const sweep = clockwise(end, next.start)
      for (let s = 0.02; s < sweep; s += 0.02) shape.push(horizonAt(end - s))
      current = next
    } while (current !== first)
    shapes.push(shape)
  }

  return shapes.map((shape) => toShape(shape.map(camera.project), camera.frame.width)).join('')
}

function horizonPath({ horizonAt, project, frame }: Camera): string {
  const points = Array.from({ length: 361 }, (_, i) => horizonAt((270 - i) * RAD)).map(project)
  return toLine(points.filter((p) => p.x > -200 && p.x < frame.width + 200 && p.y < BLEED + 200))
}

function label(text: string, x: number, y: number, anchor: 'start' | 'middle' | 'end'): string {
  return `<text x="${Math.round(x)}" y="${Math.round(y)}" text-anchor="${anchor}" font-size="30" font-weight="800" stroke="white" stroke-width="7" stroke-linejoin="round" paint-order="stroke">${text}</text>`
}

const globeSvg = (
  camera: Camera,
  content: string
) => `<svg class="globe-svg" viewBox="0 0 ${camera.frame.width} ${camera.frame.height}" xmlns="http://www.w3.org/2000/svg">
      <path d="${landPath(camera)}" fill="#c4c4c4" stroke="#777" stroke-width="1.5" stroke-linejoin="round" fill-rule="evenodd" />
      <path d="${horizonPath(camera)}" fill="none" stroke="black" stroke-width="4" />
      ${content}
    </svg>`

const planeMark = (p: Pt, angle: number) =>
  `<g transform="translate(${Math.round(p.x)},${Math.round(p.y)}) rotate(${(angle / RAD).toFixed(0)})" stroke="white" stroke-width="2.4" paint-order="stroke">${planeArcPath(3.2)}</g>`

// Null when the route is too short to read or does not fit. `from` and `to` must already be escaped.
export function buildGlobeSvg(
  route: GlobeRoute,
  opts: { from: string; to: string; progressPct: number; pctLabel?: string },
  variant: MarkupVariant = 'full'
): string | null {
  const from = toVec(route.from.lat, route.from.lon)
  const to = toVec(route.to.lat, route.to.lon)
  const distance = angleBetween(from, to)
  if (distance < MIN_ROUTE || distance > 175 * RAD) return null

  const { progressPct } = opts
  const plane = route.plane ? toVec(route.plane.lat, route.plane.lon) : slerp(from, to, progressPct / 100)
  const flown = flownCurve(from, plane, to)
  const remaining = greatCircle(plane, to)
  const camera = fitCamera([...greatCircle(from, to), ...(route.plane ? [...flown, ...remaining] : [])], FRAMES[variant])
  if (!camera) return null

  const { project } = camera
  const a = project(from)
  const b = project(to)
  const p = project(plane)
  const tail = project(flown.filter((v) => angleBetween(v, plane) > 0.03).pop() ?? from)
  const nose = project(slerp(plane, to, Math.min(1, 0.03 / (angleBetween(plane, to) || 1))))
  const angle = Math.atan2(nose.y - tail.y, nose.x - tail.x)

  // The percentage sits beside the plane, on the upper side of the route.
  const side = Math.cos(angle) < 0 ? -1 : 1
  const pctX = Math.sin(angle) * side
  const pctY = -Math.cos(angle) * side
  const pctAnchor = Math.abs(pctX) < 0.4 ? 'middle' : pctX > 0 ? 'start' : 'end'

  const flownPath = progressPct > 0 ? toLine(flown.map(project)) : ''
  const remainingPath = progressPct < 100 ? toLine(remaining.map(project)) : ''
  const airportLabel = (text: string, at: Pt, other: Pt, parked: boolean) => {
    if (parked) return label(text, at.x, at.y - 44, 'middle')
    return at.x < other.x ? label(text, at.x - 18, at.y + 10, 'end') : label(text, at.x + 18, at.y + 10, 'start')
  }

  return globeSvg(
    camera,
    `<g fill="none" stroke-linecap="round" stroke-linejoin="round">
        <path d="${flownPath}${remainingPath}" stroke="white" stroke-width="13" />
        <path d="${remainingPath}" stroke="black" stroke-width="5" stroke-dasharray="1 12" />
        <path d="${flownPath}" stroke="black" stroke-width="6" />
      </g>
      <circle cx="${Math.round(a.x)}" cy="${Math.round(a.y)}" r="9" stroke="white" stroke-width="3" />
      <circle cx="${Math.round(b.x)}" cy="${Math.round(b.y)}" r="8" fill="white" stroke="black" stroke-width="5" />
      ${planeMark(p, angle)}
      ${airportLabel(opts.from, a, b, progressPct === 0)}
      ${airportLabel(opts.to, b, a, progressPct === 100)}
      ${opts.pctLabel ? label(opts.pctLabel, p.x + pctX * 38, p.y + 10 + pctY * 54, pctAnchor) : ''}`
  )
}

// The direction to the plane is exact. The distance is not to scale, because the plane would cover the home marker.
export function buildNearbySvg({ home, distanceKm, bearing, track = 0 }: NearbyPlane, variant: MarkupVariant = 'full'): string {
  const camera = makeCamera(FRAMES[variant], toVec(home.lat, home.lon), LOWEST, 0.25, 110, 0)
  const you = camera.project(toVec(home.lat, home.lon))
  const screenAngle = (compass: number) => {
    const north = 0.02 * Math.cos(compass * RAD)
    const east = (0.02 * Math.sin(compass * RAD)) / Math.cos(home.lat * RAD)
    const p = camera.project(toVec(home.lat + north, home.lon + east))
    return Math.atan2(p.y - you.y, p.x - you.x)
  }
  const angle = screenAngle(bearing)
  const sideways = variant === 'quadrant' ? 0.2 : 0.8 // less room above and below, and in the quadrant
  const gap = 50 + distanceKm * (0.5 + sideways * Math.abs(Math.cos(angle)))
  const plane = { x: you.x + Math.cos(angle) * gap, y: you.y + Math.sin(angle) * gap }
  const side = plane.x < you.x ? 1 : -1

  return globeSvg(
    camera,
    `<circle cx="${Math.round(you.x)}" cy="${Math.round(you.y)}" r="8" fill="white" stroke="black" stroke-width="5" />
      ${label('You', you.x + side * 18, you.y + 10, side > 0 ? 'start' : 'end')}
      ${planeMark(plane, screenAngle(track))}`
  )
}
