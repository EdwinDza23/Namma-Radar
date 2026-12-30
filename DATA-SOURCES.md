# Data sources and attribution

## BMTC static network

The bundled routes, stop points, stop sequences, and route shapes are derived from the Bengaluru feed maintained in [reclaimchennai/India_GTFS](https://github.com/reclaimchennai/India_GTFS/tree/main/karnataka/bengaluru). That feed lists an ODbL 1.0 licence and cites [Vonter/bmtc-gtfs](https://github.com/Vonter/bmtc-gtfs) together with additional routes available in the Namma BMTC app. Keep the attribution and ODbL terms with redistributed derived database contents.

`public/data/timetable/` holds the stop times of the same feed (version 2026-11-09), built by `scripts/import_bus_timetable.py`: for each road shape the seconds between stops, and the departure of each trip. The times are planned ones; traffic is not in them.

The feed snapshot used to create this project lists 5,359 routes, 10,165 stops, and 76,675 trips. These counts describe the downloaded snapshot; they are not a service guarantee. The source maintainers note that routes and timings can be incomplete or inaccurate.

## Live positions

Vehicle positions are fetched from the community GTFS-Realtime endpoint at `https://maps.reclaim.city/bengaluru/rt/vehicle_positions.pb`. This is not a BMTC-operated endpoint. Feed timestamps and report age are displayed so a visitor can see when the data was refreshed.

The map refreshes the feed every 20 seconds while the tab is visible. In a ten-minute sample on the evening of 30 December 2026, the feed repeated old GPS positions and brought new ones for most buses only every 120 seconds. From its last position, a bus on a known road is drawn driving on by the timetable of its trip, or at a typical pace when its trip has no timetable, and a new position corrects it smoothly. In that sample the drawn bus was 339 m (median) from the next reported position; one drawn standing would have been 534 m away. A bus without a new position stops after 15 minutes. Until its scheduled departure it waits at its first stop. Its in-between position and the "km/h est." speed are estimates, not additional BMTC GPS fixes. In the 3D ride, the street, traffic, trees, and bus details are illustrative. The map groups stop points at city scale and reveals individual stop names as you zoom in.

## BMTC 2.0 and community alternatives

The [official Namma BMTC 2.0 app](https://play.google.com/store/apps/details?id=com.bmtc.bmtcavls.two) is a product reference for live tracking and source-to-destination journey planning. Its official app listing describes live bus tracking, timetables, and a journey planner.

For data, this app uses the community-hosted GTFS-Realtime feed above and the static [India GTFS Bengaluru feed](https://github.com/reclaimchennai/India_GTFS/tree/main/karnataka/bengaluru). The community project [Vonter/open-bmtc-2.0](https://github.com/Vonter/open-bmtc-2.0) documents reverse-engineered Namma BMTC 2.0 APIs, and [bengawalk/kia-live-serverside](https://github.com/bengawalk/kia-live-serverside) shows a BMTC-backed semi-live feed pipeline. These are community references, not BMTC-supported public API guarantees; Namma Radar does not call the reverse-engineered BMTC endpoints directly.

## Base map

The visual basemap is provided by CARTO using OpenStreetMap data. The MapLibre attribution control stays visible on the map.

## 3D city

`public/data/city/` holds the buildings, trees and streets that both 3D rides share: everything within about 800 m of the open Metro lines, and the part of the city where most BMTC routes run (93% of the route distance, 64% of the stops). Outside it, the 3D bus ride uses the buildings and streets of the base map. It is built by `scripts/build_city_tiles.py`, and the derived files are available under the Open Database License (ODbL) 1.0.

| What | Source | Licence |
| --- | --- | --- |
| Building outlines, and heights or floors where mapped | [Overture Maps buildings](https://docs.overturemaps.org/guides/buildings/), release 2026-12-16.0: © OpenStreetMap contributors, Microsoft, Google | ODbL |
| Other building heights | [Open Buildings 2.5D Temporal](https://sites.research.google/gr/open-buildings/temporal/), 2023-06-30, by Google, using Copernicus Sentinel data | CC BY 4.0 or ODbL |
| Streets: course, class, direction, bridges, and width where mapped | [Overture Maps transportation](https://docs.overturemaps.org/guides/transportation/), release 2026-12-16.0: © OpenStreetMap contributors | ODbL |
| Tree positions and heights | [High Resolution Canopy Height Maps v2](https://registry.opendata.aws/dataforgood-fb-forests/) by Meta and the World Resources Institute | CC BY 4.0 |

Heights are estimates with an error of a few metres. Tall towers that have no height in OpenStreetMap are often far too low: the World Trade Center is 25 m here instead of about 128 m, and UB Tower 60 m instead of about 123 m. Adding `height` or `building:levels` there and running the script again once Overture has picked it up corrects them. Buildings finished after mid-2023 can have a default height. The wall textures in `public/textures/facades.webp` are drawn by `scripts/build_facade_atlas.py`: they are typical for the kind of building, not photographs of it. The trains, stations, road surface, street lights and vehicles are modelled. Buildings are cut back where their outline reaches onto a street.

### Satellite imagery

The ground and the roofs show satellite photos, loaded while you ride and not stored in this repository. In development they come from [Esri World Imagery](https://www.arcgis.com/home/item.html?id=10df2279f9684e4a9f6a7f08febac2a9), which is under the Esri Master License Agreement. A public deployment needs its own licensed source, for example an [ArcGIS Location Platform](https://location.arcgis.com/pricing/) access token, set at build time:

```sh
VITE_SATELLITE_TILES="https://ibasemaps-api.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}?token=YOUR_TOKEN"
VITE_SATELLITE_ATTRIBUTION="Source: Esri, Vantor, Earthstar Geographics, and the GIS User Community"
```

The token is visible to visitors, so restrict it to your own domain. Without these variables a production build shows the street map on the ground and plain concrete roofs.

## Christmas Mode music

The three songs in `public/audio/christmas/` are 2020 recordings by Starlifter and Roots in Blue of the United States Air Force Band of Mid-America. As works of the US federal government they are in the public domain, and the carols themselves are traditional or out of copyright. They were volume-matched and re-encoded to 128 kbps MP3.

- [Jingle Bells](https://commons.wikimedia.org/wiki/File:Jingle_Bells_(2020)_-_Starlifter_and_Roots_in_Blue_-_United_States_Air_Force_Band_of_Mid-America.mp3)
- [We Wish You a Merry Christmas](https://commons.wikimedia.org/wiki/File:We_Wish_You_a_Merry_Christmas_(2020)_-_Starlifter_and_Roots_in_Blue_-_United_States_Air_Force_Band_of_Mid-America.mp3)
- [Joy to the World](https://commons.wikimedia.org/wiki/File:Joy_to_the_World_(2020)_-_Starlifter_and_Roots_in_Blue_-_United_States_Air_Force_Band_of_Mid-America.mp3)

## Namma Metro network and status

Operational Bengaluru Metro lines, stations, interchanges, and shapes are imported from the `india_gtfs` Bengaluru Metro feed (`karnataka/bengaluru/metro.zip`) and validated against `scripts/metro_status.json` (`BMRCL Official`).

Lines that are not open are kept apart in `public/data/metro/planned-network.json`, built by `scripts/import_planned_corridors.ts` from `scripts/planned_corridors.json`. Names, lengths, station counts, statuses and target dates come from the published report named next to each line, with the date it was checked. Routes and station positions are © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), under the Open Database License (ODbL). They show the mapped plan, not a surveyed one, and can change. A corridor that OpenStreetMap does not map is listed without a route.

History, train and speed facts for the open lines are in `src/features/metro/metro-line-profiles.ts`. Each one is marked as published, reported or our own estimate, and links to its source where there is one. Train positions and speeds in the app are simulated from the timetable. They are not BMRCL telemetry.

Station-to-station Metro base fare slabs (`public/data/metro/fares-gtfs.json`) are combined with versioned ticketing policies in `public/data/metro/fares.json` verified against [BMRCL Official Tickets](https://english.bmrc.co.in/tickets/). Displayed Metro fares are estimates and Namma Radar does not issue Metro tickets.

## Mangaluru static bus network

The bundled Mangaluru static snapshot (`public/data/cities/mangaluru/bus/`, compiled by `scripts/build_mangaluru_static.ts`) uses **only permissively licensed open data** — the unlicensed Chalo / `production.zophop.com` / `reclaimchennai/India_GTFS` Mangaluru feed is explicitly excluded:

| What | Source | Licence |
| --- | --- | --- |
| Route numbers, descriptions, and ordered stop names (`177` emitted routes; `2` skipped) | [mrkushalsm/Mangalore-Bus-Routes](https://github.com/mrkushalsm/Mangalore-Bus-Routes) | **MIT License** (© 2025 Kushal Sonnad Math) |
| Verified bus stop coordinates (`148` stops with `osmId` provenance) | [OpenStreetMap](https://www.openstreetmap.org/copyright) (Overpass / Nominatim) | **ODbL 1.0** (© OpenStreetMap contributors) |

Known limitations: **98 unmapped stop names** are omitted rather than assigned guessed coordinates; **`shapes.json` is empty** (no fabricated road-snapped geometry); **no official timetables, fares, or KSRTC urban separation** are included; **no authorized public live GPS feed** exists for Mangaluru (`busRealtime: 'unavailable'`). See [MANGALURU_NETWORK_INTEGRATION.md](docs/architecture/MANGALURU_NETWORK_INTEGRATION.md).
