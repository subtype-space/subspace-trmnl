import type { FlightDisplayData } from '../../types/aerodatabox/types.js'
import type { MarkupVariant } from '../../types/trmnl/types.js'
import escapeHtml from 'escape-html'
import { buildGlobeSvg, buildNearbySvg } from './globe.js'
import { flightStyles } from './styles.js'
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
  if (!flight) {
    return renderEmptyMarkup(variant, emptyMessage)
  }
  if (flight.notFound || flight.status === 'Data unavailable') {
    return renderNotFoundMarkup(flight, variant)
  }

  const freshness = flight.stale ? 'Last known data' : 'Updated'
  const lastUpdated = flight.lastUpdated === '--' ? (flight.stale ? freshness : '') : freshness + ' ' + flight.lastUpdated
  const updated = flight.nearby ? (flight.nearby.seen ?? '') : lastUpdated
  const flightCards = renderFlightCard(flight, variant, baseUrl, assetVersion)

  return `
${flightStyles(variant)}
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
  <span class="instance">${escapeHtml(updated)}</span>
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

// Null when there is no map for this flight. Airport labels do not fit in the quadrant.
function mapSvg(f: FlightDisplayData, variant: MarkupVariant): string | null {
  const routeSvg =
    f.route && f.progressPct != null && variant !== 'quadrant'
      ? buildGlobeSvg(
          f.route,
          {
            from: escapeHtml(f.depAirport),
            to: escapeHtml(f.arrAirport),
            progressPct: f.progressPct,
            pctLabel: showProgressPct(f) ? `${f.progressPct}%` : undefined,
          },
          variant
        )
      : null
  return routeSvg ?? (f.nearby ? buildNearbySvg(f.nearby, variant) : null)
}

function mapCard(f: FlightDisplayData, variant: MarkupVariant): string {
  const airport = (arrival: boolean) => {
    const dev = arrival ? deviation(f.delayMin, f.schedEta) : deviation(f.depDelayMin, f.schedDep)
    return `<div class="globe-code">${escapeHtml((arrival ? f.arrAirport : f.depAirport) || '---')}</div>
        ${airportTime(f, arrival, 'globe')}
        ${dev ? `<div class="globe-deviation"><b>${dev.delta}</b>${variant === 'full' ? ` ${dev.sched}` : ''}</div>` : ''}`
  }
  const reading = (label: string, value: string, unit: string) =>
    `<div class="globe-label">${label}</div><div class="globe-value">${escapeHtml(value)} ${unit}</div>`
  const [start, end, telemetry] = hasRoute(f)
    ? [airport(false), airport(true), telemetryParts(f, false)]
    : [
        reading('ALTITUDE', f.altitudeFt, f.metric ? 'm' : 'ft'),
        reading('SPEED', f.speedMph, f.metric ? 'km/h' : 'mph'),
        f.heading === '--' ? [] : [`Heading ${escapeHtml(f.heading)}`],
      ]
  const primary = f.nearby ? { label: 'SPOTTED', value: escapeHtml(f.nearby.where) } : progressItem(f)
  return `<div class="globe-card">
      <div class="globe-end">${start}</div>
      <div class="globe-center">
        ${primary ? `<div class="globe-label">${primary.label}</div><div class="globe-value">${primary.value}</div>` : ''}
        ${telemetry.length ? `<div class="globe-telemetry${f.airportInfo?.length ? ' airport-info' : ''}">${telemetrySpans(telemetry)}</div>` : ''}
      </div>
      <div class="globe-end globe-end--arr">${end}</div>
    </div>`
}

function metaHtml(f: FlightDisplayData, variant: MarkupVariant): string {
  const { airlineName, flightCode } = formatFlightCode(f)
  const adherence =
    variant === 'full' && f.delayString ? ` <span class="flight-adherence">· ${escapeHtml(f.delayString)}</span>` : ''
  return `<div class="flight-meta">
        ${airlineName ? `<span class="airline-name${f.trackedTail ? ' airline-name--tail' : ''}">${escapeHtml(airlineName)}</span>` : ''}
        <span class="flight-number">${escapeHtml(flightCode)}</span>
        <span class="flight-status">${escapeHtml(f.status)}${adherence}</span>
        ${f.aircraftModel === '--' ? '' : `<span class="flight-aircraft">${escapeHtml(f.aircraftModel)}</span>`}
      </div>`
}

function renderMapCard(f: FlightDisplayData, variant: MarkupVariant, map: string, header: string): string {
  if (variant === 'full' || variant === 'half_vertical') {
    return `
  <div class="flight-card flight-card--globe">
    ${header}
    ${map}
    ${mapCard(f, variant)}
  </div>`
  }
  const info =
    variant === 'half_horizontal'
      ? `${header}${mapCard(f, variant)}`
      : `${metaHtml(f, variant)}
      <div><div class="globe-label">SPOTTED</div><div class="globe-value">${escapeHtml(f.nearby?.where)}</div></div>
      <div class="split-foot">${hasRoute(f) ? `${escapeHtml(f.depAirport || '---')} → ${escapeHtml(f.arrAirport || '---')}` : telemetrySpans(telemetryParts(f, false))}</div>`
  return `
  <div class="flight-card flight-card--split">
    <div class="split-info">${info}</div>
    <div class="map-frame">${map}</div>
  </div>`
}

function renderArcCard(f: FlightDisplayData, header: string): string {
  // One info row in every state: the countdown / landed time leads, live telemetry trails as
  // secondary text when airborne. Keeps outbound and return legs structurally identical.
  const primary = progressItem(f)
  const telemetry = telemetryParts(f, true)
  const primaryHtml = primary
    ? `<span class="info-primary${primary.past ? ' info-primary--past' : ''}"><span class="info-label">${primary.label}</span><span class="info-value">${primary.value}</span></span>`
    : ''
  const telemetryHtml = telemetry.length
    ? `<span class="info-telemetry${f.airportInfo?.length ? ' airport-info' : ''}">${telemetrySpans(telemetry)}</span>`
    : ''
  const showInfo = primaryHtml !== '' || telemetryHtml !== ''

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
  <div class="flight-card">
    ${header}
    ${arcHtml}
    ${showInfo ? `<div class="flight-info">${primaryHtml}${telemetryHtml}</div>` : ''}
  </div>`
}

function renderFlightCard(f: FlightDisplayData, variant: MarkupVariant, baseUrl: string, assetVersion?: string): string {
  const header = (extra = '') => `<div class="flight-top${f.airlineIcao ? '' : ' flight-top--no-logo'}">
      ${logoHtml(f, baseUrl, assetVersion)}
      ${metaHtml(f, variant)}
      ${extra}
    </div>`
  const map = mapSvg(f, variant)
  if (map) return renderMapCard(f, variant, map, header())
  if (variant === 'full') return renderArcCard(f, header())

  const showStats = variant !== 'quadrant'
  const embedRouteInTop = variant === 'half_horizontal'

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
  const routeHtml = `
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
    ${header(embedRouteInTop ? routeHtml + statsHtml : '')}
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
