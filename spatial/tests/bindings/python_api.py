import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import amenonu_spatial as amenonu


class SpatialTest(unittest.TestCase):
    text = Path("examples/points.ndjson").read_text()
    points = [json.loads(line) for line in text.splitlines()]

    def test_grids(self):
        for name in ["h3", "square", "jis-mesh"]:
            config = json.loads(Path(f"examples/{name}.json").read_text())
            for method in ["count", "sum", "mean", "min", "max"]:
                config["metric"]["aggregation"] = method
                with tempfile.TemporaryDirectory() as d:
                    path = Path(d) / "config.json"
                    path.write_text(json.dumps(config))
                    expected = json.loads(subprocess.check_output([
                        "target/release/amenonu-spatial", "aggregate", path,
                        "examples/points.ndjson"
                    ], stderr=subprocess.PIPE))
                result = amenonu.aggregate(config, iter(self.points))
                amenonu.validate_grid(result)
                self.assertEqual(result, expected)
                self.assertEqual(amenonu.aggregate(config, self.text), expected)
                self.assertEqual(amenonu.cell_id(config, 139.767125, 35.681236),
                                 result["cells"][0]["id"])
                for ext in ["ndjson", "csv", "geojson", "parquet", "geoparquet"]:
                    data = amenonu.aggregate_file(config, Path(f"examples/points.{ext}"),
                                                threads=2, memory_mib=4)
                    self.assertEqual(data, expected)

    def test_stream(self):
        cfg = json.loads(Path("examples/h3.json").read_text())
        a = amenonu.Aggregator(cfg, max_cells=1)
        a.push(self.points[0])
        a.push_ndjson(self.text.split("\n", 1)[1])
        self.assertEqual(a.stats(), dict(included=3, outside=0, missing=1, outOfTime=1))
        self.assertEqual(a.finish(), amenonu.aggregate(cfg, self.text))
        with self.assertRaises(ValueError):
            a.finish()
        with self.assertRaisesRegex(ValueError, "cell limit"):
            amenonu.aggregate(cfg, [self.points[0], dict(self.points[0], lon=0)], max_cells=1)
        with self.assertRaises(ValueError):
            amenonu.aggregate(cfg, [dict(self.points[0], value=float("nan"))])
        with self.assertRaises(ValueError):
            amenonu.validate_grid(dict(cfg, crs="unknown"))
        with self.assertRaises(FileNotFoundError):
            amenonu.aggregate_file(cfg, "does-not-exist.csv")

    def test_columns(self):
        cfg = json.loads(Path("examples/h3.json").read_text())
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "test.csv"
            path.write_text("x,y,v,t\n139,35,0,1735689600000\n")
            result = amenonu.aggregate_file(cfg, path, columns={
                "lon": "x", "lat": "y", "value": "v", "timeMs": "t"
            })
            self.assertEqual(result["cells"][0]["value"], 0)


    def test_cube(self):
        config = json.loads(Path("examples/cube.json").read_text())
        rows = Path("examples/observations.ndjson").read_text()
        cube = amenonu.aggregate(config, rows)
        amenonu.validate_cube(cube)
        self.assertEqual([v["value"] for v in cube["cells"]], [5, 0, None, 8])
        self.assertEqual(amenonu.aggregate_file(config, "examples/observations.csv"), cube)
        self.assertEqual(amenonu.slice_cube(cube, 0, 0)["cells"][0]["value"], 5)
        self.assertEqual(amenonu.cube_frame(cube, 3)["features"][0]["properties"]["topM"], 25)
        with self.assertRaises(ValueError):
            amenonu.aggregate(config, rows, max_cells=3)
        with self.assertRaises(ValueError):
            amenonu.slice_cube(cube, 4, 0)
        del config["vertical"]
        self.assertEqual(len(amenonu.aggregate_file(config, "examples/points.geoparquet")["cells"]), 1)


    def test_native_cell_limit(self):
        config = json.loads(Path("examples/h3.json").read_text())
        with self.assertRaises(ValueError):
            amenonu.Aggregator(config, max_cells=0)
        if sys.maxsize > 2**32:
            self.assertEqual(amenonu.aggregate(config, self.points, max_cells=2**32),
                             amenonu.aggregate(config, self.points))

    def test_batch_contract(self):
        info = amenonu.api_info()
        cli_info = json.loads(subprocess.check_output(
            ["target/release/amenonu-spatial", "api-info"]))
        del cli_info["cli"]
        self.assertEqual(info, cli_info)
        self.assertEqual(info["version"], amenonu.__version__)
        for name, source in [("h3", "points"), ("cube", "observations")]:
            config = json.loads(Path(f"examples/{name}.json").read_text())
            rows = [json.loads(line) for line in
                    Path(f"examples/{source}.ndjson").read_text().splitlines()] * 512
            self.assertGreater(len(rows), 1024)
            expected = amenonu.aggregate(config, iter(rows))
            a = amenonu.Aggregator(config)
            a.push_batch([])
            a.push(rows[0])
            a.push_batch(tuple(rows[1:]))
            self.assertEqual(sum(a.stats().values()) - a.stats()["missing"], len(rows))
            self.assertEqual(a.finish(), expected)
            self.assertEqual(amenonu.aggregate(config, rows), expected)
            for bad in [{}, [139, 35], {"lon": float("nan"), "lat": 35}]:
                a = amenonu.Aggregator(config)
                with self.assertRaises(ValueError):
                    a.push_batch(rows[:1024] + [bad])
                for fn in [a.finish, a.stats, lambda: a.push_batch([])]:
                    with self.assertRaises(ValueError):
                        fn()

if __name__ == "__main__":
    unittest.main()
