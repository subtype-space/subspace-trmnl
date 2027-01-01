[![ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/E1E01UIU2O)

# subspace-trmnl
subspace-trmnl is the service running TRMNL Plugins created by subtype.

This service is provided free of charge to all TRMNL device owners.

# Getting Started
## With Docker (preferably compose)
### Building your own image
```bash
docker compose build && docker compose up -d
```
### Pulling from stable releases
```bash
docker compose pull && docker compose up -d
```

## Manual build
```bash
npm run build && npm run start
```

# Environment Variables

## Core (optional)
| Env var | Default | Purpose |
|---------|---------|---------|
| `PORT` | `9595` | Port the server listens on |
| `LOG_LEVEL` | `info` | Logging verbosity (`debug`, `info`, `warn`, `error`) |
| `ACTIVE_VERSION` | `v1` | API version prefix (not fully implemented) |
| `TZ` | - | Container timezone for log timestamps (e.g. `America/New_York`) |
| `PUBLIC_BASE_URL` | - | Used to build absolute URLs to serve static resources |

## TRMNL plugin settings
These are required if you are running TRMNL plugins (metro or flight tracker).

| Env var | Required | Purpose |
|---------|----------|---------|
| `TRMNL_CLIENT_ID` | Yes | OAuth 2.0 client ID provided by TRMNL for your plugin |
| `TRMNL_CLIENT_SECRET` | Yes | OAuth 2.0 client secret paired with `TRMNL_CLIENT_ID` |
| `WMATA_PRIMARY_KEY` | For metro plugin | WMATA API key for DC Metro arrival predictions and incidents |
| `TRMNL_FLIGHTS_CLIENT_ID` | For flight plugin | OAuth 2.0 client ID for the TRMNL flight tracker plugin |
| `TRMNL_FLIGHTS_CLIENT_SECRET` | For flight plugin | OAuth 2.0 client secret paired with `TRMNL_FLIGHTS_CLIENT_ID` |
| `AERODATABOX_API_KEY` | For flight plugin | AeroDataBox API key for the selected provider (live flight status data) |
| `AERODATABOX_PROVIDER` | No | AeroDataBox gateway: `apimarket` (default), `rapidapi`, or `direct` |
| `AERODATABOX_MONTHLY_UNITS` | No | Server log warning threshold (40,000 for direct, 50,000 otherwise) |
| `AERODATABOX_NEARBY_DAILY_UNITS` | No | Daily unit cap for closest-flight lookups, reset at 00:00 UTC (default: `700`) |
| `ADSBLOL_API_KEY` | No | adsb.lol API key for closest-flight mode. Without a key, a lower daily quota applies |
| `AERODATABOX_ACTIVE_TTL_MIN` | No | Cache TTL in minutes for active flights (default: `30`) |
| `AERODATABOX_SETTLED_TTL_MIN` | No | Cache TTL in minutes for arrived, canceled, or diverted flights (default: `240`) |
| `AERODATABOX_NOT_FOUND_TTL_MIN` | No | Cache TTL in minutes for flight numbers with no result (default: `55`) |
| `AERODATABOX_NEAR_DEPARTURE_TTL_MIN` | No | Cache TTL in minutes for flights near departure, before wheels-up (default: `15`) |
| `AERODATABOX_NEAR_DEPARTURE_WINDOW_MIN` | No | Time before departure, in minutes, that uses the near-departure TTL (default: `120`) |
| `TRMNL_DB_PATH` | No | Path to SQLite database file (default: `./trmnl.sqlite`) |
| `TRMNL_IP_ALLOW_PRIVATE` | No | Set to `true` to bypass TRMNL worker IP allowlist check (useful for local dev) |

## Flight tracker

Track up to 20 unique flight numbers and registrations combined. Settings support a pinned flight, metric units and a 12-hour clock.

By default, the display rotates through all entries equally. "Prioritize active flights" gives cached active, boarding or soon-departing flights two turns, and other entries one. A refresh looks up at most one target. Airport clocks use local dates, with a signed day offset for arrivals. Gate, terminal and baggage details depend on provider coverage. If a refresh fails, the display can show labeled last known data for up to an hour after cache expiry.

The closest flight overhead can take a turn in the rotation, next to the saved flights. With a pinned flight, the two take turns. It is the nearest airborne plane within 25 nautical miles of a saved location. adsb.lol supplies the position and AeroDataBox supplies the flight details by callsign. If AeroDataBox has no match, the display shows the aircraft without a route. The full layout then shows a map with the saved location and the direction to the plane. If no plane is overhead, a service is unavailable or a quota is reached, the turn goes to the next saved flight. With no saved flights, the display shows a short message instead. Locations are rounded to two decimals (about 1 km). adsb.lol data is licensed under [ODbL](https://opendatacommons.org/licenses/odbl/1-0/).

### Operations

`GET /health/ready` checks SQLite, the public URL and completeness of enabled flight credentials. It returns 503 on failure and makes no upstream requests. The existing `/health` reports the version.

SQLite stores aggregate daily counts by provider in `flight_usage`. Events include request, hit, negative, miss, failure, uncertain and nearby. A nearby event marks a request made for closest flight mode. Estimate daily units with this query.

```sql
SELECT day, provider, 2 * count AS estimated_units
FROM flight_usage WHERE event = 'request' ORDER BY day DESC;
```

The server logs a warning when the UTC calendar month projection exceeds the configured limit. This estimate counts attempted lookups at two units each and may differ from provider billing, especially in a partial month. Usage and warnings stay off device screens and settings pages.

# Releases
NOTE: Releases are performed by an agent following instructions in CLAUDE.md. It is just easier to let it handle it and perform tag maintenance and cleanup.
All developer updates should be performed in the `dev` branch. Pull requests should be opened against the current active version (such as `v1`). Once merged into the active version branch, a tag must be pushed to that branch to "cut" a release.

# AI Disclosure
Parts of this project were assisted with Claude Code by having it provide examples for implementation.
Some parts of the codebase were refactored by Claude Code suggestion to improve efficiency.
Unless noted, the code base was largely written by hand. Some parts of implementing the OAuth 2.0 spec were assisted by LLM.
Some parts for the TRMNL Flight Tracker logic regarding calculations were assisted by LLM, as with information display, but not generated out of thin air.

It is subspace's responsibility to examine the output of these LLMs for accuracy, implementation detail, and direction.

# Appendix
Code styling (specifically comment styling) is all over the place. It's not an AI artifact, just laziness with Intellisense and having too much fun with `/**` documentation.

# Disclaimer & Fair Use

This flight tracker contains logos and banners of various airlines and aviation operators.

**Fair Use Notice:** These images are the property of their respective owners (airlines and operators). They are provided here for **educational and identification purposes only** (e.g., to identify airlines in flight tracking applications).

- This use is considered **Fair Use** under copyright law as it is non-commercial, transformative (aggregating for identification), and does not impede the owners' ability to profit from their branding.
- The repository does not claim ownership of any trademarks or copyrighted material.
