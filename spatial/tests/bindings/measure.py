from pathlib import Path
import json
import time
import resource
import amenonu_spatial

folder = Path("target/bench07")
config = json.loads(Path("examples/h3.json").read_text())
expected = json.loads((folder / "expected.json").read_text())
start = time.perf_counter()
result = amenonu_spatial.aggregate_file(config, folder / "points.parquet", threads=4)
elapsed = time.perf_counter() - start
assert result == expected
print("Python: seconds, ru_maxrss", elapsed, resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)
