import type { AeroFlightContract } from '../../types/aerodatabox/types.js'
import type { Plane } from '../adsblol/adsbClient.js'
import { logger } from '../../utils/logger.js'
import { getDepartureUtcMs, getArrivalUtcMs, hasRecentAirbornePosition } from './statusMapper.js'
import type { Provider, CacheEntry, CacheTtls, SearchBy, UsageEvent } from '../../types/aerodatabox/types.js'

const PROVIDERS: Record<
  Provider,
  { baseUrl: string; minIntervalMs: number; headers: (key: string) => Record<string, string> }
> = {
  apimarket: {
    baseUrl: 'https://prod.api.market/api/v1/aedbx/aerodatabox',
    minIntervalMs: 550,
    headers: (key) => ({ 'x-api-market-key': key, Accept: 'application/json' }),
  },
  rapidapi: {
    baseUrl: 'https://aerodatabox.p.rapidapi.com',
    minIntervalMs: 550,
    headers: (key) => ({ 'x-rapidapi-key': key, 'x-rapidapi-host': 'aerodatabox.p.rapidapi.com', Accept: 'application/json' }),
  },
  direct: {
    baseUrl: 'https://api.aerodatabox.com',
    minIntervalMs: 220,
    headers: (key) => ({ 'X-Api-Key': key, Accept: 'application/json' }),
  },
}

type Lookup = { data: AeroFlightContract | null; stale: boolean }
const HOUR = 3600000

// AeroDataBox refused the flight with HTTP 451. The refusal is kept for 24 hours.
export class RestrictedError extends Error {}

// Rank the operation before comparing update timestamps across codeshares.
function rank(flight: AeroFlightContract, now = Date.now()) {
  const dep = getDepartureUtcMs(flight)
  const arr = getArrivalUtcMs(flight)
  const active = ['Departed', 'EnRoute', 'Approaching'].includes(flight.status)
  if (active && hasRecentAirbornePosition(flight, now)) return 0
  const settled = ['Arrived', 'Diverted'].includes(flight.status)
  if (!settled && (arr == null || arr + HOUR / 2 >= now)) {
    if (active) return 0
    if (flight.status === 'Boarding' || flight.status === 'GateClosed') return 1
    if (dep != null && dep <= now && (arr != null || dep > now - 2 * HOUR)) return 1
    if (dep != null && dep > now) return 2 + (dep - now) / HOUR
  }
  return Infinity
}

// Degrees between the plane's heading and the direction of the flight's destination
function offCourse(flight: AeroFlightContract, plane: Plane) {
  const to = flight.arrival.airport.location
  if (!to || plane.track == null) return 180
  const rad = Math.PI / 180
  const dLon = (to.lon - plane.lon) * rad
  const y = Math.sin(dLon) * Math.cos(to.lat * rad)
  const x =
    Math.cos(plane.lat * rad) * Math.sin(to.lat * rad) - Math.sin(plane.lat * rad) * Math.cos(to.lat * rad) * Math.cos(dLon)
  const diff = Math.abs(Math.atan2(y, x) / rad - plane.track) % 360
  return Math.min(diff, 360 - diff)
}

// A callsign can return earlier legs, the return leg and codeshares. Find the one this plane is flying.
// The tail is a preference, not a requirement: the provider sometimes lists a different aircraft.
function pickForPlane(flights: AeroFlightContract[], plane: Plane) {
  const tail = (reg?: string) => reg?.replace(/-/g, '')
  const score = (f: AeroFlightContract) => [
    plane.reg && tail(f.aircraft?.reg) === tail(plane.reg) ? 0 : 1,
    Math.min(rank(f), 1e6),
    f.codeshareStatus === 'IsCodeshared' ? 1 : 0,
    offCourse(f, plane),
  ]
  return flights
    .map((flight) => ({ flight, score: score(flight) }))
    .sort((a, b) => a.score.map((v, i) => v - b.score[i]).find((d) => d !== 0) ?? 0)[0].flight
}

export class AeroClient {
  private readonly provider: (typeof PROVIDERS)[Provider]
  private readonly apiKey: string

  private readonly cache = new Map<string, CacheEntry>()
  private readonly inflight = new Map<string, Promise<Lookup>>()

  private readonly ttl: CacheTtls

  // API queue system
  private lastCallAt = 0
  private processing = false
  private readonly queue: Array<() => void> = []

  constructor(
    apiKey: string,
    provider: Provider,
    ttl: CacheTtls,
    private readonly record: (event: UsageEvent) => void = () => {}
  ) {
    this.apiKey = apiKey
    this.provider = PROVIDERS[provider]
    this.ttl = ttl
    logger.info(`[AERO] Using provider: ${provider}`)
    logger.info(
      `[AERO] Cache TTLs (min): active=${ttl.activeMs / 60000} settled=${ttl.settledMs / 60000} notFound=${ttl.notFoundMs / 60000} nearDeparture=${ttl.nearDepartureMs / 60000} nearDepartureWindow=${ttl.nearDepartureWindowMs / 60000}`
    )
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      this.queue.push(async () => {
        try {
          resolve(await fn())
        } catch (e) {
          reject(e)
        }
      })
      if (this.queue.length > 1) logger.info(`[AERO] Queued request (depth: ${this.queue.length})`)
      this.processQueue()
    })
  }

  private async processQueue(): Promise<void> {
    if (this.processing) return
    this.processing = true
    while (this.queue.length > 0) {
      const wait = Math.max(0, this.lastCallAt + this.provider.minIntervalMs - Date.now())
      if (wait > 0) await new Promise<void>((r) => setTimeout(r, wait))
      const next = this.queue.shift()!
      this.lastCallAt = Date.now()
      await next()
    }
    this.processing = false
  }

  /**
   * Get the appropriate cache TTL based on the flight status so we encourage the usage of the cache
   * Active flights get a time to live of 30 minutes in the cache, while settled flights get a time to live of 4 hours
   * Flights departing within 2 hours (no wheels-up yet) get 15 minutes so check-in/gate/delay updates show up quickly
   *
   * Caching null hits for a given flight number is also important to avoid repeated API calls for non-existent flights
   * According to google - this is called negative caching
   *
   * @param data The cached AeroFlightContract, or null if the flight was not found
   * @returns The time to live in milliseconds for the cache entry based on the flight status
   */
  private getTtl(data: AeroFlightContract | null): number {
    const status = data?.status ?? null
    const departureMs = data ? getDepartureUtcMs(data) : null
    if (departureMs != null && !data?.departure.runwayTime) {
      const untilDeparture = departureMs - Date.now()
      if (untilDeparture > 0 && untilDeparture < this.ttl.nearDepartureWindowMs) return this.ttl.nearDepartureMs
    }
    switch (status) {
      case 'Arrived':
      case 'Canceled':
      case 'Diverted':
        return this.ttl.settledMs
      case null:
        return this.ttl.notFoundMs
      default:
        return this.ttl.activeMs
    }
  }

  /**
   * Flight lookup method using API
   * @param searchBy 'number' for a flight number, 'reg' for a tail number, 'callsign' for an ATC callsign
   * @param flightNumber The flight number, tail number or callsign to perform an API call for a search
   * @param plane The observed aircraft, used to choose between flights that share a callsign
   * @returns An AeroFlightContract object, an error if a search failed, or null if no flight was found
   *
   * Note: This function is not cached, and will always perform an API call. Use getFlightCached() for caching.
   *
   * @throws {Error} If the API call fails or returns an error response
   */
  async getFlight(searchBy: SearchBy, flightNumber: string, plane?: Plane): Promise<AeroFlightContract | null> {
    const url = `${this.provider.baseUrl}/flights/${searchBy}/${encodeURIComponent(flightNumber)}?withLocation=true`

    return this.enqueue(async () => {
      logger.debug(`[AERO] GET ${url}`)

      this.record('request')
      if (plane) this.record('nearby')
      let res: Response
      try {
        res = await fetch(url, {
          headers: this.provider.headers(this.apiKey),
          signal: AbortSignal.timeout(3000),
        })
      } catch (err) {
        logger.warn(`[AERO] Flight lookup failed for ${searchBy} ${flightNumber}: ${String(err)}`)
        throw err
      }

      if (res.status === 204) {
        logger.debug(`[AERO] No flights found for ${flightNumber}`)
        return null
      }

      if (!res.ok) {
        logger.warn(`[AERO] Flight lookup failed for ${searchBy} ${flightNumber}: ${res.status} ${res.statusText}`)
        const message = `Flight lookup failed: ${res.status} ${res.statusText}`
        throw res.status === 451 ? new RestrictedError(message) : new Error(message)
      }

      const flights = (await res.json()) as AeroFlightContract[]
      if (!Array.isArray(flights) || flights.length === 0) return null

      const best = plane ? pickForPlane(flights, plane) : this.pickBestFlight(flights)
      // Trying to debug code-share flight numbers since AeroDataBox isn't returning
      // Determining percentage of userbase that is seeing this error
      if (best?.status === 'CanceledUncertain') {
        this.record('uncertain')
        logger.info(
          `[AERO] Possible codeShare flight. CanceledUncertain for ${flightNumber} (lastUpdated: ${best.lastUpdatedUtc ?? 'unknown'})`
        )
      }
      return best
    })
  }

  private expiresAt(entry: CacheEntry) {
    if (entry.restricted) return entry.expiresAt
    // Entering the departure window may shorten a TTL. Leaving it must never revive an expired result.
    entry.expiresAt = Math.min(entry.expiresAt, entry.at + this.getTtl(entry.data))
    return entry.expiresAt
  }

  // Give positive results one extra hour after expiry. Never reuse expired misses.
  private usable(entry: CacheEntry) {
    return Date.now() < this.expiresAt(entry) + (entry.data ? HOUR : 0)
  }

  prune() {
    for (const [key, entry] of this.cache) if (!this.usable(entry)) this.cache.delete(key)
  }

  isPriority(key: string) {
    const entry = this.cache.get(key)
    if (!entry?.data || !this.usable(entry)) return false
    const flight = entry.data
    if (['Canceled', 'CanceledUncertain', 'Diverted', 'Arrived'].includes(flight.status)) return false
    return rank(flight) <= 2 + this.ttl.nearDepartureWindowMs / HOUR
  }

  // `canFetch` is asked only when the cache can't answer. If it refuses, this returns the last known data or throws.
  async getFlightCached(
    searchBy: SearchBy,
    flightNumber: string,
    plane?: Plane,
    canFetch: () => boolean = () => true
  ): Promise<Lookup> {
    const key = `${searchBy}:${flightNumber}`
    const cached = this.cache.get(key)
    if (cached && Date.now() < this.expiresAt(cached)) {
      this.record(cached.data ? 'hit' : 'negative')
      if (cached.restricted) throw new RestrictedError(`${searchBy} ${flightNumber} is restricted`)
      return { data: cached.data, stale: false }
    }
    const existing = this.inflight.get(key)
    if (existing) return existing

    if (!canFetch()) {
      if (cached?.data && this.usable(cached)) return { data: cached.data, stale: true }
      throw new Error(`Lookup limit reached for ${searchBy} lookups`)
    }

    this.record('miss')
    const promise = this.getFlight(searchBy, flightNumber, plane)
      .then((data) => {
        const at = Date.now()
        this.cache.set(key, { data, at, expiresAt: at + this.getTtl(data) })
        return { data, stale: false }
      })
      .catch((err) => {
        this.record('failure')
        if (err instanceof RestrictedError) {
          // Replaces any earlier data, so a refused flight is never shown as stale
          const at = Date.now()
          this.cache.set(key, { data: null, at, expiresAt: at + 24 * HOUR, restricted: true })
          throw err
        }
        if (cached?.data && this.usable(cached)) {
          logger.warn(`[AERO] Fetch failed for ${flightNumber}, returning stale cache: ${String(err)}`)
          return { data: cached.data, stale: true }
        }
        throw err
      })
      .finally(() => this.inflight.delete(key))
    this.inflight.set(key, promise)
    return promise
  }

  private pickBestFlight(flights: AeroFlightContract[]): AeroFlightContract | null {
    const candidates = flights.filter((f) => !f.isCargo)
    if (candidates.length === 0) return null
    if (candidates.length === 1) return candidates[0]

    const now = Date.now()
    return candidates.sort((a, b) => rank(a, now) - rank(b, now) || this.getLastUpdated(b) - this.getLastUpdated(a))[0]
  }

  private getLastUpdated(flight: AeroFlightContract): number {
    return Date.parse(flight.lastUpdatedUtc?.replace(' ', 'T') ?? '') || 0
  }
}
