import { MAX_TRACKED, parseList, targetsFor } from '../../../integrations/aerodatabox/rotation.js'
import type { FlightPreferences } from '../../../types/aerodatabox/types.js'
import { RequestHandler } from 'express'
import escapeHtml from 'escape-html'
import { logger } from '../../../utils/logger.js'
import { getFlightSettingsByUuid, upsertFlightSettings } from '../../../utils/dbConnector.js'
import { wrapSettingsPage } from '../../../utils/settingsLayout.js'

const FLIGHT_PATTERN = /^[A-Z0-9]{2,3}\d{1,4}$/
const TAIL_PATTERN = /^[A-Z0-9]{1,2}-?[A-Z0-9]{1,5}$/

function renderSettingsPage(opts: {
  uuid: string
  jwt: string
  flightNumbers: string
  tailNumbers: string
  pluginSettingId?: number | null
  error?: string
  preferences?: FlightPreferences
  saved?: boolean
}): string {
  const safeUuid = escapeHtml(opts.uuid)
  const safeJwt = escapeHtml(opts.jwt)

  const successHtml = opts.saved ? `<p class="success">Settings saved.</p>` : ''

  const backLink = opts.pluginSettingId
    ? `<a class="back-link" href="https://trmnl.com/plugin_settings/${opts.pluginSettingId}/edit?force_refresh=true">← Back to TRMNL</a>`
    : ''

  const prefs = opts.preferences ?? {}
  const order = targetsFor(opts.flightNumbers, opts.tailNumbers, prefs.order).map((t) => t.key)
  const body = `
    <style>
      label.field-label { display:block; }
      .label-hint { font-weight:400; text-transform:none; letter-spacing:0; }
      select, .track button { color:var(--text); background:var(--input-bg); border:1px solid var(--border); border-radius:6px; padding:9px; font:inherit; }
      select { display:block; width:100%; margin:5px 0 12px; padding-right:34px; appearance:none; background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' fill='none' stroke='%2364748b' stroke-width='2'%3E%3Cpath d='M1 1l5 5 5-5'/%3E%3C/svg%3E"); background-repeat:no-repeat; background-position:right 12px center; }
      .track { display:flex; align-items:center; gap:6px; padding:6px 0; border-bottom:1px solid var(--border); }
      .track strong { flex:1; overflow-wrap:anywhere; }
      .track button { min-width:36px; cursor:pointer; }
      .track button:disabled { opacity:.4; }
      #pills:not([hidden]) { display:flex; flex-wrap:wrap; gap:6px; margin-bottom:8px; list-style:none; }
      #pills li { display:flex; align-items:center; padding-left:10px; background:var(--bg); border:1px solid var(--border); border-radius:999px; font-weight:600; overflow-wrap:anywhere; }
      #pills .invalid, #pills .invalid button { color:#ef4444; }
      #pills .invalid { border-color:#ef4444; background:rgba(239,68,68,0.08); }
      #entry-error { white-space:pre-line; }
      #pills button { padding:4px 10px 4px 6px; font:inherit; font-size:16px; line-height:1; color:var(--text-muted); background:none; border:0; cursor:pointer; }
      #pills button:hover { color:var(--accent); }
      .choices { display:flex; gap:12px; }
      .choices label { flex:1; }
    </style>
    <script defer src="/public/flight-settings.js?v=2"></script>
    <form method="POST" action="/v1/trmnl/flights/manage">
      <input type="hidden" name="uuid" value="${safeUuid}"/>
      <input type="hidden" name="jwt" value="${safeJwt}"/>

      <div class="card">
        <label class="field-label" for="entry">Flights <span class="label-hint">Flight or tail numbers</span></label>
        <ul id="pills" hidden></ul>
        <input
          type="text"
          id="entry" name="entry"
          placeholder="UA804, DAL123, N12345"
          autocomplete="off"
          autocorrect="off"
          autocapitalize="characters"
          spellcheck="false"
          enterkeyhint="done"
        />
        <input type="hidden" name="flightNumbers" value="${escapeHtml(opts.flightNumbers)}"/>
        <input type="hidden" name="tailNumbers" value="${escapeHtml(opts.tailNumbers)}"/>
        <p class="error" id="entry-error" role="alert" ${opts.error ? '' : 'hidden'}>${escapeHtml(opts.error ?? '')}</p>
        ${successHtml}
      </div>
      <div class="card">
        <div class="field-label">Rotation <span id="count" aria-live="polite" data-limit="${MAX_TRACKED}"></span></div>
        <input type="hidden" name="order" value="${escapeHtml(order.join(','))}"/>
        <label>Show on refresh
          <select name="rotation">
            <option value="all">Rotate all</option>
            <option value="active" ${prefs.rotation === 'active' ? 'selected' : ''}>Prioritize active flights</option>
            <option value="pin" ${prefs.rotation === 'pin' ? 'selected' : ''}>Pin one flight</option>
          </select>
        </label>
        <label id="pin">Pinned flight
          <select name="pinned">${order.map((key) => `<option value="${escapeHtml(key)}" ${prefs.pinned === key ? 'selected' : ''}>${escapeHtml(key.split(':')[1])}</option>`).join('')}</select>
        </label>
        <div id="tracks"></div>
        <p class="hint" id="priority-hint" hidden>Active flights have priority and may display more often.</p>
      </div>
      <div class="card">
        <div class="field-label">Display</div>
        <div class="choices">
          <label>Units<select name="units"><option value="imperial">Feet and mph</option><option value="metric" ${prefs.metric ? 'selected' : ''}>Meters and km/h</option></select></label>
          <label>Airport time<select name="clock"><option value="24">24-hour</option><option value="12" ${prefs.twelveHour ? 'selected' : ''}>12-hour</option></select></label>
        </div>
      </div>

      <button class="submit-btn" type="submit">Save settings</button>
    </form>

    ${backLink}

    <div class="footer">
      <p>Data from <a href="https://aerodatabox.com" target="_blank" rel="noopener">AeroDataBox</a>. Best coverage in the U.S., Canada and Europe.</p>
      <p style="margin-top:6px;">Live telemetry (speed, altitude, heading) may be unavailable for flights in areas with sparse ADS-B receiver coverage, such as over the Atlantic.</p>
      <p style="margin-top:6px;">
        Problems? <a href="mailto:andrew@subtype.space">andrew@subtype.space</a> ·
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

  logger.info('[AERO] Saving user flight settings')
  const rawFlights = typeof req.body?.flightNumbers === 'string' ? req.body.flightNumbers : ''
  const rawTails = typeof req.body?.tailNumbers === 'string' ? req.body.tailNumbers : ''
  const flights = parseList(rawFlights)
  const tails = parseList(rawTails)

  const settings = await getFlightSettingsByUuid(uuid)

  const order = typeof req.body.order === 'string' ? req.body.order.split(',') : []
  const keys = targetsFor(rawFlights, rawTails, order).map((t) => t.key)
  const preferences: FlightPreferences = {
    metric: req.body.units === 'metric',
    twelveHour: req.body.clock === '12',
    rotation: req.body.rotation === 'active' ? 'active' : req.body.rotation === 'pin' && keys.length ? 'pin' : 'all',
    pinned: keys.includes(req.body.pinned) ? req.body.pinned : keys[0],
    order: keys,
  }

  const invalid = [...flights.filter((f) => !FLIGHT_PATTERN.test(f)), ...tails.filter((t) => !TAIL_PATTERN.test(t))]
  const error = invalid.length
    ? invalid.map((id) => `${id} is not a valid ICAO/IATA code or tail number.`).join('\n')
    : flights.length + tails.length > MAX_TRACKED
      ? `Maximum ${MAX_TRACKED}.`
      : null
  if (error) {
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
          error,
        })
      )
    return
  }

  const flightNumbers = flights.join(',')
  const tailNumbers = tails.join(',')
  logger.debug(`[AERO] ${uuid} updated flights to ${flightNumbers}, tails to ${tailNumbers}`)

  await upsertFlightSettings({ user_uuid: uuid, flight_numbers: flightNumbers, tail_numbers: tailNumbers, preferences })

  // Land back on our own page (with the "Settings saved" banner) instead of bouncing
  // straight to trmnl.com — a save with no visible confirmation reads as broken.
  // getFlightSettingsByUuid.plugin_setting_id in the GET handler still supplies the
  // "← Back to TRMNL" link below the confirmation.
  const jwtParam = typeof jwt === 'string' && jwt ? `&jwt=${encodeURIComponent(jwt)}` : ''
  res.redirect(`/v1/trmnl/flights/manage?uuid=${encodeURIComponent(uuid)}${jwtParam}&saved=1`)
}
