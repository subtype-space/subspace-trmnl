// This module focuses on refining the flight metadata returned by the API
// Do some more data massaging to produce a FlightDisplayData object that's passed back to the renderer.
import type {
  AeroDepartureArrival,
  AeroFlightContract,
  AeroFlightStatus,
  AeroLocation,
  FlightDisplayData,
  FlightPreferences,
  AeroTimeInfo,
} from '../../types/aerodatabox/types.js'
import { calcProgress, formatDelayString, formatHeading } from './formatters.js'

// Past this point along the route, a low-altitude flight is descending toward
// arrival rather than still climbing out of departure.
const DESCENT_PROGRESS_THRESHOLD = 50

// Resolve altitude in feet from location data.
// The API sometimes returns feet=0 with a valid meter value, so we prefer
// any non-zero value and convert meters as a fallback before trying pressureAltitude.
function resolveAltFt(loc: AeroLocation): number | undefined {
  const fromAlt = loc.altitude?.feet || (loc.altitude?.meter != null ? loc.altitude.meter * 3.28084 : undefined)
  const fromPress =
    loc.pressureAltitude?.feet || (loc.pressureAltitude?.meter != null ? loc.pressureAltitude.meter * 3.28084 : undefined)
  return (fromAlt || fromPress) ?? fromAlt ?? fromPress
}

export function mapAeroStatus(status: AeroFlightStatus): string {
  switch (status) {
    case 'Expected':
      return 'Scheduled'
    case 'CheckIn':
      return 'Check-in Open'
    case 'Boarding':
      return 'Boarding'
    case 'GateClosed':
      return 'Gate Closed'
    case 'Departed':
    case 'EnRoute':
      return 'In Flight'
    case 'Approaching':
      return 'Approaching'
    case 'Arrived':
      return 'Arrived'
    case 'Delayed':
      return 'Delayed'
    case 'Canceled':
      return 'Canceled'
    case 'CanceledUncertain':
      return 'Status Unconfirmed'
    case 'Diverted':
      return 'Diverted'
    default:
      return 'Unknown'
  }
}

// Progress along the route from the reported position
function routeProgress({ location, departure, arrival }: AeroFlightContract): number | null {
  const from = departure.airport.location
  const to = arrival.airport.location
  return calcProgress(location?.lat, location?.lon, from?.lat, from?.lon, to?.lat, to?.lon)
}

// Refine "In Flight" status using location altitude data
function refineInFlightStatus(flight: AeroFlightContract): string {
  const loc = flight.location
  if (!loc) return 'In Flight'

  const altFeet = resolveAltFt(loc)
  if (altFeet == null) return 'In Flight'

  // On or near ground
  if (altFeet < 500) return 'On Ground'
  // Below 10,000 ft — could be climbing out of departure or descending into arrival
  // Use progress along route to determine which status to use
  if (altFeet < 10000) {
    if (flight.status === 'Approaching') return 'Descending'
    const progress = routeProgress(flight)
    if (progress != null) return progress >= DESCENT_PROGRESS_THRESHOLD ? 'Descending' : 'Climbing'
    return 'Climbing'
  }
  return 'Cruising'
}

// Infer progress percentage from flight status when no location data is available
function inferProgressFromStatus(status: AeroFlightStatus): number | null {
  switch (status) {
    case 'Expected':
    case 'CheckIn':
    case 'Boarding':
    case 'GateClosed':
    case 'Delayed':
      return 0
    case 'Departed':
      return 5
    case 'Approaching':
      return 95
    case 'Arrived':
      return 100
    default:
      return null
  }
}

function effectiveTime(point: AeroDepartureArrival) {
  return point.runwayTime ?? point.revisedTime ?? point.predictedTime ?? point.scheduledTime
}

function formatLocalTime(time: AeroTimeInfo | undefined, twelveHour = false): string {
  const match = time?.local?.match(/[T ](\d{2}):(\d{2})/)
  if (!match) return '--'
  const hour = Number(match[1])
  return twelveHour ? `${hour % 12 || 12}:${match[2]} ${hour < 12 ? 'AM' : 'PM'}` : `${match[1]}:${match[2]}`
}

// Intl often returns GMT+9 for all three. Only use the abbreviation when
// the provider identifies the airport zone, never from the offset alone.
const ZONE_LABELS = new Map([
  ['Asia/Tokyo', 'JST'],
  ['Asia/Seoul', 'KST'],
  ['Asia/Jayapura', 'WIT'],
])

function zone(point: AeroDepartureArrival): string {
  const time = effectiveTime(point)
  const timeZone = point.airport.timeZone
  const label = timeZone && ZONE_LABELS.get(timeZone)
  if (label && (time?.local || time?.utc)) return label
  if (timeZone && time?.utc) {
    try {
      return (
        new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'short' })
          .formatToParts(parseUtcMs(time.utc))
          .find((part) => part.type === 'timeZoneName')?.value ?? ''
      )
    } catch {
      /* Invalid provider timezone, use the supplied offset. */
    }
  }
  const offset = time?.local?.match(/([+-]\d\d:\d\d)$/)?.[1]
  return offset ? 'UTC' + offset.replace(/:00$/, '') : ''
}

// Compare local calendar dates, independent of elapsed flight time and DST.
function localDay(point: AeroDepartureArrival) {
  const date = effectiveTime(point)?.local?.slice(0, 10)
  return date ? Date.parse(date) / 86400000 : NaN
}

// Parse UTC time string from API (handles "2026-02-11 08:28Z" format with space instead of T)
// AeroDataBox sometimes omits the Z from location.reportedAtUtc. Without it, Date uses the server timezone.
function parseUtcMs(utcStr: string): number {
  const iso = utcStr.replace(' ', 'T')
  return new Date(/(Z|[+-]\d\d:?\d\d)$/i.test(iso) ? iso : iso + 'Z').getTime()
}

// Delay in minutes vs the scheduled time for a departure/arrival
// AeroDepartureArrival is an object that represents either Departure or Arrival information
function calcDelayMin(point: AeroDepartureArrival): number | null {
  const scheduledTimeUtc = point.scheduledTime?.utc
  const effectiveUtc = (point.runwayTime ?? point.revisedTime ?? point.predictedTime)?.utc
  if (!scheduledTimeUtc || !effectiveUtc) return null
  const scheduledMs = parseUtcMs(scheduledTimeUtc)
  const effectiveMs = parseUtcMs(effectiveUtc)
  if (isNaN(scheduledMs) || isNaN(effectiveMs)) return null
  return Math.round((effectiveMs - scheduledMs) / 60_000)
}

function pointMs(point: AeroDepartureArrival) {
  const utc = effectiveTime(point)?.utc
  const ms = utc ? parseUtcMs(utc) : NaN
  return Number.isFinite(ms) ? ms : null
}

export function getArrivalUtcMs(flight: AeroFlightContract) {
  return pointMs(flight.arrival)
}

export function getDepartureUtcMs(flight: AeroFlightContract) {
  return pointMs(flight.departure)
}

// Calculate progress from elapsed time between departure and arrival
function calcTimeBasedProgress(flight: AeroFlightContract): number | null {
  const depMs = getDepartureUtcMs(flight)
  const arrMs = getArrivalUtcMs(flight)
  if (depMs == null || arrMs == null) return null
  const totalMs = arrMs - depMs
  if (totalMs <= 0) return null
  const elapsedMs = Date.now() - depMs
  const pct = Math.round((elapsedMs / totalMs) * 100)
  return Math.max(0, Math.min(100, pct))
}

const ACTIVE_STATUSES: AeroFlightStatus[] = ['EnRoute', 'Departed', 'Approaching']
const PREFLIGHT_STATUSES: AeroFlightStatus[] = ['Expected', 'CheckIn', 'Boarding', 'GateClosed', 'Delayed']
const LIKELY_ARRIVED_BUFFER_MS = 30 * 60 * 1000 // 30 minutes

// Require a timestamp on the position itself. A fresh schedule update doesn't
// tell us how old the aircraft coordinates are.
export function hasRecentAirbornePosition(flight: AeroFlightContract, now = Date.now()): boolean {
  const loc = flight.location
  if (!loc?.reportedAtUtc) return false
  const age = now - parseUtcMs(loc.reportedAtUtc)
  if (!Number.isFinite(age) || age < 0 || age > 10 * 60_000) return false
  const feet = resolveAltFt(loc) ?? 0
  const speed = loc.groundSpeed
  const knots = speed?.kt ?? (speed?.miPerHour != null ? speed.miPerHour / 1.15078 : (speed?.kmPerHour ?? 0) / 1.852)
  return feet >= 10000 || (feet >= 500 && knots >= 120)
}

export function buildFlightDisplayData(
  flight: AeroFlightContract,
  prefs: FlightPreferences = {},
  stale = false
): FlightDisplayData {
  const departureMs = getDepartureUtcMs(flight)
  const expectedPastDeparture = flight.status === 'Expected' && departureMs != null && departureMs <= Date.now()
  const airborne = hasRecentAirbornePosition(flight)
  const departureConfirmed = expectedPastDeparture && (airborne || !!flight.departure.runwayTime)
  const isActive = ACTIVE_STATUSES.includes(flight.status) || departureConfirmed
  const isPreflight = PREFLIGHT_STATUSES.includes(flight.status) && !isActive

  // Check if flight is likely arrived — active status but ETA passed by 30+ minutes
  const arrivalMs = getArrivalUtcMs(flight)
  const pastEta = arrivalMs != null && Date.now() - arrivalMs > LIKELY_ARRIVED_BUFFER_MS
  const likelyArrived = !stale && isActive && pastEta && !airborne

  const suspended = ['Canceled', 'CanceledUncertain', 'Diverted'].includes(flight.status)
  const landed = likelyArrived || flight.status === 'Arrived'
  const unconfirmed = expectedPastDeparture && !departureConfirmed
  const loc = isActive && !landed && (!departureConfirmed || airborne) ? flight.location : undefined
  let status: string
  if (likelyArrived) {
    status = 'Likely Arrived'
  } else if (unconfirmed) {
    status = 'Status Unconfirmed'
  } else if (loc) {
    status = refineInFlightStatus(flight)
  } else if (departureConfirmed) {
    status = 'In Flight'
  } else {
    status = mapAeroStatus(flight.status)
  }

  // Route
  const depAirport = flight.departure.airport.iata ?? flight.departure.airport.icao ?? ''
  const arrAirport = flight.arrival.airport.iata ?? flight.arrival.airport.icao ?? ''

  // Airline codes
  const airlineIata = flight.airline?.iata ?? ''
  const airlineIcao = flight.airline?.icao ?? ''

  // Aircraft model
  const aircraftModel = flight.aircraft?.model ?? '--'

  // Altitude
  let altitudeFt = '--'
  if (loc) {
    const altFeet = resolveAltFt(loc)
    if (altFeet != null) {
      altitudeFt = altFeet < 500 ? 'Ground' : Math.round(prefs.metric ? altFeet * 0.3048 : altFeet).toLocaleString('en-US')
    }
  }

  // Speed
  const speed = loc?.groundSpeed
  const mph =
    speed?.miPerHour ?? (speed?.kt != null ? speed.kt * 1.15078 : speed?.kmPerHour != null ? speed.kmPerHour / 1.609344 : null)
  const speedMph = mph == null ? '--' : Math.round(prefs.metric ? mph * 1.609344 : mph).toLocaleString('en-US')

  // Heading
  const heading = formatHeading(loc?.trueTrack?.deg)

  // Departure (actual/revised) + scheduled "was" anchor + delay
  const depTime = formatLocalTime(effectiveTime(flight.departure), prefs.twelveHour)
  const schedDep = formatLocalTime(flight.departure.scheduledTime, prefs.twelveHour)
  const depDelayMin = calcDelayMin(flight.departure)

  // Arrival (actual/revised) + scheduled "was" anchor + delay
  const eta = formatLocalTime(effectiveTime(flight.arrival), prefs.twelveHour)
  const schedEta = formatLocalTime(flight.arrival.scheduledTime, prefs.twelveHour)
  const delayMin = calcDelayMin(flight.arrival)

  // Countdowns (from now) — power the no-telemetry fallback tile (departs-in before wheels-up, arrives-in after)
  const minsToDeparture = departureMs != null ? Math.ceil((departureMs - Date.now()) / 60_000) : null
  // Expected can linger for an entire flight without telemetry. Explicit ground phases
  // still mean we are waiting for departure, even when the schedule has slipped.
  const awaitingDeparture = isPreflight && !flight.departure.runwayTime && !unconfirmed
  const delayString =
    unconfirmed || status === 'Delayed' || suspended || (likelyArrived && !flight.arrival.runwayTime)
      ? null
      : formatDelayString(awaitingDeparture ? depDelayMin : delayMin)
  const minsToEta = arrivalMs != null ? Math.round((arrivalMs - Date.now()) / 60_000) : null
  // A plane that still climbs or cruises after its ETA shows that the ETA is wrong.
  const wrongEta = minsToEta != null && minsToEta <= 0 && ['Climbing', 'Cruising'].includes(status)
  const minsRemaining = wrongEta ? null : minsToEta

  // Last updated — prefer location reportedAtUtc (live telemetry) over flight-level lastUpdatedUtc
  let lastUpdated = '--'
  const bestUpdateUtc = loc?.reportedAtUtc ?? flight.lastUpdatedUtc
  if (bestUpdateUtc) {
    const updMs = parseUtcMs(bestUpdateUtc)
    if (!isNaN(updMs)) {
      const diffMs = Date.now() - updMs
      const diffMin = Math.floor(diffMs / 60_000)
      const diffHr = Math.floor(diffMs / 3_600_000)
      const diffDays = Math.floor(diffMs / 86_400_000)

      if (diffMin < 1) lastUpdated = 'just now'
      else if (diffMin < 60) lastUpdated = `${diffMin}m ago`
      else if (diffHr < 24) lastUpdated = `${diffHr}h ago`
      else if (diffDays === 1) lastUpdated = 'yesterday'
      else lastUpdated = `${diffDays}d ago`
    }
  }

  // Progress — location data takes priority, then time-based, then infer from status
  let estimatedProgress = false
  let progressPct: number | null = null
  if (suspended) {
    progressPct = null
  } else if (landed) {
    progressPct = 100
  } else if (loc) {
    progressPct = routeProgress(flight)
  } else if (awaitingDeparture) {
    progressPct = 0
  }
  if (progressPct == null && !suspended && !pastEta) {
    const estimate = calcTimeBasedProgress(flight) ?? inferProgressFromStatus(flight.status)
    // A schedule alone cannot establish a landing.
    if (estimate != null && estimate < 100) {
      progressPct = estimate
      estimatedProgress = true
    }
  }

  const from = flight.departure.airport.location
  const to = flight.arrival.airport.location
  const plane = loc && !estimatedProgress ? { lat: loc.lat, lon: loc.lon } : undefined
  const route = from && to && !suspended ? { from, to, plane } : undefined

  const approaching =
    flight.status === 'Approaching' || status === 'Descending' || (isActive && minsRemaining != null && minsRemaining <= 30)
  const airportInfo: string[] = []
  if (!suspended) {
    const point = landed || approaching ? flight.arrival : awaitingDeparture ? flight.departure : undefined
    if (flight.status === 'Arrived' && point?.baggageBelt) airportInfo.push('Baggage ' + point.baggageBelt)
    if (point?.terminal) airportInfo.push('Terminal ' + point.terminal)
    if (point?.gate && airportInfo.length < 2) airportInfo.push('Gate ' + point.gate)
  }
  const dayOffset = localDay(flight.arrival) - localDay(flight.departure)
  return {
    stale,
    suspended,
    awaitingDeparture,
    airportInfo,
    metric: prefs.metric,
    depZone: zone(flight.departure),
    arrZone: zone(flight.arrival),
    dayOffset: Number.isFinite(dayOffset) ? dayOffset : 0,
    flightIata: flight.number.replace(/\s/g, ''),
    airlineIata,
    airlineIcao,
    depAirport,
    arrAirport,
    status,
    altitudeFt,
    speedMph,
    aircraftModel,
    heading,
    delayString,
    depTime,
    schedDep,
    depDelayMin: suspended ? null : depDelayMin,
    eta,
    schedEta,
    delayMin: suspended ? null : delayMin,
    minsToDeparture: suspended || isActive || landed ? null : minsToDeparture,
    // Null unless the flight is in the air or landed, which hides the arrival countdown.
    minsRemaining: isActive || landed ? minsRemaining : null,
    estimatedProgress,
    route,
    progressPct,
    lastUpdated,
  }
}
