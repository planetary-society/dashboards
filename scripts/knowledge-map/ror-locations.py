"""Extract single-city points for the overview maps from the pinned ROR data dump."""

import csv
import gzip
import hashlib
import io
import json
import sys
import zipfile
from pathlib import Path

root = Path(__file__).resolve().parents[2] / "data/reference/institutions"
archive = Path(sys.argv[1])
digest = hashlib.sha256(archive.read_bytes()).hexdigest()
points = {}
with (
    zipfile.ZipFile(archive) as source,
    source.open(archive.with_suffix(".csv").name) as stream,
):
    for row in csv.DictReader(io.TextIOWrapper(stream, encoding="utf-8-sig")):
        country, city, lat, lon = (
            row["locations.geonames_details." + field]
            for field in ("country_code", "name", "lat", "lng")
        )
        if not row["locations.geonames_id"].isdigit() or not lat or not lon:
            continue
        assert len(country) == 2 and row["id"] not in points
        assert -90 <= float(lat) <= 90 and -180 <= float(lon) <= 180
        points[row["id"]] = [country, city, float(lat), float(lon)]

payload = json.dumps(points, separators=(",", ":"), ensure_ascii=False).encode()
data = gzip.compress(payload, compresslevel=6, mtime=0)
(root / "ror-locations.json.gz").write_bytes(data)
print(len(points), digest, hashlib.sha256(data).hexdigest())
