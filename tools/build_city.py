# /// script
# requires-python = ">=3.10"
# dependencies = ["duckdb>=1.1"]
# ///
"""Build a city's map data from Overture Maps, using real WGS84 lat/lon.

  uv run tools/build_city.py mandvi --bbox 69.325,22.815,69.385,22.855 \
      --origin 22.833334,69.3554783 --min-buildings 15000

Coordinates: local metres from `origin`. x = east, z = south (three.js: -z is north).
Output: cities/<id>/{meta,buildings,ground,roads}.json + preview.svg
"""
import argparse, hashlib, json, math, os, sys
import duckdb

S3 = "s3://overturemaps-us-west-2/release/{rel}/theme={theme}/type={type}/*"
ATTRIBUTION = "© OpenStreetMap contributors · Overture Maps Foundation · Microsoft ML Buildings · Google Open Buildings"
FLOOR_M = 3.2


def m_per_deg(lat):
    """WGS84 metres per degree of latitude / longitude at `lat`."""
    p = math.radians(lat)
    return (111132.92 - 559.82 * math.cos(2 * p) + 1.175 * math.cos(4 * p) - 0.0023 * math.cos(6 * p),
            111412.84 * math.cos(p) - 93.5 * math.cos(3 * p) + 0.118 * math.cos(5 * p))


def haversine(lat1, lon1, lat2, lon2):
    r = 6371008.8
    a = math.sin(math.radians(lat2 - lat1) / 2) ** 2 + math.cos(math.radians(lat1)) * math.cos(
        math.radians(lat2)) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def parts(geojson):
    """Flatten any GeoJSON geometry into (kind, coords) with kind 'poly' (outer ring) or 'line'."""
    g = json.loads(geojson) if isinstance(geojson, str) else geojson
    t, c = g["type"], g.get("coordinates")
    if t != "GeometryCollection" and not c:  # clipping can yield EMPTY geometries
        return
    if t == "Polygon":
        yield "poly", c[0]  # ponytail: holes dropped (courtyards); add when they matter visually
    elif t == "MultiPolygon":
        for p in c:
            if p:
                yield "poly", p[0]
    elif t == "LineString":
        yield "line", c
    elif t == "MultiLineString":
        for l in c:
            yield "line", l
    elif t == "GeometryCollection":
        for sub in g["geometries"]:
            yield from parts(sub)


def area(flat):
    xs, zs = flat[0::2], flat[1::2]
    return abs(sum(xs[i] * zs[i - 1] - xs[i - 1] * zs[i] for i in range(len(xs)))) / 2


def est_height(oid, h, floors, a):
    if h:
        return round(h, 1), "height"
    if floors:
        return round(floors * FLOOR_M, 1), "floors"
    # ponytail: ML footprints carry no height; deterministic 1-3 floors by id, bigger footprint = taller.
    f = 1 + int(hashlib.md5(oid.encode()).hexdigest(), 16) % 3
    if a < 40:
        f = 1
    elif a > 400:
        f += 1
    return round(f * FLOOR_M, 1), "estimate"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("city")
    ap.add_argument("--bbox", required=True, help="minLon,minLat,maxLon,maxLat")
    ap.add_argument("--origin", required=True, help="lat,lon of the map centre")
    ap.add_argument("--release", default="2026-11-18.0")
    ap.add_argument("--min-buildings", type=int, default=1)
    a = ap.parse_args()

    x1, y1, x2, y2 = map(float, a.bbox.split(","))
    lat0, lon0 = map(float, a.origin.split(","))
    assert x1 < x2 and y1 < y2 and -180 <= x1 and x2 <= 180 and -90 <= y1 and y2 <= 90, "bad bbox"
    assert y1 <= lat0 <= y2 and x1 <= lon0 <= x2, "origin must be inside bbox"
    mlat, mlon = m_per_deg(lat0)

    def proj(lon, lat):
        return round((lon - lon0) * mlon, 1), round(-(lat - lat0) * mlat, 1)

    def flat(coords):
        out = []
        for lon, lat, *_ in coords:
            out += proj(lon, lat)
        return out

    # Projection sanity: local-metre distance across the bbox must match great-circle distance.
    px1, pz1 = proj(x1, y1)
    px2, pz2 = proj(x2, y2)
    err = abs(math.hypot(px2 - px1, pz2 - pz1) / haversine(y1, x1, y2, x2) - 1)
    assert err < 0.001, f"projection error {err:.4%} too large for this bbox; use a smaller area"

    con = duckdb.connect()
    con.sql("INSTALL spatial; LOAD spatial; INSTALL httpfs; LOAD httpfs; SET s3_region='us-west-2';")
    env = f"ST_MakeEnvelope({x1}, {y1}, {x2}, {y2})"
    hit = f"bbox.xmin <= {x2} AND bbox.xmax >= {x1} AND bbox.ymin <= {y2} AND bbox.ymax >= {y1}"

    def q(theme, typ, cols, geom, extra=""):
        src = S3.format(rel=a.release, theme=theme, type=typ)
        print(f"  querying {theme}/{typ} ...", flush=True)
        return con.sql(f"SELECT {cols}, ST_AsGeoJSON({geom}) FROM read_parquet('{src}', hive_partitioning=1) "
                       f"WHERE {hit} {extra}").fetchall()

    # Buildings: keep whole footprint if its centroid is inside; simplify ~0.3 m.
    rows = q("buildings", "building", "id, height, num_floors", "ST_SimplifyPreserveTopology(geometry, 0.000003)",
             f"AND ST_Within(ST_Centroid(geometry), {env})")
    buildings, hsrc = [], {"height": 0, "floors": 0, "estimate": 0}
    for oid, h, floors, gj in rows:
        for kind, ring in parts(gj):
            p = flat(ring[:-1])  # drop closing point
            ar = area(p)
            if kind != "poly" or len(p) < 6 or ar < 10:
                continue
            hm, src = est_height(oid, h, floors, ar)
            hsrc[src] += 1
            buildings.append([hm] + p)

    clip = f"ST_Intersection(geometry, {env})"
    ground = {"land": [], "water": []}
    for key in ("land", "water"):
        for sub, cls, gj in q("base", key, "subtype, class", clip):
            for kind, coords in parts(gj):
                if len(coords) >= 2:
                    ground[key].append({"c": cls or sub, "k": kind, "p": flat(coords)})

    roads = []
    for cls, name, gj in q("transportation", "segment", "class, names.primary", clip, "AND subtype = 'road'"):
        for kind, coords in parts(gj):
            if kind == "line" and len(coords) >= 2:
                roads.append({"c": cls, **({"n": name} if name else {}), "p": flat(coords)})

    # Checks: enough data, and everything inside the bbox (buildings may poke out by their own size).
    xs = [v for b in buildings for v in b[1::2]]
    zs = [v for b in buildings for v in b[2::2]]
    assert len(buildings) >= a.min_buildings, f"only {len(buildings)} buildings (< {a.min_buildings})"
    assert min(xs) >= px1 - 200 and max(xs) <= px2 + 200 and min(zs) >= pz2 - 200 and max(zs) <= pz1 + 200, \
        "building outside bbox: projection or query bug"
    assert ground["land"] or ground["water"], "no land/water returned"

    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "cities", a.city)
    os.makedirs(out, exist_ok=True)
    meta = {
        "origin": {"lat": lat0, "lon": lon0}, "bbox": [x1, y1, x2, y2],
        "mPerDegLat": round(mlat, 4), "mPerDegLon": round(mlon, 4),
        "extentM": {"x": [px1, px2], "z": [pz2, pz1]},
        "axes": "x = metres east of origin, z = metres south of origin",
        "buildingFormat": "[heightM, x0, z0, x1, z1, ...] outer ring, not closed",
        "release": a.release, "attribution": ATTRIBUTION,
        "counts": {"buildings": len(buildings), "heightSource": hsrc, "land": len(ground["land"]),
                   "water": len(ground["water"]), "roads": len(roads)},
        "projectionErrorPct": round(err * 100, 4),
    }
    files = {"meta.json": meta, "buildings.json": buildings, "ground.json": ground, "roads.json": roads}
    for name, data in files.items():
        with open(os.path.join(out, name), "w") as f:
            json.dump(data, f, separators=(",", ":"))

    # Top-down preview to eyeball the geography against the real map. Yellow dot = origin.
    w, h = px2 - px1, pz1 - pz2
    pts = lambda p: " ".join(f"{p[i]:.0f},{p[i + 1]:.0f}" for i in range(0, len(p), 2))
    svg = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{px1} {pz2} {w} {h}" width="1400" '
           f'height="{1400 * h / w:.0f}" style="background:#2f86c9">']
    for l in ground["land"]:
        if l["k"] == "poly":
            svg.append(f'<polygon points="{pts(l["p"])}" fill="#e3c58f"/>')
    for wtr in ground["water"]:
        if wtr["k"] == "poly":
            svg.append(f'<polygon points="{pts(wtr["p"])}" fill="#2f86c9"/>')
        else:
            svg.append(f'<polyline points="{pts(wtr["p"])}" fill="none" stroke="#2f86c9" stroke-width="8"/>')
    for r in roads:
        svg.append(f'<polyline points="{pts(r["p"])}" fill="none" stroke="#777" stroke-width="4"/>')
    for b in buildings:
        svg.append(f'<polygon points="{pts(b[1:])}" fill="#b5543c"/>')
    svg.append('<circle cx="0" cy="0" r="25" fill="#ff0"/></svg>')
    with open(os.path.join(out, "preview.svg"), "w") as f:
        f.write("\n".join(svg))

    sizes = {n: os.path.getsize(os.path.join(out, n)) // 1024 for n in files}
    print(json.dumps(meta["counts"]), f"sizes KB {sizes}", f"projection err {err:.5%}", sep="\n")
    if sum(sizes.values()) > 2048:
        print("WARN: data > 2 MB, consider chunked loading in Phase 2", file=sys.stderr)


if __name__ == "__main__":
    main()
