import { readFileSync } from 'fs'
import type { Request, Response } from 'express'
import { expect, it, vi } from 'vitest'
import { coffeeController } from '../src/v1/controllers/coffee/coffeeController.js'
import { renderMarkup as renderCoffee } from '../src/integrations/coffee/renderer.js'
import { COFFEE_RECIPES } from '../src/types/coffee/types.js'

Object.assign(process.env, {
  TRMNL_DB_PATH: ':memory:',
  PUBLIC_BASE_URL: 'https://example.org',
  TRMNL_CLIENT_ID: 'test',
  TRMNL_CLIENT_SECRET: 'test',
  WMATA_PRIMARY_KEY: 'test',
  AERODATABOX_API_KEY: 'test',
  AERODATABOX_MONTHLY_UNITS: '1',
})
const db = await import('../src/utils/dbConnector.js')
const { logger } = await import('../src/utils/logger.js')
const { classifyEntry, flightManageGetController, flightManagePostController } =
  await import('../src/v1/controllers/flights/flightManageController.js')
const { flightMarkupController } = await import('../src/v1/controllers/flights/flightMarkupController.js')
const { trmnlMarkupController } = await import('../src/v1/controllers/metro/trmnlMarkupController.js')
const { WmataClient } = await import('../src/integrations/wmata/wmataClient.js')
db.initTrmnlDB()

function response() {
  return {
    json: vi.fn(),
    status: vi.fn().mockReturnThis(),
    redirect: vi.fn(),
    type: vi.fn().mockReturnThis(),
    send: vi.fn(),
  } as unknown as Response
}
const markupRequest = { trmnl: { tokenHash: 'fixture' }, body: { user_uuid: 'test' } } as unknown as Request
it('keeps quota warnings in server logs and renders only the pinned target', async () => {
  const res = response()
  const warning = vi.spyOn(logger, 'warn').mockImplementation(() => {})
  const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', fetchMock)
  try {
    await flightManagePostController(
      {
        body: {
          uuid: 'test',
          flightNumbers: 'UA123, ua 123',
          tailNumbers: 'N123',
          rotation: 'pin',
          pinned: 'reg:N123',
          clock: '12',
          units: 'metric',
        },
      } as Request,
      res,
      vi.fn()
    )
    expect(await db.getFlightSettingsByUuid('test')).toMatchObject({
      flight_numbers: 'UA123',
      preferences: { metric: true, twelveHour: true, pinned: 'reg:N123' },
    })
    await flightMarkupController(markupRequest, res, vi.fn())
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toContain('/reg/N123?')
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('projected usage'))
    await flightManageGetController({ query: { uuid: 'test' } } as unknown as Request, res, vi.fn())
    expect(res.send).toHaveBeenCalledWith(expect.stringContaining('value="metric" selected'))
    expect(JSON.stringify([vi.mocked(res.json).mock.calls, vi.mocked(res.send).mock.calls])).not.toMatch(
      /quota|projected usage|monthly units|flight_usage/i
    )
  } finally {
    warning.mockRestore()
    vi.unstubAllGlobals()
  }
})
it('renders Metro incident data in all sizes without contacting WMATA', async () => {
  const incidents = vi.spyOn(WmataClient.prototype, 'getIncidentsCached').mockResolvedValue([])
  try {
    const res = response()
    await trmnlMarkupController(markupRequest, res, vi.fn())
    const data = vi.mocked(res.json).mock.calls[0][0]
    for (const key of ['markup', 'markup_half_horizontal', 'markup_half_vertical', 'markup_quadrant'])
      expect(data[key]).toContain('FINE')
    expect(data.markup).toContain('No active delays')
  } finally {
    incidents.mockRestore()
  }
})
it('returns the recipe volume, renders its name and rejects unknown coffee', () => {
  const res = response()
  coffeeController({ query: { name: 'Affogato' } } as unknown as Request, res)
  expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ name: 'Affogato', total_ml: 120 }))
  expect(renderCoffee(COFFEE_RECIPES[0], 'full')).toContain('Affogato')
  coffeeController({ query: { name: 'xyzzy' } } as unknown as Request, res)
  expect(res.status).toHaveBeenCalledWith(404)
})

it('updates the plugin setting ID on reinstall without clearing the flight list or preferences', async () => {
  const { flightInstallSuccessController } = await import('../src/v1/controllers/flights/flightInstallSuccessController.js')
  const settings = {
    user_uuid: 'reinstall',
    flight_numbers: 'AA123,UA804',
    tail_numbers: 'N12345',
    preferences: { rotation: 'pin' as const, pinned: 'number:UA804', metric: true },
  }
  await db.storeTrmnlToken('reinstall-token')
  await db.upsertFlightSettings({ ...settings, plugin_setting_id: 1 })
  const req = {
    trmnl: { tokenHash: 'reinstall-token' },
    body: { user: { uuid: settings.user_uuid, plugin_setting_id: 2 } },
  } as unknown as Request
  await flightInstallSuccessController(req, response(), vi.fn())
  await flightInstallSuccessController(req, response(), vi.fn())
  expect(await db.getFlightSettingsByUuid(settings.user_uuid)).toMatchObject({ ...settings, plugin_setting_id: 2 })
})

async function saveFlights(uuid: string, body: object) {
  const res = response()
  const info = vi.spyOn(logger, 'info').mockImplementation(() => {})
  try {
    await flightManagePostController({ body: { uuid, ...body } } as Request, res, vi.fn())
    return { res, log: info.mock.calls.flat().join('\n'), settings: await db.getFlightSettingsByUuid(uuid) }
  } finally {
    info.mockRestore()
  }
}
async function savedPage(uuid: string) {
  const res = response()
  await flightManageGetController({ query: { uuid, saved: '1' } } as unknown as Request, res, vi.fn())
  return vi.mocked(res.send).mock.calls[0][0] as string
}

it('saves text left in the entry box when the settings script does not run', async () => {
  const { res, log, settings } = await saveFlights('no-script', {
    flightNumbers: 'UA804',
    tailNumbers: 'G-EUPO',
    entry: 'ua 804, dal123\nN12345, g-eupo',
  })
  expect(res.redirect).toHaveBeenCalled()
  expect(settings).toMatchObject({ flight_numbers: 'UA804,DAL123', tail_numbers: 'G-EUPO,N12345' })
  expect(log).toContain('Saving user flight settings: flights=2 tails=2 nearby=off leftoverEntry=yes')
  expect(await savedPage('no-script')).toContain('>Saved</button>')
})

it('rejects a bad or oversized entry, saves nothing and shows the text again', async () => {
  const bad = await saveFlights('bad-entry', { entry: 'UA804, <b>HELLO' })
  expect(bad.res.status).toHaveBeenCalledWith(400)
  expect(bad.settings).toBeNull()
  expect(bad.log).toContain('Rejected user flight settings')
  const html = vi.mocked(bad.res.send).mock.calls[0][0]
  expect(html).toContain('&lt;B&gt;HELLO is not a valid')
  expect(html).toContain('value="UA804, &lt;b&gt;HELLO"')

  const flightNumbers = Array.from({ length: 20 }, (_, i) => `UA${i + 1}`).join(',')
  const over = await saveFlights('bad-entry', { flightNumbers, entry: 'DL1' })
  expect(over.res.status).toHaveBeenCalledWith(400)
  expect(over.settings).toBeNull()
})

it('does not report success when nothing is configured', async () => {
  const { log } = await saveFlights('empty', { flightNumbers: '', tailNumbers: '', entry: ' ' })
  expect(log).toContain('flights=0 tails=0 nearby=off leftoverEntry=no')
  const html = await savedPage('empty')
  expect(html).toContain('No flights added yet')
  expect(html).not.toContain('>Saved</button>')
  await saveFlights('empty', { nearby: '1', location: '38.95, -77.46' })
  expect(await savedPage('empty')).toContain('>Saved</button>')
})

it('classifies entries the same way on the server and in the browser', () => {
  const script = readFileSync(new URL('../src/public/flight-settings.js', import.meta.url), 'utf8')
  const source = script.match(/function classify\(id\) \{[\s\S]*?\n  \}/)![0]
  const browser = new Function(`${source}; return classify`)() as (id: string) => string | null
  const ids = 'UA804 DAL123 B61 3K5 N12345 N012 N123AB JA1234 HL7777 JAL12 G-EUPO C-FABC CFABC AB1C2 HELLO UA 12345 A-B UA12345'
  for (const id of ids.split(' ')) {
    const type = classifyEntry(id)
    expect(browser(id), id).toBe(type && `${type}:${id}`)
  }
})
