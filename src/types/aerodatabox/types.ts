// AeroDataBox API response types
// Endpoint: GET /flights/{searchBy}/{searchParam}

export type AeroAirportInfo = {
  name: string
  icao?: string
  iata?: string
  localCode?: string
  shortName?: string
  municipalityName?: string
  countryCode?: string
  timeZone?: string
  location?: { lat: number; lon: number }
}

export type AeroDepartureArrival = {
  airport: AeroAirportInfo
  quality?: string[]
  scheduledTime?: AeroTimeInfo
  revisedTime?: AeroTimeInfo
  predictedTime?: AeroTimeInfo
  runwayTime?: AeroTimeInfo
  terminal?: string
  gate?: string
  checkInDesk?: string
  baggageBelt?: string
  runway?: string
}

export type AeroDistance = {
  meter: number
  km: number
  mile: number
  nm: number
  feet: number
}

export type AeroFlightContract = {
  number: string
  status: AeroFlightStatus
  codeshareStatus: 'IsOperator' | 'IsCodeshared' | 'Unknown'
  isCargo: boolean
  lastUpdatedUtc?: string
  departure: AeroDepartureArrival
  arrival: AeroDepartureArrival
  callSign?: string
  aircraft?: {
    reg?: string
    modeS?: string
    model?: string
  }
  airline?: {
    name?: string
    iata?: string
    icao?: string
  }
  greatCircleDistance?: AeroDistance
  location?: AeroLocation
}

export type AeroFlightStatus =
  | 'Unknown'
  | 'Expected'
  | 'EnRoute'
  | 'CheckIn'
  | 'Boarding'
  | 'GateClosed'
  | 'Departed'
  | 'Delayed'
  | 'Approaching'
  | 'Arrived'
  | 'Canceled'
  | 'Diverted'
  | 'CanceledUncertain'

export type AeroLocation = {
  lat: number
  lon: number
  pressureAltitude?: { feet?: number; meter?: number }
  altitude?: { feet?: number; meter?: number }
  groundSpeed?: { kt?: number; kmPerHour?: number; miPerHour?: number }
  trueTrack?: { deg?: number }
  reportedAtUtc?: string
}

export type AeroTimeInfo = {
  utc: string
  local: string
}

export type CacheEntry = {
  data: AeroFlightContract | null
  at: number
  expiresAt: number
  restricted?: boolean // AeroDataBox answered 451
}

export type LatLon = { lat: number; lon: number }

export type NearbyPlane = {
  where: string // "3 mi NW"
  seen?: string // "Seen 4:32 PM"
  home: LatLon
  distanceKm: number
  bearing: number // from home to the plane
  track?: number
}

export type FlightDisplayData = {
  flightIata: string
  airlineIata: string
  airlineIcao: string
  depAirport: string
  arrAirport: string
  status: string
  altitudeFt: string
  speedMph: string
  aircraftModel: string
  heading: string
  delayString: string | null // delayed/early/ontime
  depTime: string // HH:MM actual/revised departure time in departure airport's local time
  schedDep: string // HH:MM originally scheduled departure time (the "was" anchor); '--' if unknown
  depDelayMin: number | null // departure delay vs schedule in minutes (+late, -early); null if unknown
  eta: string // HH:MM actual/revised arrival time in arrival airport's local time
  schedEta: string // HH:MM originally scheduled arrival time (the "was" anchor); '--' if unknown
  delayMin: number | null // arrival delay vs schedule in minutes (+late, -early); null if unknown
  minsToDeparture: number | null // minutes until departure (from "now"); null if unknown, <=0 if departed
  minsRemaining: number | null // minutes until arrival (from "now"); null if unknown, <=0 if past
  estimatedProgress?: boolean
  route?: { from: LatLon; to: LatLon; plane?: LatLon } // plane is set only for a reported position
  progressPct: number | null // 0-100, null if unknown
  lastUpdated: string // relative staleness (e.g. "just now", "32m ago", "2h ago", "yesterday")
  depZone?: string
  arrZone?: string
  dayOffset?: number
  airportInfo?: string[]
  metric?: boolean
  stale?: boolean
  suspended?: boolean
  awaitingDeparture?: boolean
  trackedTail?: string
  byTail?: boolean // looked up by aircraft registration; labels the header "Aircraft" when there's no airline
  nearby?: NearbyPlane // set in closest-flight mode
  notFound?: boolean // AeroDataBox answered with no flight; renders a compact card instead of an empty route
}

export type Provider = 'apimarket' | 'rapidapi' | 'direct'
export type SearchBy = 'number' | 'reg' | 'callsign'

export type CacheTtls = {
  activeMs: number
  settledMs: number
  notFoundMs: number
  nearDepartureMs: number
  nearDepartureWindowMs: number
}

export type FlightPreferences = {
  metric?: boolean
  twelveHour?: boolean
  nearby?: boolean // add the closest flight to `location` to the rotation
  location?: { lat: number; lon: number }
  rotation?: 'all' | 'active' | 'pin'
  pinned?: string
}

export type UsageEvent = 'hit' | 'negative' | 'miss' | 'failure' | 'uncertain' | 'request' | 'nearby'
