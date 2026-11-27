# People of Mandvi

A low-poly 3D game of the real town of Mandvi (Kutch), built from satellite-mapped building footprints.

- **Frontend**: Vite + three.js (`web/`)
- **Backend**: Node ≥ 22.13, zero dependencies: `node:http` + built-in `node:sqlite` (`server/`)
- **Map data**: generated from Overture Maps by `tools/build_city.py` into `cities/<id>/`

## Run

```bash
npm install
npm run dev            # API on :3000 + Vite on http://localhost:5173 (hot reload)

npm run build && npm start   # production: one server on http://localhost:3000
npm test                     # API + game-logic tests
```

Env: `PORT` (default 3000), `DB_FILE` (default `data/game.db`).

## Docker

```bash
docker compose up -d --build          # http://localhost:3000  (PORT=8080 docker compose up -d to change)
docker compose logs -f app

# import places into the container's database (SQLite lives on the `game-data` volume)
docker compose run --rm -v ./scrape:/import:ro app \
  node server/import-places.js mandvi /import/mandvi_places.geojson

# backup the database
docker compose cp app:/app/data/game.db ./game-backup.db
```

The image is two-stage: Vite builds the frontend, and the runtime image holds only `server/`, `cities/` and the built
`web/dist` (the server has no npm dependencies). It runs as the non-root `node` user, with a healthcheck on `/api/health`.

## Places

```bash
npm run import:places -- mandvi scrape/mandvi_places.geojson            # upsert by place_id
npm run import:places -- mandvi scrape/mandvi_places.geojson --replace  # wipe the city's places first
```

Accepts GeoJSON Point features (`title|name`, `category`, `place_id`, `review_rating`, `review_count`) or a JSON array of
`{ name, category, lat, lon }`. Points outside the city's map are skipped. Each place shows as a label in game and gives
+25 XP the first time a player reaches it.

## API

| Method | Path | Auth | |
|---|---|---|---|
| POST | `/api/players` `{name}` | – | create player → `{id, name, token}` (token is shown once; only its hash is stored) |
| GET / PATCH | `/api/me` | Bearer | read / rename |
| GET / PUT | `/api/progress/:city` | Bearer | `{xp, coins, data}`; the game saves every ~8 s and when the tab is hidden |
| GET | `/api/cities/:city/places` | – | `[{n, c, lat, lon, r}]` |
| GET | `/cities/...` | – | map data (gzipped, cached) |

Progress totals are trusted from the client (solo game). Validate per-event on the server before adding leaderboards.

## New city

```bash
npm run build:city -- <id> --bbox minLon,minLat,maxLon,maxLat --origin lat,lon
# then add cities/<id>.json (name, tagline, tz, lat, lon, seed) and open /?city=<id>
```

## Clay models (Blender)

The player, cow, camel, chhakdo the town kit (water tanks, stair-rooms, street lamps, dhows, neem/babool/palm trees) the traffic (car, auto-rickshaw, scooter, motorbike, villagers) and the market (stalls, goods, shopkeepers, handcarts, resting cows) are clay models built by a script, in the style of `.claude/skills/style-clay3d`:

```bash
npm run build:models   # needs Blender ≥ 4.2 on PATH; writes web/public/models/*.glb (committed)
```

Edit `tools/models/build.py` and re-run. If a `.glb` is missing the game falls back to its code-built models.

## Quality

Phones and low-core devices get a lighter setup automatically (1× resolution, 1024 shadows, no blur/grain pass,
900 m view distance, fewer trees). Force it with `?q=low` or `?q=high`.

## Shops from scraped places

Stalls, shopkeepers and handcarts are placed at the real shops in the `places` table, at the road edge in front
of each one. Load them (and refresh after a new scrape) with:

```bash
npm run import:places -- mandvi scrape/mandvi_places.geojson
```
