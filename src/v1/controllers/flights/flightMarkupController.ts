import { RequestHandler } from 'express'
import { config } from '../../../config.js'
import type { FlightDisplayData } from '../../../types/aerodatabox/types.js'
import { logger } from '../../../utils/logger.js'
import { getFlightSettingsByUuid, recordFlightUsage } from '../../../utils/dbConnector.js'
import { parseTrmnlMeta } from '../../../utils/trmnlMeta.js'
import { AeroClient } from '../../../integrations/aerodatabox/aeroClient.js'
import { buildFlightDisplayData } from '../../../integrations/aerodatabox/statusMapper.js'
import { renderMarkup } from '../../../integrations/aerodatabox/renderer.js'
import { MAX_TRACKED, Rotation, targetsFor } from '../../../integrations/aerodatabox/rotation.js'

const aeroClient = config.aerodatabox.apiKey
  ? new AeroClient(config.aerodatabox.apiKey, config.aerodatabox.provider, config.aerodatabox.ttl, recordFlightUsage)
  : null
const rotation = new Rotation()
setInterval(() => {
  rotation.prune()
  aeroClient?.prune()
}, 3600000).unref()

// used for rendering the fallback state, or nothing configured, or unknown flight
function emptyFlightDisplay(flightNumber: string, airlineCode: string, status: string): FlightDisplayData {
  return {
    flightIata: flightNumber,
    airlineIata: airlineCode,
    airlineIcao: '',
    depAirport: '',
    arrAirport: '',
    status,
    altitudeFt: '--',
    speedMph: '--',
    aircraftModel: '--',
    heading: '--',
    delayString: null,
    depTime: '--',
    schedDep: '--',
    depDelayMin: null,
    eta: '--',
    schedEta: '--',
    delayMin: null,
    minsToDeparture: null,
    minsRemaining: null,
    progressPct: null,
    lastUpdated: '--',
  }
}

export const flightMarkupController: RequestHandler = async (req, res) => {
  const tokenHash = (req as any).trmnl?.tokenHash as string | undefined
  const userUuid = req.body?.user_uuid as string | undefined
  const trmnlRaw = req.body?.trmnl

  logger.debug('[AERO] Incoming markup request: ', { tokenHash, userUuid, trmnlRaw })
  if (!tokenHash) {
    res.status(500).json({ error: 'Bad Request', message: 'missing trmnl auth context' })
    return
  }

  if (typeof userUuid !== 'string' || !userUuid) {
    logger.debug('[AERO] UUID was not provided. Will not render.')
    res.status(400).json({ error: 'Bad Request', message: 'missing user_uuid' })
    return
  }

  if (!aeroClient) {
    logger.warn('[AERO] AeroDataBox API key not configured')
    res.status(503).json({ error: 'Service Unavailable', message: 'Service Unavailable :(' })
    return
  }

  const meta = parseTrmnlMeta(trmnlRaw)

  const utcOffset = Number(meta?.user?.utc_offset ?? 0)

  let settings
  let settingsUnavailable = false
  try {
    settings = await getFlightSettingsByUuid(userUuid)
  } catch (e) {
    // Degrade to the empty-state markup if the DB read fails
    logger.warn(`[AERO] Failed to read flight settings for ${userUuid}`, String(e))
    settings = null
    settingsUnavailable = true
  }
  const prefs = settings?.preferences ?? {}
  const targets = targetsFor(settings?.flight_numbers ?? '', settings?.tail_numbers ?? '', prefs.order).slice(0, MAX_TRACKED)
  const baseUrl = new URL(config.api.publicBaseUrl).origin
  function send(data: FlightDisplayData | null, message?: string) {
    const render = (variant: Parameters<typeof renderMarkup>[1]) =>
      renderMarkup(data, variant, utcOffset, baseUrl, config.api.assetVersion, message)
    res.json({
      markup: render('full'),
      markup_half_horizontal: render('half_horizontal'),
      markup_half_vertical: render('half_vertical'),
      markup_quadrant: render('quadrant'),
      shared: '',
    })
  }

  if (!targets.length) {
    send(null, settingsUnavailable ? 'Temporarily unavailable - try again shortly' : 'Configure flights in settings')
    return
  }

  const { searchBy, id: flightNumber } = rotation.pick(userUuid, targets, prefs, (key) => aeroClient.isPriority(key))
  const airlineCode = searchBy === 'number' ? flightNumber.replace(/\d+$/, '') : ''
  const notFound = searchBy === 'number' ? 'Flight not found' : 'No flights found'

  let displayData: FlightDisplayData
  try {
    const { data: aeroFlight, stale } = await aeroClient.getFlightCached(searchBy, flightNumber)
    displayData = aeroFlight
      ? buildFlightDisplayData(aeroFlight, prefs, stale)
      : { ...emptyFlightDisplay(flightNumber, airlineCode, notFound), notFound: true }
  } catch (e) {
    logger.warn(`[AERO] Failed to fetch data for ${flightNumber}`, String(e))
    displayData = emptyFlightDisplay(flightNumber, airlineCode, 'Data unavailable')
  }
  displayData.byTail = searchBy === 'reg'
  if (displayData.byTail && displayData.flightIata !== flightNumber) displayData.trackedTail = flightNumber

  send(displayData)
  logger.info(`[AERO] Served markup for ${flightNumber} to user ${userUuid}`)
}
