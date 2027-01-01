import type { AeroFlightContract, FlightPreferences, LatLon, NearbyPlane } from '../../types/aerodatabox/types.js'
import { logger } from '../../utils/logger.js'

const RADIUS_NM = 25
const CACHE_MS = 5 * 60_000

export type Plane = {
  callsign: string
  reg?: string
  type?: string
  lat: number
  lon: number
  altitudeFt: number
  speedKt: number
  track?: number
  distanceNm: number
  bearing: number // from the user's location to the plane
  seenAt: number
}

// The readsb fields we use. alt_baro is the string "ground" for aircraft reporting on the ground.
type RawAircraft = {
  flight?: string
  r?: string
  t?: string
  lat: number
  lon: number
  alt_baro?: number | 'ground'
  gs?: number
  track?: number
  dst: number
  dir: number
  seen_pos: number
}

// Some parked aircraft report a number instead of "ground", so also require flying speed and height.
function isAirborne(a: RawAircraft) {
  return typeof a.alt_baro === 'number' && a.alt_baro >= 500 && (a.gs ?? 0) >= 40
}

export class AdsbClient {
  private readonly cache = new Map<string, { at: number; planes: Promise<Plane[]> }>()
  private blockedUntil = 0

  constructor(private readonly apiKey: string) {}

  prune() {
    for (const [key, entry] of this.cache) if (Date.now() - entry.at >= CACHE_MS) this.cache.delete(key)
  }

  // Airborne planes, closest first. Throws when adsb.lol is unavailable.
  nearest(lat: number, lon: number): Promise<Plane[]> {
    const key = `${lat},${lon}`
    const cached = this.cache.get(key)
    if (cached && Date.now() - cached.at < CACHE_MS) return cached.planes
    const planes = this.fetchNearest(lat, lon)
    this.cache.set(key, { at: Date.now(), planes })
    planes.catch(() => this.cache.delete(key))
    return planes
  }

  private async fetchNearest(lat: number, lon: number): Promise<Plane[]> {
    if (Date.now() < this.blockedUntil) throw new Error('adsb.lol quota reached')
    const res = await fetch(`https://api.adsb.lol/v2/point/${lat}/${lon}/${RADIUS_NM}`, {
      headers: this.apiKey ? { 'x-api-key': this.apiKey } : {},
      signal: AbortSignal.timeout(3000),
    })
    if (res.status === 429) {
      const seconds = Number(res.headers.get('retry-after')) || 60
      this.blockedUntil = Date.now() + seconds * 1000
      logger.warn(`[ADSB] Quota reached, retrying in ${seconds}s`)
    }
    if (!res.ok) throw new Error(`adsb.lol lookup failed: ${res.status}`)

    const { ac = [] } = (await res.json()) as { ac?: RawAircraft[] }
    return ac
      .filter((a) => a.flight?.trim() && a.seen_pos <= 60 && isAirborne(a))
      .sort((a, b) => a.dst - b.dst)
      .map((a) => ({
        callsign: a.flight!.trim(),
        reg: a.r,
        type: a.t,
        lat: a.lat,
        lon: a.lon,
        altitudeFt: a.alt_baro as number,
        speedKt: a.gs!,
        track: a.track,
        distanceNm: a.dst,
        bearing: a.dir,
        seenAt: Date.now() - a.seen_pos * 1000,
      }))
  }
}

// Private aircraft usually broadcast their tail number, which has no scheduled flight to look up.
export function isTailCallsign({ callsign, reg }: Plane) {
  return callsign === reg?.replace(/-/g, '')
}

// Put the observed position on the flight. We can see the plane flying, so that beats a lagging schedule status.
// Without a matching flight, the result has the aircraft details and no route.
export function withPlane(flight: AeroFlightContract | null, plane: Plane): AeroFlightContract {
  const base: AeroFlightContract = flight ?? {
    number: plane.callsign,
    status: 'EnRoute',
    codeshareStatus: 'Unknown',
    isCargo: false,
    departure: { airport: { name: '' } },
    arrival: { airport: { name: '' } },
    aircraft: { reg: plane.reg, model: plane.type },
    airline: /^[A-Z]{3}\d/.test(plane.callsign) ? { icao: plane.callsign.slice(0, 3) } : undefined,
  }
  return {
    ...base,
    status: ['Departed', 'EnRoute', 'Approaching'].includes(base.status) ? base.status : 'EnRoute',
    location: {
      lat: plane.lat,
      lon: plane.lon,
      altitude: { feet: plane.altitudeFt },
      groundSpeed: { kt: plane.speedKt },
      trueTrack: { deg: plane.track },
      reportedAtUtc: new Date(plane.seenAt).toISOString(),
    },
  }
}

// Leaves out the time when TRMNL sends no usable timezone.
export function nearbyPlane(plane: Plane, home: LatLon, prefs: FlightPreferences, timeZone?: string): NearbyPlane {
  const distance = plane.distanceNm * (prefs.metric ? 1.852 : 1.15078)
  const compass = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(plane.bearing / 45) % 8]
  const where = `${distance < 1 ? '<1' : Math.round(distance)} ${prefs.metric ? 'km' : 'mi'} ${compass}`
  const nearby = { where, home, distanceKm: plane.distanceNm * 1.852, bearing: plane.bearing, track: plane.track }
  if (!timeZone) return nearby
  try {
    const time = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour: prefs.twelveHour ? 'numeric' : '2-digit',
      minute: '2-digit',
      hourCycle: prefs.twelveHour ? 'h12' : 'h23',
    }).format(plane.seenAt)
    return { ...nearby, seen: `Seen ${time}` }
  } catch {
    return nearby
  }
}
