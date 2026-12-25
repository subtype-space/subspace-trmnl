import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import Database from 'better-sqlite3'

const dbPath = join(mkdtempSync(join(tmpdir(), 'trmnl-db-')), 'trmnl.sqlite')
process.env.PUBLIC_BASE_URL ??= 'http://localhost'
process.env.TRMNL_CLIENT_ID ??= 'test'
process.env.TRMNL_CLIENT_SECRET ??= 'test'
process.env.TRMNL_DB_PATH = dbPath
const { initTrmnlDB, pruneStaleTokens, upsertFlightSettings, getFlightSettingsByUuid } =
  await import('../../src/utils/dbConnector.js')

const DAY = 24 * 60 * 60 * 1000

describe('pruneStaleTokens', () => {
  it('removes tokens idle or never seen for 90+ days and keeps active ones', () => {
    initTrmnlDB()
    const now = Date.now()
    const db = new Database(dbPath)
    const insert = db.prepare(
      'insert into trmnl_connections (access_token_hash, created_at, last_seen_at, revoked_at) values (?, ?, ?, ?)'
    )
    insert.run('active', now - 400 * DAY, now - DAY, null)
    insert.run('idle', now - 200 * DAY, now - 100 * DAY, null)
    insert.run('never-seen-old', now - 100 * DAY, null, null)
    insert.run('never-seen-new', now - DAY, null, null)
    insert.run('revoked-recent', now - 200 * DAY, now - 100 * DAY, now - 10 * DAY)
    insert.run('revoked-old', now - 200 * DAY, now - 150 * DAY, now - 100 * DAY)

    pruneStaleTokens()

    const left = db.prepare('select access_token_hash from trmnl_connections order by 1').pluck().all()
    expect(left).toEqual(['active', 'never-seen-new', 'revoked-recent'])
  })

  it('removes settings whose connection has no live token', () => {
    const now = Date.now()
    const db = new Database(dbPath)
    db.exec('delete from trmnl_connections; delete from trmnl_settings; delete from trmnl_flight_settings')
    const token = db.prepare(
      'insert into trmnl_connections (access_token_hash, user_uuid, created_at, last_seen_at, revoked_at) values (?, ?, ?, ?, ?)'
    )
    token.run('live', 'live-uuid', now, now, null)
    token.run('uninstalled', 'gone-uuid', now, now, now)
    for (const uuid of ['live-uuid', 'gone-uuid', 'orphan-uuid']) {
      db.prepare('insert into trmnl_settings (user_uuid, updated_at) values (?, ?)').run(uuid, now)
      db.prepare('insert into trmnl_flight_settings (user_uuid, updated_at) values (?, ?)').run(uuid, now)
    }

    pruneStaleTokens()

    expect(db.prepare('select user_uuid from trmnl_settings').pluck().all()).toEqual(['live-uuid'])
    expect(db.prepare('select user_uuid from trmnl_flight_settings').pluck().all()).toEqual(['live-uuid'])
  })
})

describe('flight settings tail_numbers', () => {
  it('adds the column to a pre-existing table and round-trips it', async () => {
    const db = new Database(dbPath)
    db.exec(`drop table trmnl_flight_settings;
      create table trmnl_flight_settings (user_uuid text primary key, flight_numbers text, plugin_setting_id integer, updated_at integer not null);
      insert into trmnl_flight_settings (user_uuid, flight_numbers, updated_at) values ('old-uuid', 'UA804', 1)`)

    initTrmnlDB()
    await upsertFlightSettings({ user_uuid: 'old-uuid', tail_numbers: 'N12345' })

    expect(await getFlightSettingsByUuid('old-uuid')).toMatchObject({ flight_numbers: 'UA804', tail_numbers: 'N12345' })
  })
})

describe('closest-flight preferences', () => {
  it('moves the v1.22.0 rotation option to its own setting and leaves other users alone', async () => {
    const db = new Database(dbPath)
    const insert = db.prepare('insert into trmnl_flight_settings (user_uuid, preferences, updated_at) values (?, ?, 1)')
    const location = { lat: 38.95, lon: -77.46 }
    insert.run('old-nearby', JSON.stringify({ metric: true, rotation: 'nearby', location }))
    insert.run('old-pin', JSON.stringify({ rotation: 'pin', pinned: 'number:UA1' }))
    insert.run('old-none', null)

    initTrmnlDB()
    initTrmnlDB()

    expect((await getFlightSettingsByUuid('old-nearby'))?.preferences).toEqual({
      metric: true,
      location,
      nearby: true,
    })
    expect((await getFlightSettingsByUuid('old-pin'))?.preferences).toEqual({ rotation: 'pin', pinned: 'number:UA1' })
    expect((await getFlightSettingsByUuid('old-none'))?.preferences).toBeUndefined()
  })

  it('saves on and off, and keeps the setting on reinstall', async () => {
    const read = async () => (await getFlightSettingsByUuid('toggle'))?.preferences
    await upsertFlightSettings({ user_uuid: 'toggle', preferences: { nearby: true, location: { lat: 1, lon: 2 } } })
    await upsertFlightSettings({ user_uuid: 'toggle', plugin_setting_id: 7 })
    expect(await read()).toEqual({ nearby: true, location: { lat: 1, lon: 2 } })
    await upsertFlightSettings({ user_uuid: 'toggle', preferences: { nearby: false } })
    expect(await read()).toEqual({ nearby: false })
  })
})
