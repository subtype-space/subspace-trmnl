import { describe, it, expect } from 'vitest'
import { buildGlobeSvg, buildNearbySvg } from '../../../src/integrations/aerodatabox/globe.js'
import { renderMarkup } from '../../../src/integrations/aerodatabox/renderer.js'
import type { FlightDisplayData } from '../../../src/types/aerodatabox/types.js'
import type { MarkupVariant } from '../../../src/types/trmnl/types.js'

// A live, on-schedule in-flight sample; spread + override per test.
const sampleFlight: FlightDisplayData = {
  flightIata: 'UA1074',
  airlineIata: 'UA',
  airlineIcao: 'UAL',
  depAirport: 'BOS',
  arrAirport: 'SFO',
  status: 'Cruising',
  altitudeFt: '37,000',
  speedMph: '503',
  aircraftModel: 'Boeing 737 MAX 9',
  heading: '251°',
  delayString: null,
  depTime: '08:12',
  schedDep: '08:12',
  depDelayMin: 0,
  eta: '14:36',
  schedEta: '14:36',
  delayMin: null,
  minsToDeparture: null,
  minsRemaining: 138,
  progressPct: 62,
  lastUpdated: 'recently',
}

describe('renderMarkup', () => {
  it('renders compact cards for missing and unavailable data', () => {
    const empty = { ...sampleFlight, airlineIcao: '', depAirport: '', arrAirport: '', depTime: '--', eta: '--', progressPct: null, minsRemaining: null }
    const nf = renderMarkup({ ...empty, status: 'Flight not found', notFound: true }, 'full', 'https://example.com')
    expect(nf).toContain('class="flight-nf"')
    expect(nf).toContain('UA 1074')
    expect(nf).toContain('Flight not found')
    expect(nf).not.toContain('<svg')
    const unavailable = renderMarkup({ ...empty, status: 'Data unavailable' }, 'full', 'https://example.com')
    expect(unavailable).toContain('class="flight-nf"')
    expect(unavailable).not.toContain('<svg')
  })

  it('never prints the code twice when there is no airline: "Aircraft" for tail lookups, nothing otherwise', () => {
    const noAirline = { ...sampleFlight, flightIata: 'N12345', airlineIata: '', airlineIcao: '' }
    for (const variant of ['full', 'half_horizontal'] as const) {
      const tail = renderMarkup({ ...noAirline, byTail: true }, variant, 'https://example.com')
      expect(tail).toContain('<span class="airline-name">Aircraft</span>')
      expect(tail.split('N12345').length - 1).toBe(1)
      const num = renderMarkup(noAirline, variant, 'https://example.com')
      expect(num).not.toContain('<span class="airline-name">')
      expect(num.split('N12345').length - 1).toBe(1)
    }
  })

  it('renders the empty-state prompt when there are no flights', () => {
    const out = renderMarkup(null, 'full', 'https://example.com')
    expect(out).toContain('Configure flights')
    expect(out).toContain('Flight Tracker')
  })

  it('renders the full variant with a hero arc and a single info row (no stat cards)', () => {
    const out = renderMarkup(sampleFlight, 'full', 'https://example.com')
    expect(out).toContain('view--full')
    expect(out).toContain('<svg') // great-circle arc
    expect(out).toContain('UA 1074') // formatted flight code
    expect(out).toContain('United Airlines')
    expect(out).toContain('BOS')
    expect(out).toContain('SFO')
    expect(out).toContain('class="flight-info"')
    expect(out).not.toContain('class="stat-tile') // bordered tiles are gone
  })

  it('renders the flat route line with solid-flown / gray-remaining in flight on half_horizontal', () => {
    const out = renderMarkup(sampleFlight, 'half_horizontal', 'https://example.com')
    expect(out).toContain('view--half_horizontal')
    // assert on element usage, not the (always-present) CSS rule of the same name
    expect(out).toContain('class="route-line route-line-flown"')
    expect(out).toContain('class="route-line route-line-remaining route-line--airborne"')
  })

  it('keeps the remaining route dotted before departure', () => {
    const pre = { ...sampleFlight, progressPct: 0, minsToDeparture: 30 }
    expect(renderMarkup(pre, 'half_horizontal', 'https://example.com')).toContain('class="route-line route-line-remaining"')
    expect(renderMarkup(pre, 'full', 'https://example.com')).toContain('stroke-dasharray')
    const mid = renderMarkup(sampleFlight, 'full', 'https://example.com')
    expect(mid).toContain('stroke="#888"')
    expect(mid).not.toContain('stroke-dasharray')
  })

  it('uses the remaining style on both sides when progress is unknown', () => {
    const out = renderMarkup({ ...sampleFlight, progressPct: null }, 'half_horizontal', 'https://example.com')
    expect(out).not.toContain('class="route-line route-line-flown"')
    expect(out.match(/class="route-line route-line-remaining route-line--airborne"/g)).toHaveLength(2)
  })

  it('leads the info row with the arrival countdown and trails live telemetry as secondary text', () => {
    const out = renderMarkup(sampleFlight, 'full', 'https://example.com')
    expect(out).toContain('>ARRIVING IN<')
    expect(out).toContain('2h 18m')
    expect(out).toContain('class="info-telemetry"><span>37,000 ft</span><span>503 mph</span><span>251°</span><')
    // half variants drop heading to save width
    const half = renderMarkup(sampleFlight, 'half_vertical', 'https://example.com')
    expect(half).toContain('<span>37,000 ft</span><span>503 mph</span><')
    expect(half).not.toContain('251°')
  })

  it('hides telemetry when it is not meaningful (on the ground, landed, or unknown readings)', () => {
    const ground = renderMarkup({ ...sampleFlight, status: 'On Ground', altitudeFt: 'Ground', speedMph: '12' }, 'full', 'https://example.com')
    expect(ground).not.toContain('class="info-telemetry"')
    const landed = renderMarkup({ ...sampleFlight, status: 'Arrived', minsRemaining: -30 }, 'full', 'https://example.com')
    expect(landed).not.toContain('class="info-telemetry"')
    // a partial reading drops the unknown parts instead of printing --
    const partial = renderMarkup({ ...sampleFlight, speedMph: '--', heading: '--' }, 'full', 'https://example.com')
    expect(partial).toContain('class="info-telemetry"><span>37,000 ft</span><')
  })

  it('keeps the same structure with and without telemetry (no TRIP card, no row of --)', () => {
    const preFlight = {
      ...sampleFlight,
      status: 'Boarding',
      altitudeFt: '--',
      speedMph: '--',
      heading: '--',
      minsRemaining: 372,
      progressPct: 0,
    }
    const out = renderMarkup(preFlight, 'full', 'https://example.com')
    expect(out).toContain('class="flight-info"') // same info row as the in-flight leg
    expect(out).toContain('>ARRIVING IN<')
    expect(out).toContain('6h 12m')
    expect(out).not.toContain('class="info-telemetry"')
    expect(out).not.toContain('TRIP')
    expect(out).not.toContain('>--<')
  })

  describe('globe', () => {
    const BOS = { lat: 42.36, lon: -71.01 }
    const SFO = { lat: 37.62, lon: -122.38 }
    const JFK = { lat: 40.64, lon: -73.78 }
    const SIN = { lat: 1.36, lon: 103.99 }
    const render = (over: object, variant: MarkupVariant = 'full') =>
      renderMarkup({ ...sampleFlight, route: { from: BOS, to: SFO }, ...over }, variant, 'https://example.com')

    it('replaces the arc on the full layout', () => {
      const out = render({})
      expect(out).toContain('class="globe-svg"')
      expect(out).toContain('>62%</text>')
      expect(out).not.toContain('class="arc-svg"')
      expect(out).not.toMatch(/NaN|Infinity/)
      expect(render({ route: { from: JFK, to: SIN } })).toContain('class="globe-svg"')
    })

    it.each(['half_vertical', 'half_horizontal'] as const)('also draws short and long routes on %s', (variant) => {
      for (const to of [SFO, JFK, SIN]) {
        const out = render({ route: { from: BOS, to } }, variant)
        expect(out).toContain('class="globe-svg" viewBox="0 0 510 ')
        expect(out).toContain('>ARRIVING IN<')
        expect(out).not.toContain('class="route-line ')
      }
    })

    it('keeps the route line on the quadrant', () => {
      expect(render({}, 'quadrant')).toContain('class="route-line ')
      expect(render({}, 'quadrant')).not.toContain('class="globe-svg"')
    })

    it('also replaces the arc on short routes', () => {
      expect(render({ route: { from: BOS, to: JFK } })).toContain('class="globe-svg"')
    })

    it('keeps the arc when the route is tiny or unknown, or progress is unknown', () => {
      for (const over of [{ route: { from: JFK, to: { lat: 40.69, lon: -74.17 } } }, { route: undefined }, { progressPct: null }]) {
        const out = render(over)
        expect(out).toContain('class="arc-svg"')
        expect(out).not.toContain('class="globe-svg"')
      }
    })

    it('moves the plane to its reported position', () => {
      const planeAt = (html: string) => html.match(/<g transform="translate\(([^)]+)\)/)?.[1]
      expect(planeAt(render({ route: { from: BOS, to: SFO, plane: { lat: 35, lon: -95 } } }))).not.toBe(planeAt(render({})))
    })
  })

  it('keeps the tail number visible beside a logo', () => {
    const out = renderMarkup({ ...sampleFlight, trackedTail: 'N12345' }, 'full', 'https://example.com')
    expect(out).toContain('<span class="airline-name airline-name--tail">Tail N12345</span>')
  })

  it('labels the arc with completion % only mid-flight', () => {
    const mid = renderMarkup(sampleFlight, 'full', 'https://example.com')
    expect(mid).toContain('>62%</text>')
    const pre = renderMarkup({ ...sampleFlight, progressPct: 0, minsToDeparture: 30 }, 'full', 'https://example.com')
    expect(pre).not.toContain('class="arc-pct"')
    const done = renderMarkup({ ...sampleFlight, status: 'Arrived', progressPct: 100 }, 'full', 'https://example.com')
    expect(done).not.toContain('class="arc-pct"')
  })

  it('drops the info row only when there is neither a countdown nor telemetry', () => {
    const errorState = {
      ...sampleFlight,
      status: 'Data unavailable',
      altitudeFt: '--',
      speedMph: '--',
      heading: '--',
      minsRemaining: null,
      progressPct: null,
    }
    const out = renderMarkup(errorState, 'full', 'https://example.com')
    expect(out).not.toContain('class="flight-info"')
  })

  it('leads with the logo, and flags the header when there is no logo', () => {
    const withLogo = renderMarkup(sampleFlight, 'full', 'https://example.com')
    expect(withLogo).toContain('/public/radarbox_banners/UAL.png')
    expect(withLogo).not.toContain('class="flight-top flight-top--no-logo"')
    const noLogo = renderMarkup({ ...sampleFlight, airlineIcao: '' }, 'full', 'https://example.com')
    expect(noLogo).not.toContain('<img')
    expect(noLogo).toContain('class="flight-top flight-top--no-logo"')
  })

  it('stacks dep/arr times under the airport codes on half variants (not as duplicate stats)', () => {
    const out = renderMarkup(sampleFlight, 'half_vertical', 'https://example.com')
    expect(out).toContain('route-end')
    expect(out).toContain('route-time')
    expect(out).toContain('08:12') // departure under BOS
    expect(out).toContain('14:36') // arrival under SFO
    // times are no longer echoed as ETA:/DEP: stat rows
    expect(out).not.toContain('ETA:')
    expect(out).not.toContain('DEP:')
  })

  it('renders the plane as an SVG silhouette rather than the engine-heavy ✈ glyph', () => {
    const full = renderMarkup(sampleFlight, 'full', 'https://example.com')
    const half = renderMarkup(sampleFlight, 'half_vertical', 'https://example.com')
    expect(full).not.toContain('✈')
    expect(half).not.toContain('✈')
    expect(half).toContain('plane-icon') // inline SVG on the flat route line
  })

  it('spells out notable (>15 min) deviations as an explicit delay amount plus the scheduled time', () => {
    const late = renderMarkup({ ...sampleFlight, delayMin: 22, schedEta: '14:14' }, 'full', 'https://example.com')
    expect(late).toContain('>22m late<')
    expect(late).toContain('>was 14:14<')

    const early = renderMarkup({ ...sampleFlight, delayMin: -20, schedEta: '14:56' }, 'full', 'https://example.com')
    expect(early).toContain('>20m early<')
    expect(early).toContain('>was 14:56<')

    const long = renderMarkup({ ...sampleFlight, delayMin: 95, schedEta: '13:01' }, 'full', 'https://example.com')
    expect(long).toContain('>1h 35m late<')

    // minor deviations stay inside the on-time window: no callout (matches the "On time" verdict)
    const minor = renderMarkup({ ...sampleFlight, delayMin: 10, schedEta: '14:26' }, 'full', 'https://example.com')
    expect(minor).not.toContain('m late<')
    expect(minor).not.toContain('>was ')

    // unknown schedule: no callout
    const unknown = renderMarkup({ ...sampleFlight, delayMin: 40, schedEta: '--' }, 'full', 'https://example.com')
    expect(unknown).not.toContain('m late<')
  })

  it('fits the deviation to each variant (stacked on full, delta-only everywhere else)', () => {
    const late = { ...sampleFlight, delayMin: 22, schedEta: '14:14' }
    for (const variant of ['half_horizontal', 'half_vertical'] as const) {
      const half = renderMarkup(late, variant, 'https://example.com')
      expect(half).toContain('>22m late<')
      expect(half).not.toContain('was 14:14')
    }
    const quad = renderMarkup(late, 'quadrant', 'https://example.com')
    expect(quad).toContain('>22m late<')
    expect(quad).not.toContain('was 14:14')
  })

  it('calls out departure and arrival deviations independently', () => {
    // Departed 26 late but arriving only 10 early: origin gets the callout, arrival doesn't.
    const mixed = { ...sampleFlight, depDelayMin: 26, schedDep: '07:46', delayMin: -10, schedEta: '14:46' }
    const out = renderMarkup(mixed, 'full', 'https://example.com')
    expect(out).toContain('>26m late<')
    expect(out).toContain('>was 07:46<')
    expect(out).not.toContain('was 14:46')
  })

  it('shows the on-time verdict in the header status line, and hides it when unknown', () => {
    const onTime = { ...sampleFlight, delayString: 'On time' }
    expect(renderMarkup(onTime, 'full', 'https://example.com')).toContain('Cruising <span class="flight-adherence">· On time')
    for (const variant of ['half_horizontal', 'half_vertical', 'quadrant'] as const) {
      expect(renderMarkup(onTime, variant, 'https://example.com')).not.toContain('·')
    }
    const delayed = renderMarkup({ ...sampleFlight, delayString: 'Delayed' }, 'full', 'https://example.com')
    expect(delayed).toContain('class="flight-adherence"')
    expect(delayed).toContain('Delayed')
    const unknown = renderMarkup({ ...sampleFlight, delayString: null }, 'full', 'https://example.com')
    expect(unknown).not.toContain('class="flight-adherence"')
    expect(unknown).not.toContain('·')
  })

  it('does not surface delayString on half variants (the "was" anchors carry the delay there)', () => {
    const out = renderMarkup({ ...sampleFlight, delayString: 'Delayed' }, 'half_horizontal', 'https://example.com')
    expect(out).not.toContain('class="flight-adherence"')
    expect(out).not.toContain('Delayed') // status is 'Cruising'; adherence never rendered on halves
  })

  it('counts down to departure (DEPARTS IN) pre-takeoff, then to arrival (ARRIVING IN)', () => {
    const noTelemetry = { ...sampleFlight, altitudeFt: '--', speedMph: '--', heading: '--' }
    const preDep = renderMarkup({ ...noTelemetry, status: 'Boarding', minsToDeparture: 45 }, 'full', 'https://example.com')
    expect(preDep).toContain('>DEPARTS IN<')
    expect(preDep).toContain('45m')
    expect(preDep).not.toContain('>ARRIVING IN<')
    expect(preDep).not.toContain('class="info-primary info-primary--past"')

    const airborne = renderMarkup(
      { ...noTelemetry, status: 'In Flight', minsToDeparture: -20, minsRemaining: 140 },
      'full',
      'https://example.com'
    )
    expect(airborne).toContain('>ARRIVING IN<')
    expect(airborne).toContain('2h 20m')
    expect(airborne).not.toContain('>DEPARTS IN<')

    // half variants have room for the full labels too
    const halfPre = renderMarkup({ ...noTelemetry, status: 'Boarding', minsToDeparture: 45 }, 'half_vertical', 'https://example.com')
    expect(halfPre).toContain('>DEPARTS IN<')
    expect(halfPre).not.toContain('DEP IN<')
  })

  it.each([0, -12])('says that an airborne flight arrives soon at %i minutes', (minsRemaining) => {
    const flight = { ...sampleFlight, status: 'Descending', awaitingDeparture: false, minsRemaining }
    for (const variant of ['full', 'half_horizontal', 'half_vertical'] as const) {
      expect(renderMarkup(flight, variant, 'https://example.com')).toMatch(/>ARRIVING<.*>Soon</s)
    }
  })

  it('shows ARRIVED (how long ago) instead of a stale "Arriving" countdown once the flight has landed', () => {
    // Regression: an Arrived flight still carries progressPct/minsRemaining, so the countdown
    // used to render "ARRIVING IN / Arriving" for a flight that landed hours ago.
    const arrived = {
      ...sampleFlight,
      status: 'Arrived',
      altitudeFt: '--',
      speedMph: '--',
      heading: '--',
      progressPct: 100,
      minsRemaining: -312,
      eta: '14:54',
    }
    const full = renderMarkup(arrived, 'full', 'https://example.com')
    expect(full).toContain('>ARRIVED<')
    expect(full).toContain('>5h 12m ago<')
    expect(full).toContain('class="info-primary info-primary--past"') // historical -> rendered quieter than a live countdown
    expect(full).toContain('>14:54<') // landing clock stays under the arrival airport
    expect(full).not.toContain('>ARRIVING IN<')
    expect(full).not.toContain('>Arriving<')

    const half = renderMarkup(arrived, 'half_horizontal', 'https://example.com')
    expect(half).toContain('>ARRIVED<')
    expect(half).not.toContain('ARRIVING IN')

    const likely = renderMarkup({ ...arrived, status: 'Likely Arrived' }, 'full', 'https://example.com')
    expect(likely).not.toContain('>ARRIVED<')
    expect(likely).toContain('>LAST ETA<')
    expect(likely).not.toContain('5h 12m ago')
    expect(likely).not.toContain('>Arriving<')

    // no countdown data: fall back to the landing clock
    const noCountdown = renderMarkup({ ...arrived, minsRemaining: null }, 'full', 'https://example.com')
    expect(noCountdown).toContain('class="info-value">14:54<')
  })
})

it('the globe view does not move with the reported plane position', () => {
  const from = { lat: 40.64, lon: -73.78 }
  const to = { lat: 1.36, lon: 103.99 }
  const airports = (plane?: { lat: number; lon: number }) =>
    buildGlobeSvg({ from, to, plane }, { from: 'JFK', to: 'SIN', progressPct: 5 })?.match(/<circle [^>]*>/g)
  expect(airports()).toHaveLength(2)
  expect(airports({ lat: 48.2, lon: -73.3 })).toEqual(airports())
})

it('keeps the plane pointing forward just after it passes the destination', () => {
  const route = { from: { lat: 38.85, lon: -77.04 }, to: { lat: 41.98, lon: -87.9 }, plane: { lat: 42.2, lon: -88.6 } }
  const svg = buildGlobeSvg(route, { from: 'DCA', to: 'ORD', progressPct: 94 })
  const tilt = Number(svg?.match(/rotate\((-?\d+)\)" stroke="white"/)?.[1])
  expect(Math.cos((tilt * Math.PI) / 180)).toBeLessThan(-0.9)
})

it('draws a smooth route through an off-route plane, with the plane along it', () => {
  const from = { lat: 35.55, lon: 139.78 }
  const to = { lat: 38.94, lon: -77.46 }
  for (const [plane, progressPct] of [
    [{ lat: 46, lon: -122 }, 68],
    [{ lat: 42, lon: 170 }, 24],
  ] as const) {
    const svg = buildGlobeSvg({ from, to, plane }, { from: 'HND', to: 'IAD', progressPct }) ?? ''
    const line = (stroke: string) =>
      [...(svg.match(new RegExp(`d="([^"]+)" ${stroke}`))?.[1] ?? '').matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map((m) => [+m[1], +m[2]])
    const direction = ([a, b]: number[][]) => (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI
    const flown = direction(line('stroke="black" stroke-width="6"').slice(-2))
    const remaining = direction(line('stroke="black" stroke-width="5" stroke-dasharray').slice(0, 2))
    const tilt = Number(svg.match(/rotate\((-?\d+)\)" stroke="white"/)?.[1])
    expect(Math.abs(flown - remaining)).toBeLessThan(8)
    expect(Math.abs(tilt - (flown + remaining) / 2)).toBeLessThan(4)
  }
})

it.each([
  ['short', { lat: 39.18, lon: -76.67 }, { lat: 34.9, lon: -82.22 }],
  ['long', { lat: 42.36, lon: -71.01 }, { lat: 37.62, lon: -122.38 }],
])('draws the horizon as a true circle on a %s route', (_, from, to) => {
  const svg = buildGlobeSvg({ from, to }, { from: 'A', to: 'B', progressPct: 50 })
  const d = svg?.match(/d="([^"]+)" fill="none" stroke="black" stroke-width="4"/)?.[1] ?? ''
  const points = [...d.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map((m) => [Number(m[1]) - 510, Number(m[2]) - 4])
  const radius = (points[0][0] ** 2 + points[0][1] ** 2) / (2 * points[0][1])
  expect(points.length).toBeGreaterThan(20)
  for (const [x, y] of points) expect(Math.abs(Math.hypot(x, y - radius) - radius)).toBeLessThan(0.5)
})

describe('closest plane', () => {
  const nearby = { where: '21 km W', seen: 'Seen 10:18', home: { lat: 38.95, lon: -77.46 }, distanceKm: 21, bearing: 270, track: 208 }

  it.each(['full', 'half_vertical', 'half_horizontal', 'quadrant'] as const)('shows a map and the distance on %s', (variant) => {
    for (const over of [{}, { depAirport: '', arrAirport: '', route: undefined, progressPct: null }]) {
      const html = renderMarkup({ ...sampleFlight, ...over, nearby }, variant, 'https://example.com')
      expect(html).toContain('class="globe-svg"')
      expect(html).toContain('>SPOTTED</div><div class="globe-value">21 km W<')
      expect(html).not.toMatch(/ARRIVING IN|---|NaN/)
      expect(html).toContain('<span class="instance">Seen 10:18</span>')
    }
  })

  it('shows the home map with the airports when the route cannot be drawn', () => {
    const tooShort = { from: { lat: 40.64, lon: -73.78 }, to: { lat: 40.69, lon: -74.17 } }
    for (const over of [{ route: undefined }, { route: tooShort }, { progressPct: null }]) {
      const html = renderMarkup({ ...sampleFlight, ...over, nearby }, 'full', 'https://example.com')
      expect(html).toContain('>You</text>')
      expect(html).toContain('<div class="globe-code">BOS</div>')
      expect(html).not.toContain('class="arc-svg"')
    }
  })

  it('keeps the home marker still and puts the plane in its direction, clear of the marker', () => {
    for (const [bearing, dx, dy] of [
      [0, 0, -1],
      [90, 1, 0],
      [180, 0, 1],
      [270, -1, 0],
    ]) {
      for (const distanceKm of [0, 46]) {
        const svg = buildNearbySvg({ ...nearby, bearing, distanceKm })
        expect(svg).toContain('<circle cx="510" cy="110"')
        const [x, y] = svg.match(/translate\((\d+),(\d+)\)/)!.slice(1).map(Number)
        const gap = Math.hypot(x - 510, y - 110)
        expect(gap).toBeGreaterThanOrEqual(49)
        expect((x - 510) / gap).toBeCloseTo(dx, 1)
        expect((y - 110) / gap).toBeCloseTo(dy, 1)
        expect(y).toBeGreaterThan(30)
        expect(y).toBeLessThan(190)
        const mini = buildNearbySvg({ ...nearby, bearing, distanceKm }, 'quadrant').match(/translate\((\d+),/)!
        expect(Math.abs(Number(mini[1]) - 125)).toBeLessThan(93)
      }
    }
  })
})
