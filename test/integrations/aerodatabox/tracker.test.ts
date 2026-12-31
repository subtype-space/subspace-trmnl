import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AeroClient } from '../../../src/integrations/aerodatabox/aeroClient.js'
import { buildFlightDisplayData } from '../../../src/integrations/aerodatabox/statusMapper.js'
import { renderMarkup } from '../../../src/integrations/aerodatabox/renderer.js'
import { Rotation, targetsFor } from '../../../src/integrations/aerodatabox/rotation.js'
import type { AeroFlightContract } from '../../../src/types/aerodatabox/types.js'
import { logger } from '../../../src/utils/logger.js'

const minute = 60000
const flight: AeroFlightContract = {
  number: 'UA123',
  isCargo: false,
  codeshareStatus: 'IsOperator',
  status: 'Expected',
  lastUpdatedUtc: '2026-05-01 15:32Z',
  departure: {
    airport: { name: 'Dulles', iata: 'IAD', timeZone: 'America/New_York' },
    terminal: 'A',
    gate: 'B<2',
    scheduledTime: { utc: '2026-05-01 16:20Z', local: '2026-05-01 12:20-04:00' },
    predictedTime: { utc: '2026-05-01 16:50Z', local: '2026-05-01 12:50-04:00' },
  },
  arrival: {
    airport: { name: 'Narita', iata: 'NRT', timeZone: 'Asia/Tokyo' },
    gate: '41',
    baggageBelt: '6',
    scheduledTime: { utc: '2026-05-02 05:00Z', local: '2026-05-02 14:00+09:00' },
  },
  location: { lat: 1, lon: 1, altitude: { feet: 10000 }, groundSpeed: { miPerHour: 100 } },
}
const fetchMock = vi.fn()
const record = vi.fn()
function client() {
  return new AeroClient(
    'fixture',
    'direct',
    {
      activeMs: 30 * minute,
      settledMs: 240 * minute,
      notFoundMs: 55 * minute,
      nearDepartureMs: 15 * minute,
      nearDepartureWindowMs: 120 * minute,
    },
    record
  )
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-05-01T16:00Z'))
  vi.stubGlobal('fetch', fetchMock.mockReset())
  record.mockReset()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('uses the predicted clock for delay and countdown, and displays local dates and gate safely', () => {
  const data = buildFlightDisplayData(flight, { twelveHour: true })
  expect(data).toMatchObject({
    depTime: '12:50 PM',
    eta: '2:00 PM',
    depDelayMin: 30,
    minsToDeparture: 50,
    dayOffset: 1,
    depZone: 'EDT',
    arrZone: 'JST',
    lastUpdated: '28m ago',
  })
  const html = renderMarkup(data, 'full', 'https://example.org')
  for (const label of ['Terminal A', 'Gate B&lt;2', '<sup>+1</sup>', 'Updated 28m ago']) expect(html).toContain(label)
  expect(html.match(/[•·]/g)).toEqual(['·'])
  expect(html).toContain('class="flight-adherence">· Delayed')
})

it.each([
  ['Asia/Tokyo', 'JST'],
  ['Asia/Seoul', 'KST'],
  ['Asia/Jayapura', 'WIT'],
  ['Invalid/Zone', 'UTC+09'],
  [undefined, 'UTC+09'],
])('selects the UTC+9 label for %s by airport zone', (timeZone, label) => {
  const airport = { name: 'Example', timeZone }
  const point = { ...flight.arrival, airport }
  const data = buildFlightDisplayData({ ...flight, departure: point, arrival: point })
  expect(data.depZone).toBe(label)
  expect(data.arrZone).toBe(label)
  for (const variant of ['full', 'half_horizontal', 'half_vertical', 'quadrant'] as const) {
    expect(renderMarkup(data, variant, 'https://example.org')).toContain(`class="airport-zone">${label}</span>`)
  }
})
it.each(['Canceled', 'CanceledUncertain', 'Diverted'] as const)('suppresses telemetry and countdowns for %s', (status) => {
  const data = buildFlightDisplayData({ ...flight, status })
  expect(data).toMatchObject({ progressPct: null, minsToDeparture: null, minsRemaining: null, altitudeFt: '--' })
  for (const variant of ['full', 'half_horizontal', 'half_vertical', 'quadrant'] as const)
    expect(renderMarkup(data, variant, 'https://example.org')).not.toMatch(/DEPARTS IN|ARRIVING IN|<svg|30m late/)
})
it('adapts airport details and units to the flight phase', () => {
  const active = buildFlightDisplayData({ ...flight, status: 'EnRoute' }, { metric: true }, true)
  const html = renderMarkup(active, 'full', 'https://example.org')
  expect(html).toContain('3,048 m')
  expect(html).toContain('161 km/h')
  expect(html).toContain('Last known data 28m ago')
  expect(buildFlightDisplayData({ ...flight, status: 'Approaching' }).airportInfo).toEqual(['Gate 41'])
  expect(buildFlightDisplayData({ ...flight, status: 'Arrived' })).toMatchObject({
    status: 'Arrived',
    progressPct: 100,
    airportInfo: ['Baggage 6', 'Gate 41'],
  })
})
it('prefers current operations and coalesces concurrent requests', async () => {
  const c = client()
  fetchMock.mockResolvedValueOnce(
    Response.json([flight, { ...flight, status: 'EnRoute', lastUpdatedUtc: '2026-05-01 15:00Z' }])
  )
  const read = () => c.getFlightCached('number', 'UA123')
  const [a, b] = await Promise.all([read(), read()])
  expect(a.data?.status).toBe('EnRoute')
  expect(b).toEqual(a)
  expect(await read()).toEqual(a)
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(record.mock.calls.flat()).toEqual(['miss', 'request', 'hit'])
})
it('chooses the next departure before a recently updated completed leg', async () => {
  fetchMock.mockResolvedValueOnce(
    Response.json([{ ...flight, status: 'Arrived', lastUpdatedUtc: '2026-05-01 15:59Z' }, flight])
  )
  expect((await client().getFlight('reg', 'N12345'))?.status).toBe('Expected')
})
it('limits stale fallback to one hour after expiration', async () => {
  const c = client()
  fetchMock.mockResolvedValueOnce(Response.json([flight])).mockRejectedValue(new Error('offline'))
  const read = () => c.getFlightCached('number', 'UA123')
  await read()
  vi.advanceTimersByTime(16 * minute)
  expect((await read()).stale).toBe(true)
  vi.advanceTimersByTime(90 * minute)
  await expect(read()).rejects.toThrow('offline')
  expect(record).toHaveBeenCalledWith('failure')
})
it('caches negative results but never serves stale misses', async () => {
  const c = client()
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 })).mockRejectedValue(new Error('offline'))
  const read = () => c.getFlightCached('number', 'UA123')
  await read()
  expect((await read()).data).toBeNull()
  expect(record).toHaveBeenCalledWith('negative')
  vi.advanceTimersByTime(56 * minute)
  await expect(read()).rejects.toThrow('offline')
})
it('spaces distinct direct calls and counts uncertain results', async () => {
  fetchMock.mockImplementation(async () => Response.json([{ ...flight, status: 'CanceledUncertain' }]))
  const c = client()
  const pending = Promise.all(['UA1', 'UA2'].map((n) => c.getFlightCached('number', n)))
  await vi.advanceTimersByTimeAsync(219)
  expect(fetchMock).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1)
  await pending
  expect(fetchMock).toHaveBeenCalledTimes(2)
  expect(record).toHaveBeenCalledWith('uncertain')
})
it('deduplicates targets, gives active flights two turns and honors pins', () => {
  const list = targetsFor('UA 1,ua1,DL2', 'N12')
  const r = new Rotation()
  const pick = () => r.pick('u', list, { rotation: 'active' }, (key) => key === 'number:UA1').id
  expect(Array.from({ length: 6 }, pick)).toEqual(['UA1', 'DL2', 'N12', 'UA1', 'UA1', 'DL2'])
  expect(r.pick('u', list, { rotation: 'pin', pinned: 'number:DL2' }, () => false).id).toBe('DL2')
  vi.advanceTimersByTime(86400001)
  r.prune()
  expect(pick()).toBe('UA1')
})

it('rotates evenly by default and resets after edits', () => {
  const list = targetsFor('UA1,DL2', 'N12')
  const r = new Rotation()
  const pick = () => r.pick('u', list, {}, () => true).id
  expect(Array.from({ length: 4 }, pick)).toEqual(['UA1', 'DL2', 'N12', 'UA1'])
  list.reverse()
  expect(pick()).toBe('N12')
})

it.each(['Boarding', 'CheckIn', 'GateClosed', 'Delayed'] as const)('keeps overdue %s flights on the ground', (status) => {
  vi.advanceTimersByTime(65 * minute)
  const data = buildFlightDisplayData({ ...flight, status })
  expect(data.progressPct).toBe(0)
  const html = renderMarkup(data, 'full', 'https://example.org')
  expect(html).toContain('Gate B&lt;2')
  expect(html).not.toMatch(/ARRIVING IN|DEPARTS IN|arc-pct/)
})
it('bases the preflight verdict on departure and the airborne verdict on arrival', () => {
  const arrival = { ...flight.arrival, revisedTime: flight.arrival.scheduledTime }
  expect(buildFlightDisplayData({ ...flight, arrival }).delayString).toBe('Delayed')
  expect(buildFlightDisplayData({ ...flight, arrival, status: 'EnRoute' }).delayString).toBe('On time')
})
it('shows a countdown only while waiting to depart or in flight', () => {
  const render = (status: AeroFlightContract['status']) =>
    renderMarkup(buildFlightDisplayData({ ...flight, location: undefined, status }), 'full', 'https://example.org')
  expect(render('Expected')).toContain('DEPARTS IN')
  expect(render('Unknown')).not.toMatch(/ARRIVING IN|DEPARTS IN/)
  // Past the departure time
  vi.advanceTimersByTime(65 * minute)
  for (const status of ['Expected', 'Unknown'] as const) expect(render(status)).not.toMatch(/ARRIVING IN|DEPARTS IN/)
  expect(render('EnRoute')).toContain('ARRIVING IN')
})
it('keeps a positive countdown for the final seconds before departure', () => {
  vi.advanceTimersByTime(50 * minute - 10000)
  const data = buildFlightDisplayData(flight)
  expect(data.minsToDeparture).toBe(1)
  expect(renderMarkup(data, 'full', 'https://example.org')).toContain('DEPARTS IN')
})
it('shows the tracked registration with the airline flight on every size without placeholder aircraft', () => {
  const data = { ...buildFlightDisplayData(flight), byTail: true, trackedTail: 'N12345' }
  for (const variant of ['full', 'half_horizontal', 'half_vertical', 'quadrant'] as const) {
    const html = renderMarkup(data, variant, 'https://example.org')
    expect(html).toContain('Tail N12345')
    expect(html).toContain('UA123')
    expect(html).not.toContain('>--<')
  }
})

it('distinguishes an elapsed ETA from a confirmed landing', () => {
  vi.setSystemTime(new Date('2026-05-02T06:00Z'))
  const data = buildFlightDisplayData({ ...flight, status: 'EnRoute' })
  expect(data.status).toBe('Likely Arrived')
  const html = renderMarkup(data, 'full', 'https://example.org')
  expect(html).toContain('LAST ETA')
  expect(html).not.toMatch(/>ARRIVED<|Baggage 6/)
})

it('labels schedule-only progress across all layouts without implying a confirmed takeoff', () => {
  vi.setSystemTime(new Date('2026-05-01T22:55Z'))
  const data = buildFlightDisplayData({ ...flight, location: undefined })
  expect(data).toMatchObject({ status: 'Status Unconfirmed', estimatedProgress: true, progressPct: 50 })
  for (const variant of ['full', 'half_horizontal', 'half_vertical', 'quadrant'] as const) {
    const html = renderMarkup(data, variant, 'https://example.org')
    expect(html).not.toMatch(/Scheduled|>50%</)
    expect(html).toContain('>~50%</')
  }
  const confirmed = buildFlightDisplayData({ ...flight, location: undefined, status: 'EnRoute' })
  expect(confirmed).toMatchObject({ status: 'In Flight', estimatedProgress: true, progressPct: 50 })
})

it('keeps recent airborne positions ahead of a stale ETA and an upcoming leg', async () => {
  vi.setSystemTime(new Date('2026-05-02T06:00Z'))
  const current = {
    ...flight,
    status: 'EnRoute' as const,
    location: { lat: 0, lon: 8, altitude: { feet: 35000 }, reportedAtUtc: '2026-05-02 05:58Z' },
    departure: { ...flight.departure, airport: { name: 'Origin', location: { lat: 0, lon: 0 } } },
    arrival: { ...flight.arrival, airport: { name: 'Destination', location: { lat: 0, lon: 10 } } },
  }
  const next = {
    ...flight,
    departure: { airport: { name: 'Next' }, scheduledTime: { utc: '2026-05-02 07:00Z' } },
    arrival: { airport: { name: 'Destination' } },
  }
  fetchMock.mockResolvedValueOnce(Response.json([next, current]))
  const chosen = await client().getFlight('reg', 'N12345')
  expect(chosen?.status).toBe('EnRoute')
  const data = buildFlightDisplayData(current)
  expect(data).toMatchObject({ status: 'Cruising', estimatedProgress: false, progressPct: 80, airportInfo: [] })
  expect(renderMarkup(data, 'full', 'https://example.org')).not.toContain('>Soon<')
  expect(data.route).toMatchObject({ from: { lon: 0 }, to: { lon: 10 }, plane: { lat: 0, lon: 8 } })
  expect(renderMarkup(data, 'full', 'https://example.org')).toContain('>80%</text>')
  expect(buildFlightDisplayData({ ...current, status: 'Arrived' }).status).toBe('Arrived')
  expect(buildFlightDisplayData({ ...current, status: 'Canceled' }).status).toBe('Canceled')
})

it.each([undefined, 'invalid', '2026-05-02 05:49Z', '2026-05-02 06:05Z'])(
  'ignores untrustworthy position time %s after ETA',
  (reportedAtUtc) => {
    vi.setSystemTime(new Date('2026-05-02T06:00Z'))
    const data = buildFlightDisplayData({
      ...flight,
      status: 'EnRoute',
      lastUpdatedUtc: new Date().toISOString(),
      location: { lat: 1, lon: 1, altitude: { feet: 35000 }, reportedAtUtc },
    })
    expect(data.status).toBe('Likely Arrived')
  }
)

// AeroDataBox sends both forms. Without the Z, Date would use the server timezone.
it.each(['2026-05-02 05:54', '2026-05-02 05:54Z'])('reads position time %s as UTC on a New York server', (reportedAtUtc) => {
  vi.stubEnv('TZ', 'America/New_York')
  try {
    expect(new Date().getTimezoneOffset()).toBe(240)
    vi.setSystemTime(new Date('2026-05-02T06:00Z'))
    const data = buildFlightDisplayData({
      ...flight,
      status: 'EnRoute',
      location: { lat: 1, lon: 1, altitude: { feet: 35000 }, reportedAtUtc },
    })
    expect(data).toMatchObject({ status: 'Cruising', altitudeFt: '35,000', lastUpdated: '6m ago' })
  } finally {
    vi.unstubAllEnvs()
  }
})

it('names the failed lookup in the log', async () => {
  const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
  try {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 451 })).mockRejectedValueOnce(new Error('offline'))
    await expect(client().getFlight('callsign', 'ABC123')).rejects.toThrow('451')
    expect(warn).toHaveBeenLastCalledWith(expect.stringContaining('failed for callsign ABC123: 451'))
    await expect(client().getFlight('reg', 'N12345')).rejects.toThrow('offline')
    expect(warn).toHaveBeenLastCalledWith(expect.stringContaining('failed for reg N12345: Error: offline'))
  } finally {
    warn.mockRestore()
  }
})

it('never serves earlier data as stale after a 451', async () => {
  const c = client()
  const read = () => c.getFlightCached('number', 'UA123')
  fetchMock.mockResolvedValueOnce(Response.json([flight])).mockResolvedValueOnce(new Response(null, { status: 451 }))
  await read()
  vi.advanceTimersByTime(16 * minute)
  await expect(read()).rejects.toThrow('451')
  c.prune()
  await expect(read()).rejects.toThrow('restricted')
  expect(fetchMock).toHaveBeenCalledTimes(2)
})

it('keeps the arrival gate when a flight is past its ETA but has not landed', () => {
  vi.setSystemTime(new Date('2026-05-02T05:10Z'))
  const data = buildFlightDisplayData({ ...flight, location: undefined, status: 'EnRoute' })
  expect(data).toMatchObject({ minsRemaining: -10, airportInfo: ['Gate 41'] })
  expect(renderMarkup(data, 'full', 'https://example.org')).toMatch(/>ARRIVING<.*>Soon<.*Gate 41/s)
})
