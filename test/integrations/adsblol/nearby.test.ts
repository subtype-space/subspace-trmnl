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
const { AdsbClient, nearbyPlane } = await import('../../../src/integrations/adsblol/adsbClient.js')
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
const respond = async (url: string, _init?: RequestInit) =>
  url.includes('adsb.lol') ? Response.json({ ac: aircraft }) : Response.json(flights)
const fetchMock = vi.fn(respond)
const aeroCalls = () => fetchMock.mock.calls.filter(([url]) => !url.includes('adsb.lol')).map(([url]) => url)

// The controller holds its clients at module level, so load a fresh one per test to start with empty caches.
let markup: (uuid?: string) => Promise<string>
beforeEach(async () => {
  aircraft = [plane]
  flights = [flight]
  fetchMock.mockReset().mockImplementation(respond)
  vi.stubGlobal('fetch', fetchMock)
  vi.resetModules()
  const fresh = await import('../../../src/utils/dbConnector.js')
  fresh.initTrmnlDB()
  await fresh.upsertFlightSettings({
    user_uuid: 'u',
    preferences: { nearby: true, twelveHour: true, location: { lat: 40, lon: -80 } },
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
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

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
  expect((await client.nearest(40, -80)).map((p) => p.callsign)).toEqual(['UAL12', 'FAR1'])
  await client.nearest(40, -80)
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(fetchMock.mock.calls[0][1]?.headers).toEqual({ 'x-api-key': 'adsb-key' })
})

it('stops calling adsb.lol until Retry-After passes', async () => {
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'retry-after': '120' } }))
  const client = new AdsbClient('')
  await expect(client.nearest(40, -80)).rejects.toThrow('429')
  await expect(client.nearest(40, -80)).rejects.toThrow('quota')
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

it('shows flight details with the observed position, even when the schedule lags', async () => {
  flights = [{ ...flight, status: 'Expected' }]
  const html = await markup()
  expect(aeroCalls()).toEqual([expect.stringContaining('/flights/callsign/UAL12?')])
  for (const text of ['EWR', 'DEN', 'Cruising', '35,000 ft', '>SPOTTED<', '>6 mi NW<', '>Seen ']) expect(html).toContain(text)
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
  expect(unmatched).toContain('>You</text>')
  expect(unmatched).not.toMatch(/---|NaN/)
})

it('does not look up a callsign that is the tail number', async () => {
  aircraft = [{ ...plane, flight: 'CFABC', r: 'C-FABC', alt_baro: 4000, gs: 120 }]
  const html = await markup()
  expect(aeroCalls()).toEqual([])
  expect(html).toContain('In Flight')
  expect(html).not.toContain('Climbing')
})

it('treats the daily cap as a failure: message alone, next saved flight otherwise', async () => {
  const { recordFlightUsage } = await import('../../../src/utils/dbConnector.js')
  // The cap resets at 00:00 UTC and each turn takes 6 hours, so start at midnight
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-05-01T00:00Z') })
  recordFlightUsage('nearby')
  recordFlightUsage('nearby')
  expect(await markup()).toContain('Flights overhead temporarily unavailable')
  expect(aeroCalls()).toEqual([])
  await save({ flight_numbers: 'UA1,UA2' })
  expect(await turns(3)).toEqual(['UA1', 'UA2', 'UA1'])
  expect(await turns(2)).toContain('nearby')
})

it('separates an empty sky from an outage', async () => {
  aircraft = []
  expect(await markup()).toContain('No flights overhead')
})

async function save(settings: object) {
  const { upsertFlightSettings } = await import('../../../src/utils/dbConnector.js')
  await upsertFlightSettings({ user_uuid: 'u', ...settings })
}
// 'nearby', or the saved flight that was looked up
async function turns(count: number) {
  const seen: string[] = []
  for (let i = 0; i < count; i++) {
    fetchMock.mockClear()
    vi.setSystemTime(Date.now() + 6 * 3600_000) // expire caches so each turn shows up as a request
    const html = await markup()
    seen.push(html.includes('Seen') ? 'nearby' : (aeroCalls()[0]?.match(/number\/(\w+)/)?.[1] ?? 'none'))
  }
  return seen
}

it('takes one turn in the rotation after the saved flights', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  await save({ flight_numbers: 'UA1,UA2' })
  expect(await turns(6)).toEqual(['UA1', 'UA2', 'nearby', 'UA1', 'UA2', 'nearby'])
})

it('is not dropped with 20 saved flights', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  await save({ flight_numbers: Array.from({ length: 20 }, (_, i) => `UA${i + 1}`).join(',') })
  expect((await turns(21)).at(-1)).toBe('nearby')
})

it('takes turns with a pinned flight', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  await save({
    flight_numbers: 'UA1,UA2',
    preferences: { rotation: 'pin', pinned: 'number:UA2', nearby: true, location: { lat: 40, lon: -80 } },
  })
  expect(await turns(4)).toEqual(['UA2', 'nearby', 'UA2', 'nearby'])
})

it('gives its turn to a saved flight when nothing is overhead or adsb.lol is down', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  await save({ flight_numbers: 'UA1,UA2' })
  aircraft = []
  expect(await turns(4)).toEqual(['UA1', 'UA2', 'UA1', 'UA2'])
  aircraft = [plane]
  fetchMock.mockImplementation(async (url) =>
    url.includes('adsb.lol') ? new Response(null, { status: 500 }) : Response.json(flights)
  )
  expect(await turns(4)).not.toContain('nearby')
})

it('keeps picking until it reaches a saved flight when the overhead turn repeats', async () => {
  await save({ flight_numbers: 'UA1' })
  aircraft = []
  const { NEARBY, Rotation, targetsFor } = await import('../../../src/integrations/aerodatabox/rotation.js')
  const pick = vi.spyOn(Rotation.prototype, 'pick')
  pick.mockReturnValueOnce(NEARBY).mockReturnValueOnce(NEARBY).mockReturnValueOnce(targetsFor('UA1', '')[0])
  await markup()
  expect(aeroCalls()).toEqual([expect.stringContaining('/flights/number/UA1?')])
})

// Both APIs can run out of quota. `status` is what each host answers.
const limit = (status: { adsb: number; aero: number }) =>
  fetchMock.mockImplementation(async (url) => {
    const code = url.includes('adsb.lol') ? status.adsb : status.aero
    return code === 200 ? respond(url) : new Response(null, { status: code, headers: { 'retry-after': '36000' } })
  })

it('adsb.lol quota used up: shows saved flights, and recovers after Retry-After', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  await save({ flight_numbers: 'UA1,UA2' })
  limit({ adsb: 429, aero: 200 })
  expect(await turns(5)).toEqual(['UA1', 'UA2', 'UA1', 'UA2', 'UA1'])
  limit({ adsb: 200, aero: 200 })
  vi.setSystemTime(Date.now() + 36000_000)
  expect(await turns(3)).toContain('nearby')
})

it('adsb.lol quota used up with a pinned flight: shows the pinned flight every time', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  await save({
    flight_numbers: 'UA1,UA2',
    preferences: { rotation: 'pin', pinned: 'number:UA2', nearby: true, location: { lat: 40, lon: -80 } },
  })
  limit({ adsb: 429, aero: 200 })
  expect(await turns(4)).toEqual(['UA2', 'UA2', 'UA2', 'UA2'])
})

it.each([429, 500])('adsb.lol answers %s with only the overhead option: shows a message', async (adsb) => {
  limit({ adsb, aero: 200 })
  expect(await markup()).toContain('Flights overhead temporarily unavailable')
  expect(await markup()).toContain('Flights overhead temporarily unavailable')
  expect(aeroCalls()).toEqual([])
})

it('AeroDataBox quota used up: never shows adsb.lol data alone', async () => {
  limit({ adsb: 200, aero: 429 })
  expect(await markup()).toContain('Flights overhead temporarily unavailable')
  await save({ flight_numbers: 'UA1' })
  for (const html of [await markup(), await markup()]) expect(html).toContain('Data unavailable')
})

it('both quotas used up: shows a clear state, with or without saved flights', async () => {
  limit({ adsb: 429, aero: 429 })
  expect(await markup()).toContain('Flights overhead temporarily unavailable')
  await save({ flight_numbers: 'UA1' })
  for (const html of [await markup(), await markup()]) expect(html).toContain('Data unavailable')
})

it('labels distance, direction and local time', () => {
  const p = { distanceNm: 10, bearing: 350, seenAt: Date.parse('2026-05-01T20:32Z') } as Parameters<typeof nearbyPlane>[0]
  const home = { lat: 40, lon: -80 }
  expect(nearbyPlane(p, home, { twelveHour: true }, 'America/New_York')).toMatchObject({
    where: '12 mi N',
    seen: 'Seen 4:32 PM',
  })
  const close = nearbyPlane({ ...p, distanceNm: 0.2 }, home, { metric: true }, 'America/New_York')
  expect(close).toMatchObject({ where: '<1 km N', seen: 'Seen 16:32' })
  expect(nearbyPlane(p, home, {}, 'Not/AZone').seen).toBeUndefined()
})

it('validates, rounds and keeps the location', async () => {
  const post = async (body: object) => {
    const res = { status: vi.fn().mockReturnThis(), type: vi.fn().mockReturnThis(), send: vi.fn(), redirect: vi.fn() }
    await flightManagePostController({ body: { uuid: 's', ...body } } as Request, res as unknown as ExpressResponse, vi.fn())
    return res
  }
  for (const location of [undefined, '', '91, 0', '0, 181', 'Paris']) {
    const res = await post({ nearby: '1', location })
    expect(res.status).toHaveBeenCalledWith(400)
    expect(res.redirect).not.toHaveBeenCalled()
  }
  await post({ nearby: '1', location: '38.94567,-77.4567' })
  const saved = async () => (await db.getFlightSettingsByUuid('s'))?.preferences
  expect(await saved()).toMatchObject({ nearby: true, location: { lat: 38.95, lon: -77.46 } })
  expect((await post({ location: 'Paris' })).status).toHaveBeenCalledWith(400)
  await post({ flightNumbers: 'UA1', location: '38.95, -77.46' })
  expect(await saved()).toMatchObject({ nearby: false, location: { lat: 38.95, lon: -77.46 } })
  await post({ nearby: '1', location: '38.95, -77.46', flightNumbers: 'UA1', rotation: 'pin', pinned: 'nearby' })
  expect(await saved()).toMatchObject({ rotation: 'pin', pinned: 'number:UA1' })
  const res = { type: vi.fn().mockReturnThis(), send: vi.fn() }
  await flightManageGetController({ query: { uuid: 's' } } as unknown as Request, res as unknown as ExpressResponse, vi.fn())
  expect(res.send.mock.calls[0][0]).toContain('value="38.95, -77.46"')
  await post({ location: '' })
  expect((await saved())?.location).toBeUndefined()
})

// Two airline planes, closest first. `answer` replies to each AeroDataBox lookup by callsign or flight number.
const second = { ...plane, flight: 'DAL34', r: 'N2DL', dst: 8 }
const answerAero = (answer: (id: string) => Response | Promise<Response>) => {
  aircraft = [plane, second]
  fetchMock.mockImplementation(async (url) =>
    url.includes('adsb.lol') ? respond(url) : answer(url.match(/flights\/\w+\/(\w+)/)![1])
  )
}
const refusal = () => new Response(null, { status: 451 })
const lookedUp = () => aeroCalls().map((url) => url.match(/flights\/\w+\/(\w+)/)![1])

it('451 on the closest plane: shows the next one, and skips the refused callsign for 24 hours', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-05-01T00:00Z') })
  answerAero((id) => (id === 'UAL12' ? refusal() : Response.json([{ ...flight, number: 'UA 34' }])))
  const html = await markup()
  expect(html).toContain('UA 34')
  expect(html).not.toContain('UAL12')
  expect(lookedUp()).toEqual(['UAL12', 'DAL34'])

  // The daily cap (2 lookups here) is used up, so this comes from the cache
  expect(await markup()).toContain('UA 34')
  expect(lookedUp()).toEqual(['UAL12', 'DAL34'])

  vi.setSystemTime(Date.parse('2026-05-01T23:59Z'))
  await markup()
  expect(lookedUp().filter((id) => id === 'UAL12')).toHaveLength(1)
  vi.setSystemTime(Date.parse('2026-05-02T00:01Z'))
  await markup()
  expect(lookedUp().filter((id) => id === 'UAL12')).toHaveLength(2)
})

it('a remembered refusal does not use the extra lookup', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-05-01T12:00Z') })
  answerAero((id) => (id === 'GOOD1' ? Response.json([{ ...flight, number: 'UA 77' }]) : refusal()))
  await markup()
  expect(lookedUp()).toEqual(['UAL12', 'DAL34'])
  // Next day, so the cap is reset. Both refusals are remembered and a new one comes before the good plane.
  vi.setSystemTime(Date.parse('2026-05-02T06:00Z'))
  aircraft = [plane, second, { ...second, flight: 'NEW1', dst: 9 }, { ...second, flight: 'GOOD1', dst: 10 }]
  expect(await markup()).toContain('UA 77')
  expect(lookedUp()).toEqual(['UAL12', 'DAL34', 'NEW1', 'GOOD1'])
})

it('two 451s: stops there, and gives the turn to a saved flight when there is one', async () => {
  answerAero((id) => (id === 'UA1' ? Response.json(flights) : refusal()))
  aircraft.push({ ...second, flight: 'JBU56', dst: 9 })
  const html = await markup()
  expect(html).toContain('No flight available')
  expect(html).not.toMatch(/UAL12|DAL34|JBU56/)
  expect(lookedUp()).toEqual(['UAL12', 'DAL34'])
  await save({ flight_numbers: 'UA1' })
  for (const html of [await markup(), await markup()]) expect(html).toContain('UA 12')
})

it('451, then the daily cap: no second lookup and no refused plane', async () => {
  const { recordFlightUsage } = await import('../../../src/utils/dbConnector.js')
  recordFlightUsage('nearby')
  answerAero(refusal)
  const html = await markup()
  expect(html).toContain('No flight available')
  expect(html).not.toMatch(/UAL12|DAL34/)
  expect(lookedUp()).toEqual(['UAL12'])
})

it('a slow route lookup shows the plane without a route, and is tried again on the next refresh', async () => {
  let slow = true
  answerAero(() => {
    if (slow) throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    return Response.json(flights)
  })
  const html = await markup()
  expect(html).toContain('UAL12')
  expect(html).toContain('35,000 ft')
  expect(html).not.toContain('EWR')
  slow = false
  expect(await markup()).toContain('EWR')
  expect(lookedUp()).toEqual(['UAL12', 'UAL12'])
})

it('saved flight refused with 451: says so and does not look it up again', async () => {
  await save({ flight_numbers: 'UA1', preferences: {} })
  answerAero(refusal)
  for (const html of [await markup(), await markup()]) expect(html).toContain('Flight data restricted')
  expect(lookedUp()).toEqual(['UA1'])
})
