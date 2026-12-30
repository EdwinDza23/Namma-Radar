"""Build compact BMTC timetable shards from the same GTFS archive as import_gtfs.py.

Each shard maps a shape ID to the timetables driven along it:

    m      metres along the shape at each stop: the first one, then the steps between stops
    s      seconds between one stop and the next
    length metres of the whole shape
    trips  departure of each trip in minutes after midnight, by the part of its ID after the shape
"""

from __future__ import annotations

import argparse
import json
import math
import sys
import zipfile
from collections import defaultdict
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
from import_gtfs import DATA_DIR, DEFAULT_ARCHIVE, PATTERN_BUCKETS, iter_rows, pattern_bucket

METERS_PER_DEGREE = 111_320


def seconds_of(value: str) -> int:
    hours, minutes, seconds = value.split(":")
    return int(hours) * 3600 + int(minutes) * 60 + int(seconds)


def measure(points: list[tuple[float, float]]) -> list[float]:
    """Metres from the first point to each one."""
    along = [0.0]
    for (lat, lon), (next_lat, next_lon) in zip(points, points[1:]):
        east = (next_lon - lon) * math.cos(math.radians(lat))
        along.append(along[-1] + math.hypot(next_lat - lat, east) * METERS_PER_DEGREE)
    return along


def place_stops(
    points: list[tuple[float, float]], along: list[float], stops: list[tuple[float, float]]
) -> list[float]:
    """Metres along the shape at each stop, for the few shapes that come without distances."""
    places: list[float] = []
    reached = 0.0
    before: tuple[float, float] | None = None
    for stop in stops:
        # A road can pass a stop twice, so only the stretch the bus can have reached counts
        limit = math.inf
        if before is not None:
            limit = reached + 3 * measure([before, stop])[-1] + 300
        best = (math.inf, reached)
        scale = math.cos(math.radians(stop[0]))
        for i in range(len(points) - 1):
            if along[i + 1] < reached or along[i] > limit:
                continue
            (lat, lon), (next_lat, next_lon) = points[i], points[i + 1]
            dy, dx = next_lat - lat, (next_lon - lon) * scale
            y, x = stop[0] - lat, (stop[1] - lon) * scale
            square = dx * dx + dy * dy
            t = max(0.0, min(1.0, (x * dx + y * dy) / square)) if square else 0.0
            place = max(reached, along[i] + (along[i + 1] - along[i]) * t)
            best = min(best, (math.hypot(x - dx * t, y - dy * t), place))
        reached = best[1]
        before = stop
        places.append(reached)
    return places


def build_timetable(archive_path: Path) -> list[dict[str, list[dict[str, Any]]]]:
    with zipfile.ZipFile(archive_path) as archive:
        trips = {
            row["trip_id"]: (row["route_id"], row["shape_id"])
            for row in iter_rows(archive, "trips.txt")
            if row.get("shape_id")
        }
        stops = {
            row["stop_id"]: (float(row["stop_lat"]), float(row["stop_lon"]))
            for row in iter_rows(archive, "stops.txt")
        }
        lengths: dict[str, float] = defaultdict(float)
        unmeasured: dict[str, list[tuple[int, float, float]]] = defaultdict(list)
        for row in iter_rows(archive, "shapes.txt"):
            shape_id = row["shape_id"]
            if row.get("shape_dist_traveled"):
                lengths[shape_id] = max(lengths[shape_id], float(row["shape_dist_traveled"]))
            else:
                point = (float(row["shape_pt_lat"]), float(row["shape_pt_lon"]))
                unmeasured[shape_id].append((int(row["shape_pt_sequence"]), *point))
        # Only the shapes without any distance need their geometry
        shapes: dict[str, tuple[list[tuple[float, float]], list[float]]] = {}
        for shape_id, rows in unmeasured.items():
            if shape_id in lengths or len(rows) < 2:
                continue
            points = [(lat, lon) for _, lat, lon in sorted(rows)]
            shapes[shape_id] = (points, measure(points))
        for shape_id, (_, along) in shapes.items():
            lengths[shape_id] = along[-1]

        calls: dict[str, list[tuple[int, str, str, int]]] = defaultdict(list)
        for row in iter_rows(archive, "stop_times.txt"):
            time = row["departure_time"] or row["arrival_time"]
            if row["trip_id"] in trips and time:
                call = (row["stop_id"], row["shape_dist_traveled"], seconds_of(time))
                calls[row["trip_id"]].append((int(row["stop_sequence"]), *call))

    shards: list[dict[str, list[dict[str, Any]]]] = [{} for _ in range(PATTERN_BUCKETS)]
    placed: dict[tuple[str, tuple[str, ...]], list[float]] = {}
    known: dict[tuple[Any, ...], dict[str, Any]] = {}
    for trip_id, trip_calls in calls.items():
        trip_calls.sort()
        route_id, shape_id = trips[trip_id]
        if shape_id in shapes:
            stop_ids = tuple(call[1] for call in trip_calls)
            if (shape_id, stop_ids) not in placed:
                positions = [stops[stop_id] for stop_id in stop_ids]
                placed[shape_id, stop_ids] = place_stops(*shapes[shape_id], positions)
            timed = list(zip(placed[shape_id, stop_ids], (call[3] for call in trip_calls)))
        else:
            # The odd stop without a distance is passed on the way between its neighbours
            timed = [(float(call[2]), call[3]) for call in trip_calls if call[2]]
        if len(timed) < 2 or lengths[shape_id] <= 0:
            continue
        places = [round(place) for place, _ in timed]
        times = [time for _, time in timed]
        steps = [places[0], *(after - before for before, after in zip(places, places[1:]))]
        legs = [after - before for before, after in zip(times, times[1:])]
        key = (route_id, shape_id, tuple(steps), tuple(legs))
        timetable = known.get(key)
        if timetable is None:
            timetable = {"m": steps, "s": legs, "length": round(lengths[shape_id]), "trips": {}}
            known[key] = timetable
            shards[pattern_bucket(route_id)].setdefault(shape_id, []).append(timetable)
        timetable["trips"][trip_id.removeprefix(f"{shape_id}:")] = round(times[0] / 60)
    # A trip that is not listed gets the first timetable, so that must be the usual one
    for shard in shards:
        for timetables in shard.values():
            timetables.sort(key=lambda timetable: -len(timetable["trips"]))
    return shards


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", nargs="?", type=Path, default=DEFAULT_ARCHIVE)
    parser.add_argument("--out", type=Path, default=DATA_DIR / "timetable")
    args = parser.parse_args()
    if not args.archive.is_file():
        print(f"GTFS archive not found: {args.archive}", file=sys.stderr)
        return 2
    shards = build_timetable(args.archive)
    args.out.mkdir(parents=True, exist_ok=True)
    size = 0
    for bucket, shard in enumerate(shards):
        text = json.dumps(shard, separators=(",", ":"))
        size += len(text)
        (args.out / f"{bucket:02d}.json").write_text(text, encoding="utf-8")
    trips = sum(len(t["trips"]) for shard in shards for ts in shard.values() for t in ts)
    print(f"Wrote {trips} trips on {sum(map(len, shards))} shapes, {size // 1024} KB.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
