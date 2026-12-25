{
  const form = document.querySelector('form')
  const { entry, flightNumbers, tailNumbers, rotation, pinned, order, location } = form.elements
  const count = document.querySelector('#count')
  const pills = document.querySelector('#pills')
  const tracks = document.querySelector('#tracks')
  const error = document.querySelector('#entry-error')
  const locationError = document.querySelector('#location-error')
  const limit = Number(count.dataset.limit)
  let entries = order.value.split(',').filter(Boolean)

  const idOf = (key) => key.slice(key.indexOf(':') + 1)

  // Some US, Japanese and Korean tails also look like flight numbers (N12345 = "N1 2345"). Treat those as tails:
  // a flight caught by this can still be entered with its ICAO code. US tails never start with N0, so N0 stays a flight.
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
    const n = entries.length
    const ids = (type) =>
      entries
        .filter((key) => key.startsWith(type))
        .map(idOf)
        .join(',')
    order.value = entries.join(',')
    flightNumbers.value = ids('number:')
    tailNumbers.value = ids('reg:')
    count.textContent = n + ' / ' + limit

    const selected = pinned.value
    pinned.replaceChildren(...entries.map((key) => new Option(idOf(key), key, false, key === selected)))
    document.querySelector('#pin').hidden = rotation.value !== 'pin' || !n
    document.querySelector('#priority-hint').hidden = rotation.value !== 'active'

    const pill = (id, isInvalid) => {
      const el = document.createElement('li')
      el.classList.toggle('invalid', isInvalid)
      el.append(
        id,
        button('×', 'Remove ' + id, () => {
          entries = entries.filter((key) => idOf(key) !== id)
          invalid = invalid.filter((other) => other !== id)
          showErrors()
          redraw()
          entry.focus()
        })
      )
      return el
    }
    // A disabled field isn't validated or sent, so a half-typed location can't block saving in other modes.
    const nearby = rotation.value === 'nearby'
    document.querySelector('#nearby').hidden = !nearby
    location.disabled = !nearby
    location.required = nearby

    pills.hidden = !n && !invalid.length
    pills.replaceChildren(...entries.map((key) => pill(idOf(key), false)), ...invalid.map((id) => pill(id, true)))

    // Order only matters with something to reorder.
    tracks.replaceChildren(
      ...(n < 2 || nearby ? [] : entries).map((key, i) => {
        const row = document.createElement('div')
        row.className = 'track'
        const label = document.createElement('strong')
        label.textContent = idOf(key)
        const move = (by) => () => {
          entries.splice(i, 1)
          entries.splice(i + by, 0, key)
          redraw()
          tracks.children[i + by].querySelector('button:enabled').focus()
        }
        const up = button('↑', 'Move up ' + idOf(key), move(-1))
        const down = button('↓', 'Move down ' + idOf(key), move(1))
        up.disabled = !i
        down.disabled = i === n - 1
        row.append(label, up, down)
        return row
      })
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
  form.addEventListener('submit', (e) => {
    if (commit()) return
    e.preventDefault()
    entry.focus()
  })
  document.querySelector('#locate').addEventListener('click', () => {
    const show = (message) => {
      locationError.textContent = message
      locationError.hidden = !message
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        location.value = coords.latitude.toFixed(2) + ', ' + coords.longitude.toFixed(2)
        show('')
      },
      () => show('Location unavailable. Enter it above.')
    )
  })
  rotation.addEventListener('input', redraw)
  redraw()
}
