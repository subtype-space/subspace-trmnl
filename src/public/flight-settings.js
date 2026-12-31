{
  const form = document.querySelector('form')
  const { entry, flightNumbers, tailNumbers, rotation, pinned, nearby, location } = form.elements
  const count = document.querySelector('#count')
  const pills = document.querySelector('#pills')
  const error = document.querySelector('#entry-error')
  const locationError = document.querySelector('#location-error')
  const save = document.querySelector('.submit-btn')
  const saveError = document.querySelector('#save-error')
  const limit = Number(count.dataset.limit)

  function setSave(text, message = '') {
    save.textContent = text
    save.disabled = text === 'Saving...'
    saveError.textContent = message
    saveError.hidden = !message
  }
  const edited = () => setSave('Save settings')
  const keysOf = (input, type) =>
    input.value
      .split(',')
      .filter(Boolean)
      .map((id) => type + id)
  let entries = [...keysOf(flightNumbers, 'number:'), ...keysOf(tailNumbers, 'reg:')]
  const idOf = (key) => key.slice(key.indexOf(':') + 1)

  // Some US, Japanese and Korean tails also look like flight numbers (N12345 = "N1 2345"). Treat those as tails:
  // a flight caught by this can still be entered with its ICAO code. US tails never start with N0, so N0 stays a flight.
  // The server has a copy for when this script does not run: classifyEntry() in flightManageController.ts.
  function classify(id) {
    if (/^(N[1-9][0-9]{0,4}|(JA|HL)[0-9]{4})$/.test(id)) return 'reg:' + id
    // Two-character IATA or three-letter ICAO airline code, then the number.
    if (/^([A-Z]{2,3}|[A-Z][0-9]|[0-9][A-Z])[0-9]{1,4}$/.test(id)) return 'number:' + id
    // Tails need a dash or a digit (G-EUPO, N123AB), otherwise any short word would pass.
    if (/^([A-Z0-9]{1,2}-[A-Z0-9]{2,5}|[A-Z]{1,2}[0-9][A-Z0-9]{1,4})$/.test(id)) return 'reg:' + id
    return null
  }

  // Invalid entries become red pills. They are never saved and block saving until removed.
  let invalid = []

  function showErrors(extra = '') {
    const lines = invalid.map((id) => id + ' is not a valid ICAO/IATA code or tail number.')
    if (extra) lines.push(extra)
    error.textContent = lines.join('\n')
    error.hidden = !lines.length
  }

  // Turn typed text into pills. Entries over the limit stay in the input.
  function commit() {
    const over = []
    for (const raw of entry.value.split(/[,\n]/)) {
      const id = raw.replace(/\s+/g, '').toUpperCase()
      if (!id || invalid.includes(id) || entries.some((key) => idOf(key) === id)) continue
      const key = classify(id)
      if (!key) invalid.push(id)
      else if (entries.length < limit) entries.push(key)
      else over.push(id)
    }
    entry.value = over.join(', ')
    showErrors(over.length ? 'Maximum ' + limit + '.' : '')
    redraw()
    return !over.length && !invalid.length
  }

  function button(text, label, onclick) {
    const el = document.createElement('button')
    el.type = 'button'
    el.textContent = text
    el.setAttribute('aria-label', label)
    el.onclick = onclick
    return el
  }

  function redraw() {
    const ids = (type) =>
      entries
        .filter((key) => key.startsWith(type))
        .map(idOf)
        .join(',')
    flightNumbers.value = ids('number:')
    tailNumbers.value = ids('reg:')
    // The closest flight takes a turn too, on top of the saved flight limit
    const extra = nearby.checked ? 1 : 0
    count.textContent = entries.length + extra + ' / ' + (limit + extra)
    location.required = nearby.checked

    const selected = pinned.value
    pinned.replaceChildren(...entries.map((key) => new Option(idOf(key), key, false, key === selected)))
    document.querySelector('#pin').hidden = rotation.value !== 'pin' || !entries.length
    document.querySelector('#priority-hint').hidden = rotation.value !== 'active'

    const pill = (id, type, remove) => {
      const el = document.createElement('li')
      el.className = type
      el.append(
        id,
        button('×', 'Remove ' + id, () => {
          remove()
          edited()
          showErrors()
          redraw()
          entry.focus()
        })
      )
      return el
    }
    pills.hidden = !entries.length && !invalid.length && !extra
    pills.replaceChildren(
      ...entries.map((key) => pill(idOf(key), '', () => (entries = entries.filter((other) => other !== key)))),
      ...invalid.map((id) => pill(id, 'invalid', () => (invalid = invalid.filter((other) => other !== id)))),
      ...(extra ? [pill('Flights Overhead', 'overhead', () => (nearby.checked = false))] : [])
    )
  }

  entry.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && entry.value.trim()) {
      e.preventDefault()
      commit()
    }
  })
  // Mobile keyboards don't report the comma key reliably, so watch the text instead.
  entry.addEventListener('input', () => {
    if (entry.value.includes(',')) commit()
  })
  entry.addEventListener('change', commit)
  form.addEventListener('input', edited)
  form.addEventListener('submit', async (e) => {
    e.preventDefault()
    if (!commit()) {
      setSave('Save settings', error.textContent)
      error.hidden = true
      return
    }
    // The plugin would have nothing to show
    if (!entries.length && !nearby.checked) return setSave('Save settings', 'No flights added yet.')

    setSave('Saving...')
    let message = 'Not saved. Try again.'
    try {
      const body = new URLSearchParams(new FormData(form))
      const res = await fetch(form.action, { method: 'POST', body, redirect: 'manual' })
      // The server redirects only after it saves. An edit during the save puts the button back to "Save settings".
      if (res.type === 'opaqueredirect') return save.disabled && setSave('Saved')
      if (res.status === 401) message = 'Session expired. Reopen settings from TRMNL.'
      if (res.status === 400) {
        const page = new DOMParser().parseFromString(await res.text(), 'text/html')
        message = page.querySelector('#save-error')?.textContent || message
      }
    } catch {
      // Offline or the server is down
    }
    setSave('Save settings', message)
  })
  document.querySelector('#locate').addEventListener('click', () => {
    const show = (message) => {
      locationError.textContent = message
      locationError.hidden = !message
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        location.value = coords.latitude.toFixed(2) + ', ' + coords.longitude.toFixed(2)
        edited()
        show('')
      },
      () => show('Location unavailable. Enter it above.')
    )
  })
  nearby.addEventListener('change', redraw)
  rotation.addEventListener('input', redraw)
  redraw()
}
