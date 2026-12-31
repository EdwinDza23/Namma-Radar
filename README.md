# NammaRadar

> **Your City. Your Movement.** — One transit map for Karnataka's cities.

An interactive map for exploring BMTC bus routes, Namma Metro lines, fares, stops, and live reported vehicles across Bengaluru, and city bus routes and stops in Mangaluru. Search by bus number or station, plan a trip, filter buses by service type, and zoom in for route and stop detail. The app does not sell tickets or present schedule predictions as live arrivals.

## Run locally

Use Node.js 24, npm, and Python 3.12 or newer. The browser app uses the bundled network snapshot, so it starts without an API key.

```sh
npm ci
npm run dev
```

If the network snapshot needs a refresh, download the Bengaluru BMTC GTFS archive from the [India GTFS project](https://github.com/reclaimchennai/India_GTFS/tree/main/karnataka/bengaluru), save it as `public/data/bmtc-source.zip`, then run:

```sh
npm run data:import
```

The importer writes `public/data/network.json`, a compact route-shape file at `public/data/shapes.json`, and small lazy-loaded pattern shards under `public/data/patterns/`. The source archive is ignored by Git; the derived snapshot is kept with the app so route search works offline.

The app itself loads two smaller files that `npm run data:pack` makes from `network.json`: `public/data/bus/routes.json` for the first screen and `public/data/bus/stops.json` after it. `data:import` runs this step for you.

### Metro GTFS and planned network data

Place the Bengaluru Metro GTFS archive at `public/data/metro-source.zip` (ignored by Git) and run:

```sh
npm run data:import:metro
```

The Metro importer (`scripts/import_metro_gtfs.py`) validates required and optional GTFS tables, consolidates interchange stations, verifies line operational status against `scripts/metro_status.json`, and atomically writes `network.json`, `shapes.json`, `schedules.json`, `fares-gtfs.json`, and `validation-report.json` under `public/data/metro/`.

Lines that are under construction, approved, planned or proposed are kept separately in `public/data/metro/planned-network.json` and are never used for journeys. Edit their facts in `scripts/planned_corridors.json`, then rebuild the file with routes and stations from OpenStreetMap:

```sh
npm run data:import:planned
```

The BMTC and the Metro ride run through the same 3D city. Its buildings, trees and streets are in `public/data/city/`. Rebuild them after a new line opens (it can take an hour), with [uv](https://docs.astral.sh/uv/) installed:

```sh
uv run scripts/build_city_tiles.py
```

The satellite photos under them need a licensed source in production. Set `VITE_SATELLITE_TILES` before building, as described in [DATA-SOURCES.md](DATA-SOURCES.md); without it the ride shows the same city over a plain street map.

Switching between **BMTC Bus** and **Namma Metro** clears incompatible mode state, cancels stale asynchronous requests, and removes Metro MapLibre sources and layers when returning to BMTC.

## Page speed

Measure with Lighthouse against a production build (`npm run build`, then `npm run preview`). `npm run dev` serves unbundled, unminified code and always scores far lower.

`src/map-shaders.json` lists the shaders the opening map needs, so they compile in a worker while the map downloads. After updating `maplibre-gl` or changing the map's style or layers, run `npm run build` and `npm run map:shaders`; a unit test fails if the file belongs to another MapLibre version.

## Checks

GitHub runs the type-checks, unit tests and build on every pull request and on every push to `main` (`.github/workflows/checks.yml`). The browser tests run locally, against a production build:

```bash
npm run build
npm run test:e2e
```

The other browser tests are the `test:e2e:*` scripts in `package.json`. Anything that depends on the sidebar search box belongs in `tests/e2e/helpers/place-search.mjs`.

### 3D ride benchmark

`npm run build`, then `npm run bench`, measures frame times, draw calls and triangles in five bus and metro views, with the same route, clock, weather and quality each time. Add `-- --adaptive` to let the app lower its quality on slow rides, as it does for users. It takes about four minutes and needs a real GPU and an internet connection. Plug the laptop in and close other windows that use the GPU first.

A full run is compared with `tests/perf/baseline.json`; a `--quick` run is not. `npm run bench -- --save-baseline` replaces it. Draw calls and triangles can be compared between computers; frame rates cannot, nor between battery and mains power.

## Cities

One application serves every city. Choose one in the sidebar header, or open it directly with `?city=mangaluru`. Without the parameter the app opens Bengaluru. Switching does not reload the page, and the address keeps the city after a refresh.

| City | Status | Available | Not available |
| --- | --- | --- | --- |
| Bengaluru | Active | Buses with live positions, metro, fares, journey planner, 3D rides | |
| Mangaluru | Static preview | 177 community-mapped bus routes, 150 OpenStreetMap stops, search, journey planner | Live GPS, timetables, fares, road shapes, 3D rides |
| Mysuru | Coming soon | Listed in the selector, cannot be opened yet | All transit data |

Each city is configured in `src/cities/<city>/`: map bounds, datasets, operators, data providers and feature flags. `src/cities/index.ts` registers it, and `src/cities/validation.ts` checks it when the app starts. To open Mysuru, add its data under `public/data/cities/mysuru/`, set `busStatic` to `ready` and its status to `beta` in `src/cities/mysuru/config.ts`.

`server/mangaluru-proxy/` is not part of the app or its build. It is an optional proxy for a future authorized GPS feed, and every provider in it is off.

## Live positions

The browser reads the community-hosted [BMTC GTFS-Realtime vehicle position feed](https://maps.reclaim.city/bengaluru/rt/vehicle_positions.pb). It checks on open and refreshes every 20 seconds while the tab is visible. The map moves markers between reports using reported speed or recent observed movement and shows feed age. It skips position reports older than four minutes. Feed coverage, route mapping, and reported coordinates can be incomplete; an empty result does not mean that no bus is running.

The map includes BMTC, Vajra, Vayu Vajra, Electric, and KSRTC service filters, accessible zoom controls, wheel and pinch zoom, light/dark/system appearance, and an IST map clock. Map time can replay positions observed in the current browser session for up to six hours. The public feed does not publish archived positions or trip schedules, so this is not a historical timetable playback feature.

Static routes, stops, and shapes come from [India GTFS](https://github.com/reclaimchennai/India_GTFS/tree/main/karnataka/bengaluru), which lists the Bengaluru feed under the [Open Database License](https://opendatacommons.org/licenses/odbl/1-0/). The feed is assembled from community-maintained BMTC data and can contain missing or inaccurate service details. The live endpoint is also a third-party feed, not a BMTC guarantee.

The base map uses CARTO and OpenStreetMap data and includes their attribution control.

## Technology

- React and TypeScript, built with Vite
- MapLibre GL for the city map, stop clusters, route shapes, and live bus markers
- Prebuilt shadcn UI components (the same component source format used by 21st.dev) for map controls, filters, and the time dialog
- Static GTFS import for route and stop browsing
- A small browser-side GTFS-Realtime protobuf reader for vehicle positions
