import type { FlightDisplayData, NearbyPlane } from '../../types/aerodatabox/types.js'
import type { MarkupVariant } from '../../types/trmnl/types.js'
import escapeHtml from 'escape-html'
import { buildGlobeSvg, buildNearbySvg } from './globe.js'
import { buildArcSvg, formatDuration, planeSvg, AIRLINE_NAMES } from './formatters.js'

// Airline logo banners are static and long-cached (see server.ts maxAge). The caller
// passes `assetVersion` (gated behind ASSET_CACHE_BUST in config) when it wants the URL
// tagged so a deploy busts the cache instead of waiting out the maxAge window. Deliberately
// not importing config.js here — this module is exercised directly in tests without the
// server's required env vars set, and config.js throws at import time without them.
function buildLogoUrl(baseUrl: string, airlineIcao: string, assetVersion?: string): string {
  const url = `${baseUrl}/public/radarbox_banners/${encodeURIComponent(airlineIcao)}.png`
  return assetVersion ? `${url}?v=${encodeURIComponent(assetVersion)}` : url
}

// A failed load flags the header so the airline name shows instead.
function logoHtml(f: FlightDisplayData, baseUrl: string, assetVersion?: string): string {
  if (!f.airlineIcao) return ''
  const src = buildLogoUrl(baseUrl, f.airlineIcao, assetVersion)
  return `<img class="image-dither airline-logo" src="${src}" onerror="this.style.display='none';this.parentElement.classList.add('flight-top--no-logo')" />`
}

// Only call out a schedule deviation once it's notable — the same 15-min window the
// on-time verdict uses, so a "+12m" never sits next to an "On time" status.
const ANCHOR_MIN_DEVIATION_MIN = 15

type Deviation = { delta: string; sched: string }

// Explicit delay amount ("35m late" / "22m early") plus the original clock, or null when on schedule/unknown.
function deviation(delayMin: number | null, schedTime: string): Deviation | null {
  if (delayMin == null || Math.abs(delayMin) <= ANCHOR_MIN_DEVIATION_MIN || schedTime === '--') return null
  const amount = formatDuration(Math.abs(delayMin))
  return { delta: `${amount} ${delayMin > 0 ? 'late' : 'early'}`, sched: `was ${escapeHtml(schedTime)}` }
}

// How much of the deviation fits under the airport code: the full variant's arc has room for
// stacked (delta + sched on two lines); the compact route line only fits terse (delta only).
type DeviationLayout = 'stacked' | 'terse'

function deviationHtml(dev: Deviation | null, layout: DeviationLayout, prefix: 'arc' | 'route'): string {
  if (!dev) return ''
  const delta = `<span class="${prefix}-delta">${dev.delta}</span>`
  if (layout === 'terse') return delta
  return `${delta}<span class="${prefix}-sched">${dev.sched}</span>`
}

// No-telemetry countdown: before wheels-up we count down to departure, after to arrival.
function countdown(f: FlightDisplayData): { preDeparture: boolean; mins: number | null } {
  const preDeparture = f.awaitingDeparture ?? (f.minsToDeparture != null && f.minsToDeparture > 0)
  return { preDeparture, mins: preDeparture ? f.minsToDeparture : f.minsRemaining }
}

// Terminal states: once the flight has landed the arrival countdown is meaningless
// (it would read a stale "Arriving"), so the info row shows the landing instead.
function isArrived(f: FlightDisplayData): boolean {
  return f.status === 'Arrived' || f.status === 'Likely Arrived'
}

// The primary info-row item: departs-in / arrives-in while active, or the landed time once arrived.
// Shown in every state (with or without telemetry) so outbound and return legs keep the same structure.
// Every layout that has an info row has room for the full DEPARTS IN / ARRIVING IN labels.
// `past` marks the landed state: historical, so the row renders it quieter than a live countdown.
function progressItem(f: FlightDisplayData): { label: string; value: string; past?: boolean } | null {
  if (f.suspended) return null
  if (f.status === 'Likely Arrived') {
    return f.eta === '--' ? null : { label: 'LAST ETA', value: escapeHtml(f.eta), past: true }
  }
  if (isArrived(f)) {
    // bit of a misnomer. eta resolves to actual times in priority:
    // runwayTime > revisedTime > predictedTime > scheduledTime
    // We just show 'landed' as a fallback case. Shouldn't really happen though
    // The landing clock already sits under the arrival airport, so prefer "how long ago" here.
    if (f.minsRemaining != null && f.minsRemaining < 0) {
      return { label: 'ARRIVED', value: `${escapeHtml(formatDuration(-f.minsRemaining))} ago`, past: true }
    }
    return { label: 'ARRIVED', value: f.eta !== '--' ? escapeHtml(f.eta) : 'Landed', past: true }
  }
  const { preDeparture, mins } = countdown(f)
  if (mins == null || (preDeparture && mins <= 0)) return null
  if (mins <= 0) return { label: 'ARRIVING', value: 'Soon' }
  return { label: preDeparture ? 'DEPARTS IN' : 'ARRIVING IN', value: escapeHtml(formatDuration(mins)) }
}

// The full layout shows where the closest plane is instead of the countdown.
function fullPrimaryItem(f: FlightDisplayData): ReturnType<typeof progressItem> {
  return f.nearby ? { label: 'SPOTTED', value: escapeHtml(f.nearby.where) } : progressItem(f)
}

// Live telemetry is secondary: only worth showing while airborne. On the ground (or landed)
// altitude/speed/heading are noise, and any unknown ('--') reading is dropped rather than shown.
function telemetryParts(f: FlightDisplayData, includeHeading: boolean): string[] {
  if (f.suspended) return []
  if (f.airportInfo?.length) return f.airportInfo.map((item) => escapeHtml(item))
  if (isArrived(f) || f.altitudeFt === 'Ground') return []
  const parts: string[] = []
  if (f.altitudeFt !== '--') parts.push(`${escapeHtml(f.altitudeFt)} ${f.metric ? 'm' : 'ft'}`)
  if (f.speedMph !== '--') parts.push(`${escapeHtml(f.speedMph)} ${f.metric ? 'km/h' : 'mph'}`)
  if (includeHeading && f.heading !== '--') parts.push(escapeHtml(f.heading))
  return parts
}

// Each reading gets its own span, spaced by the container's gap rather than a separator glyph.
function telemetrySpans(parts: string[]): string {
  return parts.map((p) => `<span>${p}</span>`).join('')
}

// Departed but not yet landed: the remaining route switches from dotted (planned) to solid gray.
function isInFlight(f: FlightDisplayData): boolean {
  return !f.suspended && !isArrived(f) && !countdown(f).preDeparture
}

// The arc's % label only means something mid-flight — 0% pre-departure and 100% after landing say nothing.
function showProgressPct(f: FlightDisplayData): boolean {
  return f.progressPct != null && f.progressPct > 0 && f.progressPct < 100 && isInFlight(f)
}

function formatFlightCode(f: FlightDisplayData): { airlineName: string; flightCode: string } {
  const airlineCode = f.airlineIata || ''
  // No airline code (tail lookups, GA aircraft): falling back to flightIata would print the code twice.
  const airlineName = AIRLINE_NAMES[airlineCode] ?? (airlineCode || (f.byTail ? 'Aircraft' : ''))
  const flightCode =
    airlineCode && f.flightIata.startsWith(airlineCode)
      ? `${airlineCode} ${f.flightIata.slice(airlineCode.length)}`
      : f.flightIata
  // Keep the target identifiable across rotations, including on quadrant screens.
  return { airlineName: f.trackedTail ? 'Tail ' + f.trackedTail : airlineName, flightCode }
}

/**
 * This is the main function that returns the HTML to a TRMNL device.
 * TRMNL requests that all variants are returned in the payload for all available markups.
 *
 * @param flight Metadata of the flight to display, or null to render the empty state
 * @param variant Dynamically set font size and etc. based on variant
 * @param baseUrl The URL that hosts the public static images for flight corporation logos
 * @param assetVersion When set, appended as a `?v=` query param on logo URLs to bust the static asset cache
 * @param emptyMessage Text shown when flight is null. Defaults to the "go configure" prompt -
 * pass a different message when the empty state is actually a failure to read settings, not a genuinely empty configuration.
 * @returns A whole lotta HTML
 */
export function renderMarkup(
  flight: FlightDisplayData | null,
  variant: MarkupVariant,
  baseUrl: string,
  assetVersion?: string,
  emptyMessage?: string
): string {
  const logoWidth =
    variant === 'full' ? '320px' : variant === 'half_vertical' ? '200px' : variant === 'half_horizontal' ? '220px' : '160px'
  const logoHeight =
    variant === 'full' ? '140px' : variant === 'half_vertical' ? '90px' : variant === 'half_horizontal' ? '100px' : '70px'

  if (!flight) {
    return renderEmptyMarkup(variant, emptyMessage)
  }
  if (flight.notFound || flight.status === 'Data unavailable') {
    return renderNotFoundMarkup(flight, variant)
  }

  const freshness = flight.stale ? 'Last known data' : 'Updated'
  const lastUpdated = flight.lastUpdated === '--' ? (flight.stale ? freshness : '') : freshness + ' ' + flight.lastUpdated
  const { nearby } = flight
  // The full layout has the distance on the card
  const seen = nearby && [variant === 'full' ? '' : nearby.where, nearby.seen].filter(Boolean).join(' · ')
  const flightCards = renderFlightCard(flight, variant, baseUrl, assetVersion)

  // TRMNL X helper
  const s = (px: number) => `calc(${px}px * var(--s, 1))`

  return `
<style>
  .flight-card { --s: 1; }
  .screen--lg .flight-card { --s: 1.3; }

  /* full variant: header, hero arc, then a single info row, as one vertically centered block.
     The route sits close under the header (the arc's own viewBox already carries headroom for
     the progress label), with a little more air before the info row. */
  .view--full, .view--full .layout, .view--full .columns, .view--full .column, .view--full .markdown { display: flex; flex-direction: column; flex: 1; width: 100%; }
  .view--full .flight-card { justify-content: center; padding: ${s(12)} ${s(40)}; }
  .view--full .flight-arc-wrap { margin-top: ${s(20)}; }
  .view--full .flight-info { margin-top: ${s(28)}; }
  .view--full .flight-top { align-items: center; }
  .flight-arc-wrap { display: flex; align-items: flex-start; gap: ${s(10)}; width: 100%; }
  .flight-arc-wrap .route-line { align-self: center; }
  .arc-end { display: flex; flex-direction: column; align-items: center; min-width: ${s(96)}; }
  .arc-code { font-size: ${s(34)}; font-weight: 800; line-height: 1; }
  .arc-time, .route-time { white-space: nowrap; }
  .arc-time { font-size: ${s(22)}; font-weight: 700; margin-top: ${s(4)}; }
  .arc-end--arr .arc-time { font-weight: 800; }
  .arc-delta { font-size: ${s(15)}; font-weight: 700; margin-top: ${s(2)}; white-space: nowrap; }
  .arc-sched { font-size: ${s(13)}; font-weight: 600; white-space: nowrap; }
  .arc-svg { flex: 1 1 0; min-width: 0; height: auto; display: block; overflow: visible; }
  .view--full .flight-card--globe { justify-content: flex-start; padding: ${s(8)} ${s(40)} ${s(6)}; }
  .screen--lg .view--full .flight-card--globe { padding: ${s(24)} ${s(40)} ${s(16)}; }
  .view--full:has(.globe-svg), .view--full:has(.globe-svg) :is(.layout, .columns) { overflow: visible; }
  .globe-svg { display: block; flex: none; width: calc(100% + ${s(80)}); margin: ${s(4)} calc(${s(40)} * -1) calc(${s(20)} * -1); overflow: visible; }
  .globe-card { position: relative; display: grid; grid-template-columns: 1fr auto 1fr; align-items: start; box-sizing: border-box; margin: auto calc(${s(24)} * -1) 0; padding: ${s(10)} ${s(18)} ${s(8)}; background: white; border: ${s(2)} solid black; border-radius: ${s(14)}; white-space: nowrap; }
  .globe-end--arr { text-align: right; }
  .globe-code { font-size: ${s(30)}; font-weight: 800; line-height: 1; }
  .globe-time { display: block; font-size: ${s(26)}; font-weight: 700; line-height: 1.1; }
  .globe-time sup { line-height: 0; }
  .globe-deviation { font-size: ${s(15)}; font-weight: 500; line-height: 1.2; }
  .globe-center { text-align: center; }
  .globe-label { font-size: ${s(14)}; font-weight: 700; letter-spacing: 1.5px; line-height: 1.2; }
  .globe-value { font-size: ${s(30)}; font-weight: 800; line-height: 1.1; }
  .globe-telemetry { display: flex; justify-content: center; gap: ${s(14)}; font-size: ${s(16)}; font-weight: 500; margin-top: ${s(2)}; }
  .flight-info { display: flex; align-items: baseline; justify-content: space-between; gap: ${s(16)}; width: 100%; }
  .info-primary { display: flex; align-items: baseline; gap: ${s(10)}; }
  .info-primary--past .info-label { font-size: ${s(13)}; }
  .info-primary--past .info-value { font-size: ${s(22)}; font-weight: 700; }
  .info-label { font-size: ${s(15)}; font-weight: 700; letter-spacing: 1.5px; }
  .info-value { font-size: ${s(30)}; font-weight: 800; }
  .info-telemetry { font-size: ${s(18)}; font-weight: 500; margin-left: auto; white-space: nowrap; display: inline-flex; gap: ${s(20)}; }

  /* TRMNL X (screen--lg): same centered block (the --s scale already grows the gaps);
     bump just the logo + header, since the arc + info row already fill the width. */
  .screen--lg .view--full .airline-logo { max-width: ${s(370)}; max-height: ${s(165)}; }
  .screen--lg .view--full .flight-arc-wrap { flex-wrap: wrap; justify-content: space-between; margin-top: ${s(20)}; }
  .screen--lg .view--full .arc-svg { flex: 0 0 100%; order: -1; }
  .screen--lg .view--full .flight-info { margin-top: ${s(30)}; }
  .screen--lg .view--full .airline-name { font-size: ${s(27)}; }
  .screen--lg .view--full .flight-number { font-size: ${s(56)}; }
  .screen--lg .view--full .flight-aircraft { font-size: ${s(19)}; }
  .screen--lg .view--full .flight-status { font-size: ${s(30)}; }
  /* The landed row is quieter on OG, but on X it was lost in the extra height. */
  .screen--lg .view--full .info-primary--past .info-label { font-size: ${s(15)}; }
  .screen--lg .view--full .info-primary--past .info-value { font-size: ${s(28)}; }

  .flight-card { margin: ${variant === 'full' ? '0' : variant === 'half_vertical' ? `${s(12)} 0 0` : variant === 'half_horizontal' ? `${s(8)} 0` : `${s(6)} ${s(8)}`}; padding: ${variant === 'full' ? `${s(12)} ${s(24)}` : '0'}; font-family: 'IBM Plex Sans', 'SF Pro Text', 'Segoe UI', sans-serif; display: flex; flex-direction: column; flex: 1; }
  .flight-details { margin-top: ${variant === 'full' ? s(60) : '0'}; }
  .flight-top { display: flex; align-items: center; gap: ${variant === 'quadrant' ? s(12) : s(20)}; width: 100%; }
  .view--half_horizontal .flight-top { display: grid; grid-template-columns: auto 1fr auto; grid-template-rows: auto auto; align-items: center; column-gap: ${s(16)}; row-gap: ${s(2)}; }
  .view--half_horizontal .airline-logo { grid-column: 1; grid-row: 1; align-self: center; }
  .view--half_horizontal .flight-meta { grid-column: 3; grid-row: 1; }
  .flight-meta { display: flex; flex-direction: column; gap: ${variant === 'quadrant' ? s(2) : s(4)}; align-items: flex-end; text-align: right; margin-left: auto; flex-shrink: 0; }
  /* Header hierarchy: flight number + status lead; airline name and aircraft are supporting text. */
  .airline-name { font-size: ${variant === 'quadrant' ? s(15) : variant === 'full' ? s(24) : s(20)}; font-weight: 600; letter-spacing: 0.2px; }
  .flight-top:not(.flight-top--no-logo) .airline-name:not(.airline-name--tail) { display: none; }
  .flight-number { font-size: ${variant === 'quadrant' ? s(26) : variant === 'full' ? s(48) : s(34)}; font-weight: 800; line-height: 1.05; white-space: nowrap; }
  .flight-aircraft { font-size: ${variant === 'quadrant' ? s(13) : variant === 'full' ? s(17) : s(15)}; font-weight: 500; }
  .flight-adherence { font-size: 0.8em; white-space: nowrap; }
  .view--quadrant .airport-zone { font-size: ${s(11)}; }
  .view--quadrant .flight-meta { max-width: 55%; }
  .view--quadrant .flight-top--no-logo .flight-meta { max-width: 100%; }
  .view--half_horizontal .stat-telemetry { font-size: 0.85em; }
  .airport-zone { font-size: ${s(13)}; font-weight: 600; white-space: nowrap; }
  .flight-status { font-size: ${variant === 'quadrant' ? s(16) : variant === 'full' ? s(26) : s(20)}; font-weight: 700; }
  .flight-route { display: flex; align-items: center; gap: ${s(12)}; width: 100%; font-size: ${variant === 'quadrant' ? s(18) : s(24)}; font-weight: 700; margin: ${variant === 'quadrant' ? `${s(8)} 0 ${s(5)}` : `${s(14)} 0 ${s(8)}`}; }
  .view--half_vertical { display: flex; flex-direction: column; flex: 1; align-items: stretch; width: 100%; }
  .view--half_vertical .flight-card { justify-content: center; gap: ${s(28)}; margin: 0; }
  .view--half_vertical .flight-details { display: flex; flex-direction: column; gap: ${s(14)}; }
  .view--half_vertical .flight-stats { justify-content: space-between; align-items: baseline; margin-top: 0; }
  .view--half_vertical .flight-route { width:100%; margin: 0; }
  .view--half_horizontal .flight-top .flight-route { grid-column: 1 / -1; grid-row: 2; margin: ${s(6)} 0 0; font-size: ${s(20)}; }
  .view--half_horizontal .flight-top .flight-stats { grid-column: 2; grid-row: 1; flex-direction: column; align-items: flex-start; justify-self: center; gap: ${s(2)}; margin-top: 0; font-size: ${s(20)}; }
  .view--half_horizontal .flight-stat-aircraft { font-size: ${s(15)}; font-weight: 500; }
  .view--half_horizontal .airline-name { font-size: ${s(18)}; }
  .view--half_horizontal .flight-number { font-size: ${s(30)}; }
  .view--half_horizontal .flight-aircraft { display: none; }
  .view--half_horizontal .flight-status { font-size: ${s(18)}; }
  .view--half_horizontal .route-plane { font-size: ${s(28)}; }
  /* X gives half_horizontal more height than OG; spend some of it loosening the stacked text blocks. */
  .screen--lg .view--half_horizontal .flight-number { line-height: 1.15; }
  .screen--lg .view--half_horizontal .flight-stats { line-height: 1.25; }
  .screen--lg .view--half_horizontal .route-end { line-height: 1.25; }
  .route-line { flex: 1; height: ${s(2)}; background: black; position: relative; }
  .route-line-flown { height: ${s(3)}; background: black; }
  .route-line-remaining { height: 0; background: none; border-top: ${s(3)} dotted black; }
  .route-line--airborne { height: ${s(4)}; background: #888; border-top: none; }
  .route-plane { font-size: ${variant === 'quadrant' ? s(28) : variant === 'full' ? s(48) : s(36)}; line-height: 1; }
  .route-plane .plane-icon { display: block; margin: 0 auto; }
  .route-estimate { display: block; font-size: ${s(12)}; font-weight: 600; text-align: center; white-space: nowrap; }
  .route-end { display: inline-flex; flex-direction: column; align-items: center; line-height: 1.1; }
  .route-time { font-size: 0.7em; font-weight: 700; margin-top: ${s(2)}; }
  .route-end--arr .route-time { font-weight: 800; }
  .route-delta { font-size: 0.55em; font-weight: 700; white-space: nowrap; }
  .flight-stats { display: flex; flex-wrap: wrap; gap: ${s(4)} ${s(16)}; font-size: ${s(16)}; margin-top: ${s(7)}; }
  .stat-label { font-size: 0.85em; font-weight: 700; letter-spacing: 1px; }
  .stat-value { font-size: 1.15em; font-weight: 800; }
  .stat-item--past .stat-value { font-size: 1em; font-weight: 700; }
  .stat-telemetry { font-weight: 500; white-space: nowrap; display: inline-flex; gap: ${s(14)}; }
  .airport-info { font-weight: 700; }
  .airline-logo { width: 100%; min-width: 0; flex: 0 1 auto; max-width: calc(${logoWidth} * var(--s, 1)); max-height: calc(${logoHeight} * var(--s, 1)); object-fit: contain; }
</style>
<div class="view view--${variant}">
  <div class="layout">
    <div class="columns">
      <div class="column">
        <div class="markdown">
          ${flightCards}
        </div>
      </div>
    </div>
  </div>
</div>

<div class="title_bar">
  <span class="title">Flight Tracker</span>
  <span class="instance">${escapeHtml(seen ?? lastUpdated)}</span>
</div>
`.trim()
}

function airportTime(f: FlightDisplayData, arrival: boolean, prefix: 'arc' | 'route' | 'globe') {
  const zone = prefix !== 'globe' && (arrival ? f.arrZone : f.depZone)
  const offset = arrival && f.dayOffset ? `<sup>${f.dayOffset > 0 ? '+' : ''}${f.dayOffset}</sup>` : ''
  const clock = escapeHtml(arrival ? f.eta : f.depTime)
  return (
    `<span class="${prefix}-time">${clock}${offset}</span>` +
    (zone ? `<span class="airport-zone">${escapeHtml(zone)}</span>` : '')
  )
}

// Closest-flight mode can have an aircraft with no known flight behind it.
function hasRoute(f: FlightDisplayData): boolean {
  return !f.nearby || !!(f.depAirport || f.arrAirport)
}

function globeHtml(f: FlightDisplayData): string | null {
  const routeSvg =
    f.route && f.progressPct != null
      ? buildGlobeSvg(f.route, {
          from: escapeHtml(f.depAirport),
          to: escapeHtml(f.arrAirport),
          progressPct: f.progressPct,
          pctLabel: showProgressPct(f) ? `${f.progressPct}%` : undefined,
        })
      : null
  const svg = routeSvg ?? (f.nearby ? buildNearbySvg(f.nearby) : null)
  if (!svg) return null

  const end = (arrival: boolean) => {
    const dev = arrival ? deviation(f.delayMin, f.schedEta) : deviation(f.depDelayMin, f.schedDep)
    return `<div class="globe-end${arrival ? ' globe-end--arr' : ''}">
        <div class="globe-code">${escapeHtml((arrival ? f.arrAirport : f.depAirport) || '---')}</div>
        ${airportTime(f, arrival, 'globe')}
        ${dev ? `<div class="globe-deviation"><b>${dev.delta}</b> ${dev.sched}</div>` : ''}
      </div>`
  }
  const primary = fullPrimaryItem(f)
  const telemetry = telemetryParts(f, false)
  return `${svg}
    <div class="globe-card">
      ${end(false)}
      <div class="globe-center">
        ${primary ? `<div class="globe-label">${primary.label}</div><div class="globe-value">${primary.value}</div>` : ''}
        ${telemetry.length ? `<div class="globe-telemetry${f.airportInfo?.length ? ' airport-info' : ''}">${telemetrySpans(telemetry)}</div>` : ''}
      </div>
      ${end(true)}
    </div>`
}

function nearbyHtml(f: FlightDisplayData, nearby: NearbyPlane): string {
  const end = (label: string, value: string, unit: string, arr = '') =>
    `<div class="globe-end${arr}"><div class="globe-label">${label}</div><div class="globe-value">${escapeHtml(value)} ${unit}</div></div>`
  return `${buildNearbySvg(nearby)}
    <div class="globe-card">
      ${end('ALTITUDE', f.altitudeFt, f.metric ? 'm' : 'ft')}
      <div class="globe-center">
        <div class="globe-label">SPOTTED</div><div class="globe-value">${escapeHtml(nearby.where)}</div>
        ${f.heading === '--' ? '' : `<div class="globe-telemetry">Heading ${escapeHtml(f.heading)}</div>`}
      </div>
      ${end('SPEED', f.speedMph, f.metric ? 'km/h' : 'mph', ' globe-end--arr')}
    </div>`
}

function renderFullCard(f: FlightDisplayData, baseUrl: string, assetVersion?: string): string {
  const { airlineName, flightCode } = formatFlightCode(f)

  // One info row in every state: the countdown / landed time leads, live telemetry trails as
  // secondary text when airborne. Keeps outbound and return legs structurally identical.
  const primary = fullPrimaryItem(f)
  const telemetry = telemetryParts(f, true)
  const primaryHtml = primary
    ? `<span class="info-primary${primary.past ? ' info-primary--past' : ''}"><span class="info-label">${primary.label}</span><span class="info-value">${primary.value}</span></span>`
    : ''
  const telemetryHtml = telemetry.length
    ? `<span class="info-telemetry${f.airportInfo?.length ? ' airport-info' : ''}">${telemetrySpans(telemetry)}</span>`
    : ''
  const showInfo = primaryHtml !== '' || telemetryHtml !== ''
  const globe = f.nearby && !hasRoute(f) ? nearbyHtml(f, f.nearby) : globeHtml(f)

  const arcHtml = `
    <div class="flight-arc-wrap">
      <div class="arc-end">
        <span class="arc-code">${escapeHtml(f.depAirport || '---')}</span>
        ${airportTime(f, false, 'arc')}
        ${deviationHtml(deviation(f.depDelayMin, f.schedDep), 'stacked', 'arc')}
      </div>
      ${f.suspended ? '<span class="route-line route-line-remaining"></span>' : buildArcSvg(f.progressPct, showProgressPct(f), isInFlight(f))}
      <div class="arc-end arc-end--arr">
        <span class="arc-code">${escapeHtml(f.arrAirport || '---')}</span>
        ${airportTime(f, true, 'arc')}
        ${deviationHtml(deviation(f.delayMin, f.schedEta), 'stacked', 'arc')}
      </div>
    </div>`

  return `
  <div class="flight-card${globe ? ' flight-card--globe' : ''}">
    <div class="flight-top${f.airlineIcao ? '' : ' flight-top--no-logo'}">
      ${logoHtml(f, baseUrl, assetVersion)}
      <div class="flight-meta">
        ${airlineName ? `<span class="airline-name${f.trackedTail ? ' airline-name--tail' : ''}">${escapeHtml(airlineName)}</span>` : ''}
        <span class="flight-number">${escapeHtml(flightCode)}</span>
        <span class="flight-status">${escapeHtml(f.status)}${f.delayString ? ` <span class="flight-adherence">· ${escapeHtml(f.delayString)}</span>` : ''}</span>
        ${f.aircraftModel === '--' ? '' : `<span class="flight-aircraft">${escapeHtml(f.aircraftModel)}</span>`}
      </div>
    </div>
    ${globe ?? arcHtml}
    ${showInfo && !globe ? `<div class="flight-info">${primaryHtml}${telemetryHtml}</div>` : ''}
  </div>`
}

function renderFlightCard(f: FlightDisplayData, variant: MarkupVariant, baseUrl: string, assetVersion?: string): string {
  if (variant === 'full') return renderFullCard(f, baseUrl, assetVersion)

  const showStats = variant !== 'quadrant'
  const embedRouteInTop = variant === 'half_horizontal'
  const { airlineName, flightCode } = formatFlightCode(f)

  // If we have progress data, use flex ratios to position the plane icon
  const hasProgress = f.progressPct != null
  const leftFlex = hasProgress ? Math.max(f.progressPct!, 2) : 1
  const rightFlex = hasProgress ? Math.max(100 - f.progressPct!, 2) : 1
  // Flown segment is solid only when we know progress; otherwise both sides use the remaining style (position unknown).
  // Remaining is dotted before departure and solid gray once airborne.
  const remainingClass = `route-line route-line-remaining${isInFlight(f) ? ' route-line--airborne' : ''}`
  const leftLineClass = hasProgress ? 'route-line route-line-flown' : remainingClass

  const depDev = deviationHtml(deviation(f.depDelayMin, f.schedDep), 'terse', 'route')
  const arrDev = deviationHtml(deviation(f.delayMin, f.schedEta), 'terse', 'route')
  const estimate = f.estimatedProgress && showProgressPct(f) ? `<span class="route-estimate">${f.progressPct}%</span>` : ''
  const routeHtml = !hasRoute(f)
    ? ''
    : `
    <div class="flight-route">
      <span class="route-end"><span class="route-code">${escapeHtml(f.depAirport || '---')}</span>${airportTime(f, false, 'route')}${depDev}</span>
      <span class="${leftLineClass}" style="flex: ${leftFlex};"></span>
      ${f.suspended ? '' : `<span class="route-plane">${planeSvg()}${estimate}</span>`}
      <span class="${remainingClass}" style="flex: ${rightFlex};"></span>
      <span class="route-end route-end--arr"><span class="route-code">${escapeHtml(f.arrAirport || '---')}</span>${airportTime(f, true, 'route')}${arrDev}</span>
    </div>`

  // Same info row as the full variant: countdown / landed time first, telemetry (alt + speed only —
  // heading isn't worth the width here) as secondary text when airborne.
  const primary = progressItem(f)
  const telemetry = telemetryParts(f, false)
  const aircraftStat =
    variant === 'half_horizontal' && f.aircraftModel !== '--'
      ? `<span class="stat-item flight-stat-aircraft">${escapeHtml(f.aircraftModel)}</span>`
      : ''
  const primaryStat = primary
    ? `<span class="stat-item${primary.past ? ' stat-item--past' : ''}"><span class="stat-label">${primary.label}</span> <span class="stat-value">${primary.value}</span></span>`
    : ''
  const telemetryStat = telemetry.length
    ? `<span class="stat-item stat-telemetry${f.airportInfo?.length ? ' airport-info' : ''}">${telemetrySpans(telemetry)}</span>`
    : ''
  const statsInner = `${aircraftStat}${primaryStat}${telemetryStat}`
  const statsHtml = showStats && statsInner ? `<div class="flight-stats">${statsInner}</div>` : ''

  // half_vertical reads top-down: route first (origin/destination/arrival), then the info row.
  const detailsBlock = embedRouteInTop ? '' : `<div class="flight-details">${routeHtml}${statsHtml}</div>`

  return `
  <div class="flight-card">
    <div class="flight-top${f.airlineIcao ? '' : ' flight-top--no-logo'}">
      ${logoHtml(f, baseUrl, assetVersion)}
      <div class="flight-meta">
        ${airlineName ? `<span class="airline-name${f.trackedTail ? ' airline-name--tail' : ''}">${escapeHtml(airlineName)}</span>` : ''}
        <span class="flight-number">${escapeHtml(flightCode)}</span>
        <span class="flight-status">${escapeHtml(f.status)}</span>
        ${f.aircraftModel === '--' ? '' : `<span class="flight-aircraft">${escapeHtml(f.aircraftModel)}</span>`}
      </div>
      ${embedRouteInTop ? routeHtml : ''}
      ${embedRouteInTop ? statsHtml : ''}
    </div>
    ${detailsBlock}
  </div>`
}

// Not found: there's no route or times to show, so just the identifier and the reason, centered.

function renderNotFoundMarkup(f: FlightDisplayData, variant: MarkupVariant): string {
  const { airlineName, flightCode } = formatFlightCode(f)
  const q = variant === 'quadrant'
  const codeSize = q ? 40 : variant === 'half_horizontal' ? 48 : 64
  const s = (px: number) => `calc(${px}px * var(--s, 1))`
  return `
<style>
  .flight-nf { --s: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; flex: 1; gap: ${s(q ? 4 : 8)}; font-family: 'IBM Plex Sans', 'SF Pro Text', 'Segoe UI', sans-serif; }
  .screen--lg .flight-nf { --s: 1.3; }
  .view--${variant}, .view--${variant} .layout { display: flex; flex-direction: column; flex: 1; width: 100%; }
  .nf-label { font-size: ${s(q ? 15 : 20)}; font-weight: 600; }
  .nf-code { font-size: ${s(codeSize)}; font-weight: 800; line-height: 1; }
  .nf-reason { font-size: ${s(q ? 18 : 24)}; font-weight: 700; margin-top: ${s(q ? 4 : 10)}; }
</style>
<div class="view view--${variant}">
  <div class="layout">
    <div class="flight-nf">
      ${airlineName ? `<span class="nf-label">${escapeHtml(airlineName)}</span>` : ''}
      <span class="nf-code">${escapeHtml(flightCode)}</span>
      <span class="nf-reason">${escapeHtml(f.status)}</span>
    </div>
  </div>
</div>

<div class="title_bar">
  <span class="title">Flight Tracker</span>
</div>
`.trim()
}

function renderEmptyMarkup(variant: MarkupVariant, message = 'Configure flights in settings'): string {
  const textSize = variant === 'quadrant' ? '20px' : '28px'
  return `
<style>
  /* TRMNL X scale-up: see renderMarkup for the rationale. */
  .flight-empty { --s: 1; font-size: calc(${textSize} * var(--s, 1)); font-weight: 600; padding: calc(40px * var(--s, 1)) 0; }
  .screen--lg .flight-empty { --s: 1.3; }
</style>
<div class="view view--${variant}">
  <div class="layout">
    <div class="columns">
      <div class="column">
        <div class="markdown" style="text-align:center;">
          <div class="flight-empty">
            ${escapeHtml(message)}
          </div>
        </div>
      </div>
    </div>
  </div>
</div>

<div class="title_bar">
  <span class="title">Flight Tracker</span>
</div>
`.trim()
}
