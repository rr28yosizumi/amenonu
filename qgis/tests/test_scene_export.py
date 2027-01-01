"""Run directly. --fixture DIRECTORY additionally produces SDK interop inputs."""
import json
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SPEC = ROOT.parent / "spec"
sys.path.insert(0, str(ROOT))
from amenonu_qgis.scene import bounds, export_scene, profile_line
from amenonu_qgis.wide import Pyramid, pyramid


def inputs():
    view = {"center": [139.767125, 35.681236], "zoom": 16}
    ground = dict(samples=[None] + list(range(288)), scale=3)
    original = dict(grid={"type": "original"}, cells=[
        dict(id="private-fid", kind="point", height=12, style=dict(color="#218899"),
             parts=[[*view["center"], 12345]])])
    grid = json.loads((SPEC / "grid/examples/square.json").read_text())
    results = [dict(dataset=d, name="private-name", caption="private-field", palette="lagoon",
                    opacity=80, height=0, rows=42, outside=0) for d in [original, grid]]
    options = dict(id="demo", revision=1, title="東京", datum="unknown", default="overview", bearing=0,
                   width=0.8, quality="medium", hit=True, relief=3, delivery="package", zip=False, catalog="city",
                   assets=[dict(id=k, name=k, revision=1, redistributable=True, credit="Amenonu 合成",
                                license="Apache-2.0") for k in ("terrain", "poi", "data")])
    return view, results, ground, options


def fixture(folder):
    view, results, ground, options = inputs()
    folder.mkdir(parents=True, exist_ok=True)
    export_scene(folder, view, results, ground, options)
    export_scene(folder, view, results, ground, dict(options, zip=True))
    results[0]["dataset"]["cells"][0]["style"].update(shape="triangle", angle=30, width=14,
                                                     alpha=.65, stroke=["#123456", 2])
    options["assets"][1].update(revision=2, labels={"private-fid": "東京駅"})
    export_scene(folder, view, results, ground, dict(options, zip=True, extended=True, revision=2))


def wide_fixture(folder, depth=1):
    view, _, ground, options = inputs()
    folder.mkdir(parents=True, exist_ok=True)
    options.update(id="wide", depth=depth, assets=options["assets"][:1])
    job = Pyramid(folder, view, options)
    try:
        for i, _ in enumerate(job.tiles):
            data = dict(ground, samples=[i*1000 + k for k in range(289)])
            job.write([], data, options["assets"])
        return job.output
    finally:
        job.close()


class ExportTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.view, self.results, self.ground, self.opts = inputs()

    def write(self, **kwargs):
        return export_scene(self.folder, self.view, self.results, self.ground, dict(self.opts, **kwargs))

    def test_package(self):
        fixture(self.folder)
        with zipfile.ZipFile(self.folder / "demo-r1.zip") as archive:
            self.assertEqual(set(archive.namelist()), {"scene.json", "assets/poi.geojson",
                                                       "assets/data.json", "assets/terrain.json"})
            for name in archive.namelist():
                blob = archive.read(name)
                self.assertEqual(blob, (self.folder / "demo-r1" / name).read_bytes())
                self.assertNotIn(b"private-", blob)
            geo = json.loads(archive.read("assets/poi.geojson"))
            self.assertEqual(geo["features"][0]["geometry"]["coordinates"], self.view["center"])
            self.assertIsNone(json.loads(archive.read("assets/terrain.json"))["samplesM"][0])
            manifest = json.loads(archive.read("scene.json"))
            self.assertEqual(manifest["presets"][2]["relief"], 1)
            self.assertIn("hit-test", manifest["presets"][3]["requires"])
        report = json.loads((self.folder / "demo-r1.report.json").read_text())
        self.assertEqual(report["assets"][0]["missing"], 1)
        with self.assertRaises(ValueError):
            self.write()

    def test_symbols_and_labels(self):
        fixture(self.folder)
        with zipfile.ZipFile(self.folder / "demo-r2.zip") as archive:
            manifest = json.loads(archive.read("scene.json"))
            layer = manifest["layers"][1]
            self.assertTrue(manifest["schemaVersion"].endswith("draft.2"))
            self.assertEqual(layer["styleFields"]["sizePx"], "size")
            self.assertEqual(layer["labelField"], "label")
            data = archive.read("assets/poi.geojson")
            self.assertNotIn(b"private-", data)
            props = json.loads(data)["features"][0]["properties"]
            self.assertEqual(props, dict(label="東京駅", color="#218899", height=12, size=14, opacity=.65,
                                         shape="triangle", fill=True, angle=30, stroke="#123456", stroke_width=2))
        with zipfile.ZipFile(self.folder / "demo-r1.zip") as archive:
            manifest = json.loads(archive.read("scene.json"))
            self.assertTrue(manifest["schemaVersion"].endswith("draft.1"))
            self.assertNotIn("styleFields", manifest["layers"][1])
            self.assertNotIn("labelField", manifest["layers"][1])

    def test_approximation_report(self):
        cell = self.results[0]["dataset"]["cells"][0]
        cell["style"].update(shape="unsupported", fill=False, angle=-45, stroke=["#884411", 1],
                             notices=["複合記号", "複合記号"])
        out = self.write(extended=True)
        props = json.loads((out / "assets/poi.geojson").read_text())["features"][0]["properties"]
        self.assertEqual((props["angle"], props["shape"], props["fill"]), (315, "circle", False))
        self.assertNotIn("label", props)
        stats = json.loads((self.folder / "demo-r1.report.json").read_text())["assets"][1]
        self.assertEqual(stats["approximations"]["複合記号"], 1)
        self.assertEqual(len(stats["approximations"]), 2)
        self.assertEqual(stats["labels"], 0)

    def test_invalid_symbol_and_label(self):
        cell = self.results[0]["dataset"]["cells"][0]
        for key, value in (("width", 0), ("stroke", ["#bad", 1]), ("alpha", 1.1), ("angle", float("nan"))):
            cell["style"][key] = value
            with self.assertRaises(ValueError):
                self.write(extended=True)
            del cell["style"][key]
        self.opts["assets"][1]["labels"] = {cell["id"]: "token=sensitive"}
        with self.assertRaises(ValueError):
            self.write(extended=True)
        self.assertFalse(list(self.folder.iterdir()))

    def test_settings(self):
        self.opts["assets"][1]["redistributable"] = False
        with self.assertRaises(ValueError):
            self.write(delivery="hosted")
        self.assertFalse(list(self.folder.iterdir()))
        out = self.write(delivery="settings")
        self.assertEqual([f.name for f in out.iterdir()], ["scene.json"])
        for a in json.loads((out / "scene.json").read_text())["assets"]:
            self.assertEqual(a["catalog"], "city")
            self.assertNotIn("path", a)

    def test_cube(self):
        data = json.loads((SPEC / "cube/examples/cube.json").read_text())
        self.results[1]["dataset"] = data
        out = self.write(delivery="hosted")
        self.assertEqual(json.loads((out / "assets/data.json").read_text()), data)
        self.assertEqual(json.loads((out / "scene.json").read_text())["assets"][2]["format"], "cube-v1")

    def test_profile_and_presets(self):
        csv = self.folder / "profile.csv"
        csv.write_text("distance_m,longitude,latitude,elevation_m\n0,139.767,35.681,9999\n"
                       "1,139.767,35.681,9999\n2,139.768,35.681,9999\n")
        line = profile_line(csv, bounds(self.view))
        self.opts["assets"][2]["modes"] = ["overview"]
        self.results[1]["dataset"]["cells"][0]["private"] = "private"
        out = self.write(profile=line, desk_width=0.5, model_bearing=90, desk_quality="low")
        manifest = json.loads((out / "scene.json").read_text())
        self.assertEqual(manifest["profiles"][0]["line"], [[139.767, 35.681], [139.768, 35.681]])
        self.assertNotIn("private", (out / "assets/data.json").read_text())
        self.assertEqual(manifest["presets"][1]["bearingDeg"], 90)
        self.assertEqual(manifest["presets"][3]["modelWidthM"], 0.5)
        self.assertEqual(manifest["presets"][3]["visible"], ["terrain", "poi"])
        csv.write_text("longitude,latitude\n0,0\n")
        with self.assertRaises(ValueError):
            profile_line(csv, bounds(self.view))

    def test_features(self):
        cell = self.results[0]["dataset"]["cells"][0]
        a, b, c = [139.767, 35.681], [139.768, 35.681], [139.767, 35.682]
        cell.update(kind="polygon", parts=[[[a, b, c, a]]])
        out = self.write()
        geom = json.loads((out / "assets/poi.geojson").read_text())["features"][0]["geometry"]
        self.assertEqual(geom, dict(type="Polygon", coordinates=[[a, b, c, a]]))
        cell.update(kind="line", parts=[[a, b], [b, c]])
        out = self.write(revision=2)
        geom = json.loads((out / "assets/poi.geojson").read_text())["features"][0]["geometry"]
        self.assertEqual(geom, dict(type="MultiLineString", coordinates=[[a, b], [b, c]]))
        cell.update(kind="point", parts=[[0, 0]])
        with self.assertRaises(ValueError):
            self.write(revision=3)

    def test_wide(self):
        out = wide_fixture(self.folder, depth=3)
        index = json.loads((out / "wide.json").read_text())
        self.assertEqual(len(index["tiles"]), 85)
        self.assertFalse(list(out.rglob("*.report.json")))
        report = json.loads((self.folder / "wide-r1-wide.report.json").read_text())
        self.assertEqual(len(report["tiles"]), 85)
        for tile in index["tiles"]:
            manifest = json.loads((out / (tile["id"]+"-r1") / "scene.json").read_text())
            self.assertEqual(manifest["bounds"], tile["bounds"])
            self.assertEqual(manifest["delivery"], "hosted")
        def heights(x, y):
            return json.loads((out / f"t3-{x}-{y}-r1/assets/terrain.json").read_text())["samplesM"]
        for x in range(7):
            for y in range(7):
                self.assertEqual(heights(x, y)[16::17], heights(x+1, y)[::17])
                self.assertEqual(heights(x, y)[-17:], heights(x, y+1)[:17])

    def test_wide_cancellation(self):
        self.opts.update(depth=1, assets=self.opts["assets"][:1])
        writer = Pyramid(self.folder, self.view, self.opts)
        writer.write([], self.ground, self.opts["assets"])
        self.assertFalse(writer.output.exists())
        writer.close()
        self.assertFalse(list(self.folder.iterdir()))
        self.opts["assets"][0]["redistributable"] = False
        with self.assertRaises(ValueError):
            Pyramid(self.folder, self.view, self.opts)
        with self.assertRaises(ValueError):
            list(pyramid(dict(self.view, zoom=21), 2))

    def test_rejection(self):
        for kwargs in (dict(id="../test"), dict(title="/Users/name/test.qgz"), dict(title="token=hidden"),
                       dict(revision=0), dict(relief=21), dict(catalog="", delivery="settings")):
            with self.assertRaises(ValueError):
                self.write(**kwargs)
        self.view["center"] = [180, 0]
        with self.assertRaises(ValueError):
            self.write()
        self.assertFalse(list(self.folder.iterdir()))


if __name__ == "__main__":
    if sys.argv[1:2] == ["--wide"]:
        wide_fixture(Path(sys.argv[2]))
    elif sys.argv[1:2] == ["--fixture"]:
        fixture(Path(sys.argv[2]))
    else:
        unittest.main()
