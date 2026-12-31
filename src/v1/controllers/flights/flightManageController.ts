import { MAX_TRACKED, parseList, targetsFor } from '../../../integrations/aerodatabox/rotation.js'
import type { FlightPreferences } from '../../../types/aerodatabox/types.js'
import { RequestHandler } from 'express'
import escapeHtml from 'escape-html'
import { logger } from '../../../utils/logger.js'
import { getFlightSettingsByUuid, upsertFlightSettings } from '../../../utils/dbConnector.js'
import { wrapSettingsPage } from '../../../utils/settingsLayout.js'

const FLIGHT_PATTERN = /^[A-Z0-9]{2,3}\d{1,4}$/
const TAIL_PATTERN = /^[A-Z0-9]{1,2}-?[A-Z0-9]{1,5}$/

// Same rules as classify() in public/flight-settings.js. A test makes sure that the two agree.
export function classifyEntry(id: string): 'number' | 'reg' | null {
  if (/^(N[1-9][0-9]{0,4}|(JA|HL)[0-9]{4})$/.test(id)) return 'reg'
  if (/^([A-Z]{2,3}|[A-Z][0-9]|[0-9][A-Z])[0-9]{1,4}$/.test(id)) return 'number'
  if (/^([A-Z0-9]{1,2}-[A-Z0-9]{2,5}|[A-Z]{1,2}[0-9][A-Z0-9]{1,4})$/.test(id)) return 'reg'
  return null
}

// "38.95, -77.46" to coordinates, rounded to about 1 km. Null if invalid.
function parseLocation(raw: unknown): FlightPreferences['location'] | null {
  const match = typeof raw === 'string' && raw.trim().match(/^(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)$/)
  if (!match) return null
  const [lat, lon] = [Number(match[1]), Number(match[2])]
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null
  return { lat: Math.round(lat * 100) / 100, lon: Math.round(lon * 100) / 100 }
}

function renderSettingsPage(opts: {
  uuid: string
  jwt: string
  flightNumbers: string
  tailNumbers: string
  pluginSettingId?: number | null
  error?: string
  entry?: string // rejected flight text, shown again with an error
  locationInput?: string // rejected location text, shown again with an error
  preferences?: FlightPreferences
  saved?: boolean
}): string {
  const safeUuid = escapeHtml(opts.uuid)
  const safeJwt = escapeHtml(opts.jwt)

  const backLink = opts.pluginSettingId
    ? `<a class="back-link" href="https://trmnl.com/plugin_settings/${opts.pluginSettingId}/edit?force_refresh=true">← Back to TRMNL</a>`
    : ''

  const prefs = opts.preferences ?? {}
  const keys = targetsFor(opts.flightNumbers, opts.tailNumbers).map((t) => t.key)
  const empty = !keys.length && !prefs.nearby
  const saveError = [
    opts.error,
    opts.locationInput != null && 'Enter a valid latitude and longitude.',
    opts.saved && empty && 'No flights added yet.',
  ]
    .filter(Boolean)
    .join('\n')
  const body = `
    <style>
      label.field-label { display:block; }
      .label-hint { font-size:11px; font-weight:400; color:var(--text-muted); text-transform:none; letter-spacing:0; }
      select, #locate { color:var(--text); background:var(--input-bg); border:1px solid var(--border); border-radius:6px; padding:9px; font:inherit; }
      select { display:block; width:100%; margin:5px 0 12px; padding-right:34px; appearance:none; background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' fill='none' stroke='%2364748b' stroke-width='2'%3E%3Cpath d='M1 1l5 5 5-5'/%3E%3C/svg%3E"); background-repeat:no-repeat; background-position:right 12px center; }
      #locate { flex-shrink:0; cursor:pointer; }
      #count { float:right; }
      #pills:not([hidden]) { display:flex; flex-wrap:wrap; gap:6px; margin-bottom:8px; list-style:none; }
      #pills li { display:flex; align-items:center; padding-left:10px; background:var(--bg); border:1px solid var(--border); border-radius:999px; font-weight:600; overflow-wrap:anywhere; }
      #pills .invalid, #pills .invalid button { color:#ef4444; }
      #pills .invalid { border-color:#ef4444; background:rgba(239,68,68,0.08); }
      #pills .overhead { color:var(--text-muted); font-style:italic; font-weight:400; }
      #entry-error, #save-error { white-space:pre-line; }
      .submit-btn:disabled { opacity:0.7; cursor:default; }
      #pills button { padding:4px 10px 4px 6px; font:inherit; font-size:16px; line-height:1; color:var(--text-muted); background:none; border:0; cursor:pointer; }
      #pills button:hover { color:var(--accent); }
      .switch { display:flex; align-items:center; justify-content:space-between; gap:12px; cursor:pointer; }
      .switch input { appearance:none; flex-shrink:0; width:40px; height:24px; padding:3px; border-radius:999px; background:var(--text-muted); cursor:pointer; transition:background 0.15s; }
      .switch input::before { content:''; display:block; width:18px; height:18px; border-radius:50%; background:#fff; transition:transform 0.15s; }
      .switch input:checked { background:var(--accent); }
      .switch input:checked::before { transform:translateX(16px); }
      .switch input:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
      .location-label { display:block; margin-top:12px; }
      .location { display:flex; gap:8px; margin-top:5px; }
      #priority-hint { margin:-6px 0 14px; }
      .choices { display:flex; gap:12px; }
      .choices label { flex:1; }
    </style>
    <script defer src="/public/flight-settings.js?v=6"></script>
    <form method="POST" action="/v1/trmnl/flights/manage">
      <input type="hidden" name="uuid" value="${safeUuid}"/>
      <input type="hidden" name="jwt" value="${safeJwt}"/>

      <div class="card">
        <label class="field-label" for="entry">Flights <span class="label-hint">Flight or tail numbers</span> <span class="label-hint" id="count" aria-live="polite" data-limit="${MAX_TRACKED}"></span></label>
        <ul id="pills" hidden></ul>
        <input
          type="text"
          id="entry" name="entry"
          value="${escapeHtml(opts.entry ?? '')}"
          placeholder="Example: UA804 or N12345"
          autocomplete="off"
          autocorrect="off"
          autocapitalize="characters"
          spellcheck="false"
          enterkeyhint="done"
        />
        <input type="hidden" name="flightNumbers" value="${escapeHtml(opts.flightNumbers)}"/>
        <input type="hidden" name="tailNumbers" value="${escapeHtml(opts.tailNumbers)}"/>
        <p class="error" id="entry-error" role="alert" hidden></p>
      </div>
      <div class="card">
        <div class="field-label">Closest flight overhead</div>
        <label class="switch">
          Add to rotation
          <input type="checkbox" role="switch" name="nearby" value="1" ${prefs.nearby ? 'checked' : ''}/>
        </label>
        <label class="location-label" for="location">Location <span class="label-hint">Latitude, longitude</span></label>
        <div class="location">
          <input
            type="text"
            id="location" name="location"
            value="${escapeHtml(opts.locationInput ?? (prefs.location ? `${prefs.location.lat}, ${prefs.location.lon}` : ''))}"
            placeholder="38.95, -77.46"
            pattern="\\s*-?\\d{1,2}(\\.\\d+)?\\s*,\\s*-?\\d{1,3}(\\.\\d+)?\\s*"
            title="Latitude, longitude"
            autocomplete="off"
          />
          <button type="button" id="locate">Use my location</button>
        </div>
        <p class="error" id="location-error" role="alert" hidden></p>
        <p class="hint">Rounded to about 1 km and sent to adsb.lol.</p>
      </div>
      <div class="card">
        <div class="field-label">Display</div>
        <label>Show on refresh
          <select name="rotation">
            <option value="all">Rotate all</option>
            <option value="active" ${prefs.rotation === 'active' ? 'selected' : ''}>Prioritize active flights</option>
            <option value="pin" ${prefs.rotation === 'pin' ? 'selected' : ''}>Pin one flight</option>
          </select>
        </label>
        <label id="pin">Pinned flight
          <select name="pinned">${keys.map((key) => `<option value="${escapeHtml(key)}" ${prefs.pinned === key ? 'selected' : ''}>${escapeHtml(key.split(':')[1])}</option>`).join('')}</select>
        </label>
        <p class="hint" id="priority-hint" hidden>Active flights have priority and may display more often.</p>
        <div class="choices">
          <label>Units<select name="units"><option value="imperial">Feet and mph</option><option value="metric" ${prefs.metric ? 'selected' : ''}>Meters and km/h</option></select></label>
          <label>Airport time<select name="clock"><option value="24">24-hour</option><option value="12" ${prefs.twelveHour ? 'selected' : ''}>12-hour</option></select></label>
        </div>
      </div>

      <button class="submit-btn" type="submit" aria-live="polite">${opts.saved && !empty ? 'Saved' : 'Save settings'}</button>
      <p class="error" id="save-error" role="alert" ${saveError ? '' : 'hidden'}>${escapeHtml(saveError)}</p>
    </form>

    ${backLink}

    <div class="footer">
      <p>Data from <a href="https://aerodatabox.com" target="_blank" rel="noopener">AeroDataBox</a> and <a href="https://adsb.lol" target="_blank" rel="noopener">adsb.lol</a> (<a href="https://opendatacommons.org/licenses/odbl/1-0/" target="_blank" rel="noopener">ODbL</a>). Best coverage in the U.S., Canada and Europe.</p>
      <p style="margin-top:6px;">Live telemetry (speed, altitude, heading) may be unavailable for flights in areas with sparse ADS-B receiver coverage, such as over the Atlantic.</p>
      <p style="margin-top:6px;">
        Problems? <a href="mailto:andrew@subtype.space">andrew@subtype.space</a> |
        <a href="https://ko-fi.com/subtype" target="_blank" rel="noopener">Support this plugin on Ko-fi</a>
      </p>
    </div>
  `

  return wrapSettingsPage('Flight Tracker Settings', body)
}

export const flightManageGetController: RequestHandler = async (req, res) => {
  const uuid = req.query.uuid as string | undefined
  const jwt = req.query.jwt as string | undefined
  if (!uuid) {
    logger.warn('[AERO] Missing UUID in request for settings page')
    res.status(400).send('Bad Request - missing UUID')
    return
  }

  logger.info('[AERO] Displaying plugin settings page')
  const settings = await getFlightSettingsByUuid(uuid)

  res.type('text/html').send(
    renderSettingsPage({
      uuid,
      jwt: jwt ?? '',
      flightNumbers: settings?.flight_numbers ?? '',
      tailNumbers: settings?.tail_numbers ?? '',
      pluginSettingId: settings?.plugin_setting_id,
      preferences: settings?.preferences,
      saved: req.query.saved === '1',
    })
  )
}

export const flightManagePostController: RequestHandler = async (req, res) => {
  const uuid = req.body?.uuid
  if (typeof uuid !== 'string' || !uuid) {
    res.status(400).send('Bad Request - missing UUID')
    return
  }

  const jwt = req.body?.jwt ?? ''

  const rawFlights = typeof req.body?.flightNumbers === 'string' ? req.body.flightNumbers : ''
  const rawTails = typeof req.body?.tailNumbers === 'string' ? req.body.tailNumbers : ''
  const flights = parseList(rawFlights)
  const tails = parseList(rawTails)

  // flight-settings.js moves typed text into the two fields above. Text left here means that the script did not run.
  const entry = typeof req.body?.entry === 'string' ? req.body.entry.trim() : ''
  const badEntries: string[] = []
  for (const id of parseList(entry.replace(/\n/g, ','))) {
    if (flights.includes(id) || tails.includes(id)) continue
    const type = classifyEntry(id)
    ;(type === 'number' ? flights : type === 'reg' ? tails : badEntries).push(id)
  }
  const flightNumbers = flights.join(',')
  const tailNumbers = tails.join(',')

  const settings = await getFlightSettingsByUuid(uuid)

  const nearby = req.body.nearby === '1'
  const location = parseLocation(req.body.location)
  const keys = targetsFor(flightNumbers, tailNumbers).map((t) => t.key)
  const preferences: FlightPreferences = {
    metric: req.body.units === 'metric',
    twelveHour: req.body.clock === '12',
    rotation: req.body.rotation === 'active' ? 'active' : req.body.rotation === 'pin' && keys.length ? 'pin' : 'all',
    pinned: keys.includes(req.body.pinned) ? req.body.pinned : keys[0],
    nearby,
    location: location ?? undefined,
  }

  const invalid = [
    ...flights.filter((f) => !FLIGHT_PATTERN.test(f)),
    ...tails.filter((t) => !TAIL_PATTERN.test(t)),
    ...badEntries,
  ]
  const error = invalid.length
    ? invalid.map((id) => `${id} is not a valid ICAO/IATA code or tail number.`).join('\n')
    : flights.length + tails.length > MAX_TRACKED
      ? `Maximum ${MAX_TRACKED}.`
      : null
  const badLocation = !location && (nearby || !!req.body.location?.trim?.())
  const rejected = !!error || badLocation
  logger.info(
    `[AERO] ${rejected ? 'Rejected' : 'Saving'} user flight settings: flights=${flights.length} tails=${tails.length} nearby=${nearby ? 'on' : 'off'} leftoverEntry=${entry ? 'yes' : 'no'}`
  )
  if (rejected) {
    res
      .status(400)
      .type('text/html')
      .send(
        renderSettingsPage({
          uuid,
          jwt,
          flightNumbers: rawFlights,
          tailNumbers: rawTails,
          pluginSettingId: settings?.plugin_setting_id,
          preferences,
          error: error ?? undefined,
          entry,
          locationInput: badLocation ? String(req.body.location ?? '') : undefined,
        })
      )
    return
  }

  logger.debug(`[AERO] ${uuid} updated flights to ${flightNumbers}, tails to ${tailNumbers}`)

  await upsertFlightSettings({ user_uuid: uuid, flight_numbers: flightNumbers, tail_numbers: tailNumbers, preferences })

  // Land back on our own page (with the "Settings saved" banner) instead of bouncing
  // straight to trmnl.com — a save with no visible confirmation reads as broken.
  // getFlightSettingsByUuid.plugin_setting_id in the GET handler still supplies the
  // "← Back to TRMNL" link below the confirmation.
  const jwtParam = typeof jwt === 'string' && jwt ? `&jwt=${encodeURIComponent(jwt)}` : ''
  res.redirect(`/v1/trmnl/flights/manage?uuid=${encodeURIComponent(uuid)}${jwtParam}&saved=1`)
}
