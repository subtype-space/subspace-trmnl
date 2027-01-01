import { RequestHandler } from 'express'
import { config } from '../../../config.js'
import type { FlightDisplayData, FlightPreferences } from '../../../types/aerodatabox/types.js'
import { logger } from '../../../utils/logger.js'
import { getFlightSettingsByUuid, nearbyLookupsToday, recordFlightUsage } from '../../../utils/dbConnector.js'
import { parseTrmnlMeta } from '../../../utils/trmnlMeta.js'
import { AdsbClient, isTailCallsign, nearbyPlane, withPlane } from '../../../integrations/adsblol/adsbClient.js'
import { AeroClient, RestrictedError } from '../../../integrations/aerodatabox/aeroClient.js'
import { buildFlightDisplayData } from '../../../integrations/aerodatabox/statusMapper.js'
import { renderMarkup } from '../../../integrations/aerodatabox/renderer.js'
import { MAX_TRACKED, NEARBY, Rotation, targetsFor } from '../../../integrations/aerodatabox/rotation.js'

const aeroClient = config.aerodatabox.apiKey
  ? new AeroClient(config.aerodatabox.apiKey, config.aerodatabox.provider, config.aerodatabox.ttl, recordFlightUsage)
  : null
const adsbClient = new AdsbClient(config.adsblol.apiKey)
const rotation = new Rotation()
setInterval(() => {
  rotation.prune()
  aeroClient?.prune()
  adsbClient.prune()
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

// Closest airborne plane to the saved location, or null when there is none.
// adsb.lol finds the plane and AeroDataBox identifies the flight. Throws when either is unavailable or over its limit.
// A plane AeroDataBox doesn't know, or is too slow to answer for, is shown without a route.
// A plane it refuses (451) is never shown. The next closest is tried, with one extra lookup at most.
async function nearbyFlight(
  client: AeroClient,
  { lat, lon }: NonNullable<FlightPreferences['location']>,
  prefs: FlightPreferences,
  timeZone?: string
): Promise<FlightDisplayData | null> {
  let lookups = 0
  // Asked only when the cache has no answer, so remembered refusals are free. Each lookup costs 2 units.
  const canFetch = () => lookups++ < 2 && (nearbyLookupsToday() + 1) * 2 <= config.aerodatabox.nearbyDailyUnits
  let refused: RestrictedError | undefined
  for (const plane of await adsbClient.nearest(lat, lon)) {
    const isTail = isTailCallsign(plane)
    let flight = null
    if (!isTail) {
      try {
        flight = (await client.getFlightCached('callsign', plane.callsign, plane, canFetch)).data
      } catch (e) {
        if (e instanceof RestrictedError) {
          refused = e
          continue
        }
        // Not cached, so the next refresh looks up the route again
        if ((e as Error)?.name !== 'TimeoutError') throw refused ?? e
      }
    }
    const data = buildFlightDisplayData(withPlane(flight, plane), prefs)
    // Below 10,000 ft the mapper needs a route to tell climbing from descending
    if (!flight && data.status === 'Climbing') data.status = 'In Flight'
    // Altitude and speed matter more than a gate for a plane overhead
    return { ...data, airportInfo: [], byTail: isTail, nearby: nearbyPlane(plane, { lat, lon }, prefs, timeZone) }
  }
  if (refused) throw refused
  return null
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
  const targets = targetsFor(settings?.flight_numbers ?? '', settings?.tail_numbers ?? '').slice(0, MAX_TRACKED)
  if (prefs.nearby && prefs.location) targets.push(NEARBY)
  const baseUrl = new URL(config.api.publicBaseUrl).origin
  function send(data: FlightDisplayData | null, message?: string) {
    const render = (variant: Parameters<typeof renderMarkup>[1]) =>
      renderMarkup(data, variant, baseUrl, config.api.assetVersion, message)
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

  const pick = () => rotation.pick(userUuid, targets, prefs, (key) => aeroClient.isPriority(key))
  let target = pick()
  if (target === NEARBY && prefs.location) {
    let message = 'No flights overhead'
    try {
      const timeZone = parseTrmnlMeta(trmnlRaw)?.user?.time_zone_iana
      const data = await nearbyFlight(aeroClient, prefs.location, prefs, timeZone)
      if (data) {
        send(data)
        logger.info(`[AERO] Served closest flight to user ${userUuid}`)
        return
      }
    } catch (e) {
      logger.warn('[AERO] Closest flight lookup failed', String(e))
      message = e instanceof RestrictedError ? 'No flight available' : 'Flights overhead temporarily unavailable'
    }
    if (targets.length === 1) {
      send(null, message)
      return
    }
    // Nothing to show, so give this turn to the next saved flight.
    // In 'active' mode the closest flight can win twice in a row when saved flights lose priority.
    while (target === NEARBY) target = pick()
  }
  const { searchBy, id: flightNumber } = target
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
    displayData =
      e instanceof RestrictedError
        ? { ...emptyFlightDisplay(flightNumber, airlineCode, 'Flight data restricted'), notFound: true }
        : emptyFlightDisplay(flightNumber, airlineCode, 'Data unavailable')
  }
  displayData.byTail = searchBy === 'reg'
  if (displayData.byTail && displayData.flightIata !== flightNumber) displayData.trackedTail = flightNumber

  send(displayData)
  logger.info(`[AERO] Served markup for ${flightNumber} to user ${userUuid}`)
}
