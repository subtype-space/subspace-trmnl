import type { FlightPreferences, SearchBy } from '../../types/aerodatabox/types.js'

export const MAX_TRACKED = 20

export function parseList(raw = '') {
  return [
    ...new Set(
      raw
        .split(',')
        .map((s) => s.replace(/\s+/g, '').toUpperCase())
        .filter(Boolean)
    ),
  ]
}

// The closest flight overhead takes one normal turn, after the saved flights
export const NEARBY = { id: '', searchBy: 'callsign' as SearchBy, key: 'nearby' }

export function targetsFor(numbers: string, tails: string) {
  return [
    ...parseList(numbers).map((id) => ({ id, searchBy: 'number' as SearchBy, key: 'number:' + id })),
    ...parseList(tails).map((id) => ({ id, searchBy: 'reg' as SearchBy, key: 'reg:' + id })),
  ]
}

type Cursor = { signature: string; weights: number[]; at: number }
export class Rotation {
  private cursors = new Map<string, Cursor>()

  prune() {
    for (const [id, state] of this.cursors) if (Date.now() - state.at > 86400000) this.cursors.delete(id)
  }

  pick(user: string, targets: ReturnType<typeof targetsFor>, prefs: FlightPreferences, priority: (key: string) => boolean) {
    if (prefs.rotation === 'pin') {
      // A pinned flight shows every time, or takes turns with the closest flight when that is on
      const pinned = targets.find((t) => t.key === prefs.pinned) ?? targets[0]
      targets = targets.filter((t) => t === pinned || t === NEARBY)
    }
    const signature = JSON.stringify([prefs.rotation, ...targets.map((t) => t.key)])
    let state = this.cursors.get(user)
    if (!state || state.signature !== signature) {
      state = { signature, weights: targets.map(() => 0), at: Date.now() }
      this.cursors.set(user, state)
    }
    state.at = Date.now()
    // Smooth weighted round robin. Each target accrues a turn, or two when
    // active. Charge the selected target the total so other entries catch up.
    let total = 0
    let selected = 0
    targets.forEach((target, i) => {
      const weight = prefs.rotation === 'active' && priority(target.key) ? 2 : 1
      total += weight
      state.weights[i] += weight
      if (state.weights[i] > state.weights[selected]) selected = i
    })
    state.weights[selected] -= total
    return targets[selected]
  }
}
