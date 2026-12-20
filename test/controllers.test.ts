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
const { flightManageGetController, flightManagePostController } =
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
