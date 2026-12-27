import type { FlightPreferences, UsageEvent } from '../types/aerodatabox/types.js'
/**
 * I don't feel like messing around with postgres right now, so a file based lightweight db will do for now
 * If it's running in HA, then using postgres would be the better option
 * // TODO: implement postgres with support for rapid dev
 * also todo, stop switching back and forth on comment conventions
 */
import { mkdirSync } from 'fs'
import { dirname } from 'path'
import Database from 'better-sqlite3'
import { config } from '../config.js'
import { logger } from './logger.js'
const DB_PATH = config.trmnl.dbPath

// to do - i dont like this in this file
export type TrmnlSettings = {
  user_uuid: string
  primary_line?: string | null
  lines?: string | null
  crass_level?: number | null
  plugin_setting_id?: number | null
}

export type TrmnlFlightSettings = {
  user_uuid: string
  flight_numbers?: string | null
  tail_numbers?: string | null
  preferences?: FlightPreferences
  plugin_setting_id?: number | null
}

// Let this file manage the lifecycle of the db
let db: Database.Database | null = null
function getDb(): Database.Database {
  if (!db) {
    mkdirSync(dirname(DB_PATH), { recursive: true })
    db = new Database(DB_PATH)
    // With WAL, a power loss can drop the last few writes but does not corrupt the DB.
    // Recent writes stay in the `-wal` file, so a backup must include it.
    db.pragma('journal_mode = WAL')
    db.pragma('synchronous = NORMAL')
  }
  return db
}

// Compiling SQL costs more than running it, so compile each statement one time.
// Only pass fixed SQL here: each different string stays in memory.
const statements = new Map<string, Database.Statement>()
function prepare(sql: string): Database.Statement {
  let statement = statements.get(sql)
  if (!statement) {
    statement = getDb().prepare(sql)
    statements.set(sql, statement)
  }
  return statement
}

// Am I smart? Extensible maybe? Time will tell
// multiple init functions maybe?
export function initTrmnlDB() {
  logger.info('[ DB ] Init DB')
  const db = getDb()
  db.exec(`
  create table if not exists flight_usage (
    day text not null, provider text not null, event text not null, count integer not null,
    primary key(day, provider, event)
  );
  create table if not exists trmnl_connections (
    access_token_hash text primary key,
    user_uuid text,
    created_at integer not null,
    last_seen_at integer,
    revoked_at integer
  );
  create table if not exists trmnl_settings (
    user_uuid text primary key,
    primary_line text,
    lines text,
    plugin_setting_id integer,
    crass_level integer default 0,
    updated_at integer not null
  );
  create table if not exists trmnl_flight_settings (
    user_uuid text primary key,
    flight_numbers text,
    tail_numbers text,
    plugin_setting_id integer,
    updated_at integer not null
  );
`)
  const flightCols = db.prepare('pragma table_info(trmnl_flight_settings)').all() as { name: string }[]
  if (!flightCols.some(c => c.name === 'preferences')) db.exec('alter table trmnl_flight_settings add column preferences text')
  if (!flightCols.some((c) => c.name === 'tail_numbers')) db.exec('alter table trmnl_flight_settings add column tail_numbers text')
  // v1.22.0 stored closest-flight mode as a rotation option. It is now its own setting.
  db.exec(`
    update trmnl_flight_settings
    set preferences = json_set(json_remove(preferences, '$.rotation'), '$.nearby', json('true'))
    where preferences like '%"rotation":"nearby"%'
  `)
}

// Everything below here is beyond me - like I know what's going on, but the syntax...
export async function storeTrmnlToken(tokenHash: string) {
  logger.info('[ DB ] Storing token')
  prepare(
    `
    insert or ignore into trmnl_connections
      (access_token_hash, created_at)
    values (?, ?)
  `
  ).run(tokenHash, Date.now())
}

// access tokens are sha256 hashed before storage in DB for security
// this checks if we've seen this hash before
export async function isKnownTokenHash(tokenHash: string): Promise<boolean> {
  logger.debug('[ DB ] Check if we know this incoming token hash')
  const row = prepare(
    `
    select revoked_at from trmnl_connections
    where access_token_hash = ?
  `
  ).get(tokenHash) as { revoked_at?: number | null } | undefined

  // Basically, if we know this person, the row should exist and revoked_at field shouldn't exist
  return !!row && row.revoked_at == null
}

// Update the last_seen_at timestamp for a given token hash
export async function touchTrmnlToken(tokenHash: string) {
  logger.debug('[ DB ] Refreshing user token')
  prepare(
    `
    update trmnl_connections
    set last_seen_at = ?
    where access_token_hash = ?
  `
  ).run(Date.now(), tokenHash)
}

// based on the access token (unique to user + plugin, hashed) get the user uuid that's bound to it, if any
export function getUserUuidByTokenHash(tokenHash: string): string | null {
  logger.debug('[ DB ] Retrieving UUID for hash: ', tokenHash)
  const row = prepare(
    `
      select user_uuid
      from trmnl_connections
      where access_token_hash = ?
    `
  ).get(tokenHash) as { user_uuid: string | null } | undefined
  
  return row?.user_uuid ?? null
}

// Holding a valid, recognized access token is the actual proof of identity here (see requireTrmnlAuth),
// so a fresh install_success call is trusted to (re)bind the uuid rather than being locked to whatever was first recorded.
export function bindUserUuidToToken(tokenHash: string, userUuid: string) {
  logger.info(`[ DB ] Binding user to ${tokenHash}`)
  prepare(
    `
    update trmnl_connections
    set user_uuid = ?
    where access_token_hash = ?
  `
  ).run(userUuid, tokenHash)
}

// remove outdated hashed access tokens from the database (revoked or stale), then settings left without a live token
export function pruneStaleTokens() {
  const now = Date.now()
  const ninetyDaysMs = 90 * 24 * 60 * 60 * 1000

  const { changes: revokedPruned } = prepare(
    `
    delete from trmnl_connections
    where revoked_at is not null
      and revoked_at < ?
  `
  ).run(now - ninetyDaysMs)

  // stale = not revoked, but not seen in 90 days (or never seen at all, e.g. install never completed)
  const { changes: stalePruned } = prepare(
    `
    delete from trmnl_connections
    where revoked_at is null
      and coalesce(last_seen_at, created_at) < ?
  `
  ).run(now - ninetyDaysMs)

  // user_uuid is per plugin connection, so settings with no live token left belong to an uninstalled or abandoned connection
  let settingsPruned = 0
  for (const table of ['trmnl_settings', 'trmnl_flight_settings']) {
    settingsPruned += prepare(
      `
      delete from ${table}
      where user_uuid not in (
        select user_uuid from trmnl_connections
        where revoked_at is null and user_uuid is not null
      )
    `
    ).run().changes
  }

  logger.info(
    `[ DB ] Token cleanup: removed ${revokedPruned} revoked, ${stalePruned} stale, ${settingsPruned} orphaned settings`
  )
}

export async function revokeByUserUuid(userUuid: string) {
  logger.info('[ DB ] Revoking by user UUID...')
  prepare(
    `
    update trmnl_connections
    set revoked_at = ?
    where user_uuid = ?
  `
  ).run(Date.now(), userUuid)
}

// TODO: Refactor this
export async function getSettingsByUuid(userUuid: string): Promise<TrmnlSettings | null> {
  logger.info(`[ DB ] Getting WMATA settings for UUID: ${userUuid}`)
  const row = prepare(
    `
      select user_uuid, primary_line, lines, plugin_setting_id, crass_level, updated_at
      from trmnl_settings
      where user_uuid = ?
    `
  ).get(userUuid) as
    | {
        user_uuid: string
        primary_line: string | null
        lines: string | null
        plugin_setting_id: number | null
        crass_level: number | null
        updated_at: number
      }
    | undefined

  if (!row) return null

  return {
    user_uuid: row.user_uuid,
    primary_line: row.primary_line,
    lines: row.lines,
    plugin_setting_id: row.plugin_setting_id,
    crass_level: row.crass_level,
  }
}

// Insert or update settings (upsert)
export async function upsertSettings(input: TrmnlSettings) {
  const userUuid = input.user_uuid
  const primaryLine = input.primary_line ?? null
  const lines = input.lines ?? null
  const pluginSettingId = input.plugin_setting_id ?? null
  const crassLevel = input.crass_level ?? 0

  prepare(
    `
    insert into trmnl_settings (
      user_uuid, primary_line, lines, plugin_setting_id, crass_level, updated_at
    )
    values (?, ?, ?, ?, ?, ?)
    on conflict(user_uuid) do update set
      primary_line = coalesce(excluded.primary_line, trmnl_settings.primary_line),
      lines = coalesce(excluded.lines, trmnl_settings.lines),
      plugin_setting_id = coalesce(excluded.plugin_setting_id, trmnl_settings.plugin_setting_id),
      crass_level = excluded.crass_level,
      updated_at = excluded.updated_at
  `
  ).run(userUuid, primaryLine, lines, pluginSettingId, crassLevel, Date.now())
}

// Flight settings
// TODO: Refactor this
export async function getFlightSettingsByUuid(userUuid: string): Promise<TrmnlFlightSettings | null> {
  logger.info(`[ DB ] Getting flight settings for UUID: ${userUuid}`)
  const row = prepare(
    `
      select user_uuid, flight_numbers, tail_numbers, preferences, plugin_setting_id, updated_at
      from trmnl_flight_settings
      where user_uuid = ?
    `
  ).get(userUuid) as
    | {
        user_uuid: string
        flight_numbers: string | null
        tail_numbers: string | null
        preferences: string | null
        plugin_setting_id: number | null
        updated_at: number
      }
    | undefined

  if (!row) return null

  return {
    user_uuid: row.user_uuid,
    flight_numbers: row.flight_numbers,
    tail_numbers: row.tail_numbers,
    preferences: row.preferences ? JSON.parse(row.preferences) : undefined,
    plugin_setting_id: row.plugin_setting_id,
  }
}

export async function upsertFlightSettings(input: TrmnlFlightSettings) {
  const userUuid = input.user_uuid
  const flightNumbers = input.flight_numbers ?? null
  const tailNumbers = input.tail_numbers ?? null
  const pluginSettingId = input.plugin_setting_id ?? null

  prepare(
    `
    insert into trmnl_flight_settings (
      user_uuid, flight_numbers, tail_numbers, preferences, plugin_setting_id, updated_at
    )
    values (?, ?, ?, ?, ?, ?)
    on conflict(user_uuid) do update set
      preferences = coalesce(excluded.preferences, trmnl_flight_settings.preferences),
      flight_numbers = coalesce(excluded.flight_numbers, trmnl_flight_settings.flight_numbers),
      tail_numbers = coalesce(excluded.tail_numbers, trmnl_flight_settings.tail_numbers),
      plugin_setting_id = coalesce(excluded.plugin_setting_id, trmnl_flight_settings.plugin_setting_id),
      updated_at = excluded.updated_at
  `
  ).run(userUuid, flightNumbers, tailNumbers, input.preferences ? JSON.stringify(input.preferences) : null, pluginSettingId, Date.now())
}

export function checkDatabase() {
  prepare('select preferences from trmnl_flight_settings limit 1').get()
}

// Closest-flight lookups sent today (UTC)
export function nearbyLookupsToday(): number {
  return prepare("select coalesce(sum(count), 0) from flight_usage where day = ? and event = 'nearby'")
    .pluck()
    .get(new Date().toISOString().slice(0, 10)) as number
}

let warnedMonth = ''
export function recordFlightUsage(event: UsageEvent) {
  const { provider, monthlyUnits } = config.aerodatabox
  const now = new Date()
  const day = now.toISOString().slice(0, 10)
  const month = day.slice(0, 7)
  try {
    prepare(`insert into flight_usage values (?, ?, ?, 1)
      on conflict(day, provider, event) do update set count = count + 1`).run(day, provider, event)
    if (event !== 'request' || warnedMonth === month) return
    const requests = prepare("select sum(count) from flight_usage where provider = ? and event = 'request' and day >= ?")
      .pluck().get(provider, month + '-01') as number
    const days = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate()
    const projected = Math.round((2 * requests * days) / now.getUTCDate())
    if (projected > monthlyUnits) {
      warnedMonth = month
      logger.warn(`[AERO] ${provider} projected usage ${projected} units exceeds ${monthlyUnits} for ${month}`)
    }
  } catch (err) {
    logger.warn('[AERO] Could not record usage', String(err))
  }
}
