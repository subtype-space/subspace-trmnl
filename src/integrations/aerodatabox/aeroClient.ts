import type { AeroFlightContract } from '../../types/aerodatabox/types.js'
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
   * @param searchBy 'number' for a flight number, 'reg' for a tail number
   * @param flightNumber The flight or tail number to perform an API call for a search
   * @returns An AeroFlightContract object, an error if a search failed, or null if no flight was found
   *
   * Note: This function is not cached, and will always perform an API call. Use getFlightCached() for caching.
   *
   * @throws {Error} If the API call fails or returns an error response
   */
  async getFlight(searchBy: SearchBy, flightNumber: string): Promise<AeroFlightContract | null> {
    const url = `${this.provider.baseUrl}/flights/${searchBy}/${encodeURIComponent(flightNumber)}?withLocation=true`

    return this.enqueue(async () => {
      logger.debug(`[AERO] GET ${url}`)

      this.record('request')
      let res: Response
      try {
        res = await fetch(url, {
          headers: this.provider.headers(this.apiKey),
          signal: AbortSignal.timeout(5000),
        })
      } catch (err) {
        logger.warn(`[AERO] Flight lookup failed for ${flightNumber}: ${String(err)}`)
        throw err
      }

      if (res.status === 204) {
        logger.debug(`[AERO] No flights found for ${flightNumber}`)
        return null
      }

      if (!res.ok) {
        logger.warn(`[AERO] Flight lookup failed: ${res.status} ${res.statusText}`)
        throw new Error(`Flight lookup failed: ${res.status} ${res.statusText}`)
      }

      const flights = (await res.json()) as AeroFlightContract[]
      if (!Array.isArray(flights) || flights.length === 0) return null

      const best = this.pickBestFlight(flights)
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

  async getFlightCached(searchBy: SearchBy, flightNumber: string): Promise<Lookup> {
    const key = `${searchBy}:${flightNumber}`
    const cached = this.cache.get(key)
    if (cached && Date.now() < this.expiresAt(cached)) {
      this.record(cached.data ? 'hit' : 'negative')
      return { data: cached.data, stale: false }
    }
    const existing = this.inflight.get(key)
    if (existing) return existing

    this.record('miss')
    const promise = this.getFlight(searchBy, flightNumber)
      .then((data) => {
        const at = Date.now()
        this.cache.set(key, { data, at, expiresAt: at + this.getTtl(data) })
        return { data, stale: false }
      })
      .catch((err) => {
        this.record('failure')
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
