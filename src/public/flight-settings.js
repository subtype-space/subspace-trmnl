{
  const form = document.querySelector('form')
  const { flightNumbers, tailNumbers, rotation, pinned, order } = form.elements
  const count = document.querySelector('#count')
  const tracks = document.querySelector('#tracks')
  const duration = document.querySelector('#duration')
  const keys = (input, type) =>
    input.value
      .split(',')
      .map((s) => s.replace(/\s+/g, '').toUpperCase())
      .filter(Boolean)
      .map((id) => type + ':' + id)
  function redraw() {
    const entries = [...new Set([...keys(flightNumbers, 'number'), ...keys(tailNumbers, 'reg')])]
    const previous = order.value.split(',')
    const rank = (key) => (previous.includes(key) ? previous.indexOf(key) : Infinity)
    entries.sort((a, b) => rank(a) - rank(b))
    order.value = entries.join(',')
    const selected = pinned.value
    pinned.replaceChildren()
    tracks.replaceChildren()
    const n = entries.length
    count.textContent = n + ' / ' + count.dataset.limit
    count.classList.toggle('error', n > Number(count.dataset.limit))
    document.querySelector('#pin').hidden = rotation.value !== 'pin' || !n
    const minutes = n * 15
    duration.textContent = !n
      ? 'Add a flight or registration above.'
      : rotation.value === 'pin'
        ? 'Only the pinned flight appears until you change this setting.'
        : rotation.value === 'active'
          ? 'Active and soon-departing flights get extra turns as data becomes available. Other flights still rotate.'
          : 'At 15 minutes per refresh, each flight appears every ' +
            (minutes >= 60 ? Math.floor(minutes / 60) + 'h' + (minutes % 60 ? ' ' : '') : '') +
            (minutes % 60 ? (minutes % 60) + 'm' : '') +
            '.'
    entries.forEach((key, i) => {
      const [type, id] = key.split(':')
      const name = type === 'reg' ? 'Tail ' + id : id
      pinned.add(new Option(name, key, false, key === selected))
      const row = document.createElement('div')
      row.className = 'track'
      const label = document.createElement('strong')
      label.textContent = name
      row.append(label)
      function button(text, action, disabled, move) {
        const button = document.createElement('button')
        button.type = 'button'
        button.textContent = text
        button.setAttribute('aria-label', action + ' ' + name)
        button.disabled = disabled
        button.onclick = () => {
          entries.splice(i, 1)
          if (move) entries.splice(i + move, 0, key)
          order.value = entries.join(',')
          const values = (prefix) =>
            entries
              .filter((k) => k.startsWith(prefix))
              .map((k) => k.split(':')[1])
              .join(', ')
          flightNumbers.value = values('number:')
          tailNumbers.value = values('reg:')
          redraw()
          tracks.children[Math.min(i + move, entries.length - 1)]?.querySelector('button:enabled')?.focus()
        }
        row.append(button)
      }
      button('↑', 'Move up', !i, -1)
      button('↓', 'Move down', i === n - 1, 1)
      button('Remove', 'Remove', false, 0)
      tracks.append(row)
    })
  }
  for (const input of [flightNumbers, tailNumbers, rotation]) input.addEventListener('input', redraw)
  redraw()
}
