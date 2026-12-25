import type { Request, Response as ExpressResponse } from 'express'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

Object.assign(process.env, {
  TRMNL_DB_PATH: ':memory:',
  PUBLIC_BASE_URL: 'https://example.org',
  TRMNL_CLIENT_ID: 'test',
  TRMNL_CLIENT_SECRET: 'test',
  AERODATABOX_API_KEY: 'test',
  AERODATABOX_NEARBY_DAILY_UNITS: '4',
  ADSBLOL_API_KEY: 'adsb-key',
})
const db = await import('../../../src/utils/dbConnector.js')
const { AdsbClient, nearbyLabel } = await import('../../../src/integrations/adsblol/adsbClient.js')
const { flightManagePostController, flightManageGetController } =
  await import('../../../src/v1/controllers/flights/flightManageController.js')
db.initTrmnlDB()

const plane = {
  flight: 'UAL12   ',
  r: 'N1UA',
  t: 'B738',
  lat: 40,
  lon: -80,
  alt_baro: 35000,
  gs: 450,
  track: 270,
  dst: 5,
  dir: 315,
  seen_pos: 1,
}
const airport = (iata: string, lon: number) => ({ airport: { name: iata, iata, location: { lat: 40, lon } } })
const flight = {
  number: 'UA 12',
  status: 'EnRoute',
  codeshareStatus: 'IsOperator',
  isCargo: false,
  departure: airport('EWR', -74),
  arrival: airport('DEN', -104),
  aircraft: { reg: 'N1UA', model: 'Boeing 737' },
  airline: { iata: 'UA', icao: 'UAL' },
}
let aircraft: object[]
let flights: object[]
const fetchMock = vi.fn(async (url: string, _init?: RequestInit) =>
  url.includes('adsb.lol') ? Response.json({ ac: aircraft }) : Response.json(flights)
)
const aeroCalls = () => fetchMock.mock.calls.filter(([url]) => !url.includes('adsb.lol')).map(([url]) => url)

// The controller holds its clients at module level, so load a fresh one per test to start with empty caches.
let markup: (uuid?: string) => Promise<string>
beforeEach(async () => {
  aircraft = [plane]
  flights = [flight]
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
  vi.resetModules()
  const fresh = await import('../../../src/utils/dbConnector.js')
  fresh.initTrmnlDB()
  await fresh.upsertFlightSettings({
    user_uuid: 'u',
    preferences: { rotation: 'nearby', twelveHour: true, location: { lat: 40, lon: -80 } },
  })
  const { flightMarkupController } = await import('../../../src/v1/controllers/flights/flightMarkupController.js')
  markup = async () => {
    const res = { json: vi.fn(), status: vi.fn().mockReturnThis() }
    const req = {
      trmnl: { tokenHash: 't' },
      body: { user_uuid: 'u', trmnl: { user: { time_zone_iana: 'America/New_York' } } },
    }
    await flightMarkupController(req as unknown as Request, res as unknown as ExpressResponse, vi.fn())
    return res.json.mock.calls[0][0].markup
  }
})
afterEach(() => vi.unstubAllGlobals())

it('picks the closest airborne plane and skips parked, slow, low, stale and unnamed aircraft', async () => {
  aircraft = [
    { ...plane, flight: 'GROUND', alt_baro: 'ground', dst: 0.1 },
    { ...plane, flight: 'TAXI', gs: 12, dst: 0.2 },
    { ...plane, flight: 'LOW', alt_baro: 100, dst: 0.3 },
    { ...plane, flight: 'STALE', seen_pos: 90, dst: 0.4 },
    { ...plane, flight: '  ', dst: 0.5 },
    { ...plane, flight: 'FAR1', dst: 9 },
    plane,
  ]
  const client = new AdsbClient('adsb-key')
  expect((await client.closest(40, -80))?.callsign).toBe('UAL12')
  await client.closest(40, -80)
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(fetchMock.mock.calls[0][1]?.headers).toEqual({ 'x-api-key': 'adsb-key' })
})

it('stops calling adsb.lol until Retry-After passes', async () => {
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'retry-after': '120' } }))
  const client = new AdsbClient('')
  await expect(client.closest(40, -80)).rejects.toThrow('429')
  await expect(client.closest(40, -80)).rejects.toThrow('quota')
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

it('shows flight details with the observed position, even when the schedule lags', async () => {
  flights = [{ ...flight, status: 'Expected' }]
  const html = await markup()
  expect(aeroCalls()).toEqual([expect.stringContaining('/flights/callsign/UAL12?')])
  for (const text of ['EWR', 'DEN', 'Cruising', '35,000 ft', '6 mi NW · Seen']) expect(html).toContain(text)
})

it('chooses the leg this plane is flying, and allows cargo', async () => {
  flights = [
    { ...flight, number: 'UA 99', aircraft: { reg: 'N2UA' } },
    { ...flight, number: 'XX 12', codeshareStatus: 'IsCodeshared' },
    { ...flight, number: 'UA 12R', departure: flight.arrival, arrival: flight.departure },
    { ...flight, isCargo: true },
  ]
  expect(await markup()).toContain('<span class="flight-number">UA 12</span>')
})

it('shows a card without a route when nothing matches, and never looks up a tail callsign', async () => {
  flights = []
  const unmatched = await markup()
  expect(unmatched).toContain('UAL12')
  expect(unmatched).toContain('35,000 ft')
  expect(unmatched).not.toMatch(/<svg|---/)
})

it('does not look up a callsign that is the tail number', async () => {
  aircraft = [{ ...plane, flight: 'CFABC', r: 'C-FABC', alt_baro: 4000, gs: 120 }]
  const html = await markup()
  expect(aeroCalls()).toEqual([])
  expect(html).toContain('In Flight')
  expect(html).not.toContain('Climbing')
})

it('stops lookups at the daily cap and falls back to the basic card', async () => {
  const { recordFlightUsage } = await import('../../../src/utils/dbConnector.js')
  recordFlightUsage('nearby')
  recordFlightUsage('nearby')
  const html = await markup()
  expect(aeroCalls()).toEqual([])
  expect(html).toContain('UAL12')
})

it('separates an empty sky from an outage', async () => {
  aircraft = []
  expect(await markup()).toContain('No flights overhead')
})

it('shows a saved flight when adsb.lol is down, or an outage message without one', async () => {
  const down = () => fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 }))
  down()
  expect(await markup()).toContain('Temporarily unavailable')
  expect(aeroCalls()).toEqual([])

  const { upsertFlightSettings } = await import('../../../src/utils/dbConnector.js')
  await upsertFlightSettings({ user_uuid: 'u', flight_numbers: 'UA12' })
  down()
  const html = await markup()
  expect(aeroCalls()).toEqual([expect.stringContaining('/flights/number/UA12?')])
  expect(html).toContain('EWR')
  expect(html).not.toContain('Seen')
})

it('labels distance, direction and local time', () => {
  const p = { distanceNm: 10, bearing: 350, seenAt: Date.parse('2026-05-01T20:32Z') } as Parameters<typeof nearbyLabel>[0]
  expect(nearbyLabel(p, { twelveHour: true }, 'America/New_York')).toBe('12 mi N · Seen 4:32 PM')
  expect(nearbyLabel({ ...p, distanceNm: 0.2 }, { metric: true }, 'America/New_York')).toBe('<1 km N · Seen 16:32')
  expect(nearbyLabel(p, {}, 'Not/AZone')).toBe('12 mi N')
})

it('validates, rounds and keeps the location', async () => {
  const post = async (body: object) => {
    const res = { status: vi.fn().mockReturnThis(), type: vi.fn().mockReturnThis(), send: vi.fn(), redirect: vi.fn() }
    await flightManagePostController({ body: { uuid: 's', ...body } } as Request, res as unknown as ExpressResponse, vi.fn())
    return res
  }
  for (const location of [undefined, '', '91, 0', '0, 181', 'Paris']) {
    const res = await post({ rotation: 'nearby', location })
    expect(res.status).toHaveBeenCalledWith(400)
    expect(res.redirect).not.toHaveBeenCalled()
  }
  await post({ rotation: 'nearby', location: '38.94567,-77.4567' })
  const saved = async () => (await db.getFlightSettingsByUuid('s'))?.preferences
  expect(await saved()).toMatchObject({ rotation: 'nearby', location: { lat: 38.95, lon: -77.46 } })
  await post({ rotation: 'all', flightNumbers: 'UA1' })
  expect(await saved()).toMatchObject({ rotation: 'all', location: { lat: 38.95, lon: -77.46 } })
  const res = { type: vi.fn().mockReturnThis(), send: vi.fn() }
  await flightManageGetController({ query: { uuid: 's' } } as unknown as Request, res as unknown as ExpressResponse, vi.fn())
  expect(res.send.mock.calls[0][0]).toContain('value="38.95, -77.46"')
})
