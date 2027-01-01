"""Time the public list API with repeated grid observations."""
import json
import statistics
import time
from pathlib import Path
import amenonu_spatial as amenonu

config = json.loads(Path("examples/h3.json").read_text())
points = [json.loads(row) for row in Path("examples/points.ndjson").read_text().splitlines()] * 50000
elapsed = []
for i in range(4):
    start = time.perf_counter()
    result = amenonu.aggregate(config, points)
    elapsed.append((time.perf_counter() - start) * 1000)
    assert result["cells"] == [{"id":"8a2f5a32d95ffff", "value":2100000}]
print("python", amenonu.__version__, elapsed[1:], "median ms", statistics.median(elapsed[1:]))
