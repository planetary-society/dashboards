"""Rebuild the small district lookup when coordinates or Census boundaries change."""

import argparse
import csv
import hashlib
import json
from pathlib import Path

import shapely

ROOT = Path(__file__).resolve().parents[2]
REF = ROOT / "data/reference/institutions"
# Mapped as its own area. The other delegate districts are territories.
DC = "1198"


def site_points(ipeds_file: Path):
    """Only the 50 states and D.C. Use institutional points, never historic district codes."""
    with ipeds_file.open(encoding="utf-8", newline="") as f:
        for row in csv.DictReader(f):
            if int(row["FIPS"]) <= 56:
                yield (
                    "ipeds:" + row["UNITID"],
                    row["STABBR"],
                    row["LONGITUD"],
                    row["LATITUDE"],
                )
    with (REF / "facilities.csv").open(encoding="utf-8", newline="") as f:
        for row in csv.DictReader(f):
            yield (
                "facility:" + row["facility_id"],
                row["state"],
                row["longitude"],
                row["latitude"],
            )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "boundaries", type=Path, help="Full TIGER congressional district GeoJSON"
    )
    args = parser.parse_args()
    manifest = json.loads((REF / "manifest.json").read_text())
    raw = args.boundaries.read_bytes()
    if hashlib.sha256(raw).hexdigest() != manifest["boundarySha256"]:
        parser.error("Boundary file differs from the pinned Census release")
    features = [
        f
        for f in json.loads(raw)["features"]
        if f["properties"]["GEOID"] == DC
        or not f["properties"]["GEOID"].endswith(("ZZ", "98"))
    ]
    ids = [f["properties"]["GEOID"] for f in features]
    if len(ids) != 436 or len(set(ids)) != 436 or DC not in ids:
        parser.error("Expected 435 unique voting districts and D.C.")
    tree = shapely.STRtree(
        shapely.from_geojson([json.dumps(f["geometry"]) for f in features])
    )
    sites = {}
    for key, state, lon, lat in site_points(REF / manifest["ipeds"]["file"]):
        if key in sites:
            parser.error(f"Duplicate site {key}")
        point = shapely.Point(float(lon), float(lat))
        hits = tree.query(point, predicate="within")
        # No arbitrary first hit or nearest fallback for an ambiguous point.
        sites[key] = [state, point.x, point.y, ids[hits[0]] if len(hits) == 1 else None]
    doc = {
        "congress": manifest["congress"],
        "boundarySha256": manifest["boundarySha256"],
        "sites": sites,
    }
    (REF / "districts.json").write_text(
        json.dumps(doc, sort_keys=True, separators=(",", ":")) + "\n"
    )
    print(f"{len(sites)} sites, {sum(s[3] is None for s in sites.values())} unplaced")


if __name__ == "__main__":
    main()
