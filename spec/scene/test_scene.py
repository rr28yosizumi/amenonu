"""Conformance examples for a draft contract. No QGIS instance or network needed."""

import copy
import json
import unittest
from pathlib import Path

from jsonschema import Draft202012Validator

HERE = Path(__file__).resolve().parent
EXAMPLE = HERE / "examples" / "hills"


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


SCHEMA = read(HERE / "scene.schema.json")
VALIDATOR = Draft202012Validator(SCHEMA)


def keyed(entries):
    items = {entry["id"]: entry for entry in entries}
    if len(items) != len(entries):
        raise ValueError("duplicate id")
    return items


def check_links(scene):
    """Semantic checks that cannot be expressed by the local shape schema."""
    (west, south), (east, north) = scene["bounds"]
    if not (west < east and south < north):
        raise ValueError("bounds")

    def within(p):
        if not (west <= p[0] <= east and south <= p[1] <= north):
            raise ValueError("outside")

    within(scene["origin"])
    assets = keyed(scene["assets"])
    layers = keyed(scene["layers"])
    presets = keyed(scene["presets"])
    profiles = keyed(scene.get("profiles", []))
    if scene["defaultPreset"] not in presets:
        raise ValueError("default")
    if {layer["asset"] for layer in layers.values()} != set(assets):
        raise ValueError("asset reference")
    terrain = set()
    for layer_id, layer in layers.items():
        fmt = assets[layer["asset"]]["format"]
        if fmt == "dem-json":
            terrain.add(layer_id)
        if fmt != "geojson" and {"height", "labelField", "colorField", "color", "styleFields"} & layer.keys():
            raise ValueError("feature style")
        if layer.get("height", {}).get("reference") == "absolute" and scene["vertical"]["datum"] == "unknown":
            raise ValueError("unknown datum")
        if ("scale" in layer) != (fmt in ("cube-v1", "grid-v1")):
            raise ValueError("scale")
        if "scale" in layer:
            lo, hi = layer["scale"]["domain"]
            if lo >= hi:
                raise ValueError("domain")
    for preset in presets.values():
        within(preset["center"])
        if "start" in preset:
            within(preset["start"])
        visible = set(preset["visible"])
        if not visible <= layers.keys() or len(visible & terrain) > 1:
            raise ValueError("visible")
        if "altitudeBand" in preset and not any(
            assets[layers[k]["asset"]]["format"] == "cube-v1" for k in visible
        ):
            raise ValueError("altitude")
    for profile in profiles.values():
        if profile["terrain"] not in terrain:
            raise ValueError("terrain reference")
        for p in profile["line"]:
            within(p)
        if any(a == b for a, b in zip(profile["line"], profile["line"][1:])):
            raise ValueError("degenerate segment")


class TestScene(unittest.TestCase):
    def setUp(self):
        self.scene = read(EXAMPLE / "scene.json")

    def test_manifest_round_trip(self):
        Draft202012Validator.check_schema(SCHEMA)
        restored = json.loads(json.dumps(self.scene, ensure_ascii=False))
        self.assertEqual(self.scene, restored)
        VALIDATOR.validate(restored)
        check_links(restored)
        self.assertEqual([p["mode"] for p in restored["presets"]],
                         ["desktop", "vr-table", "vr-field", "ar-table"])

    def test_wide_shape(self):
        schema = read(HERE / "wide.schema.json")
        Draft202012Validator.check_schema(schema)
        validate = Draft202012Validator(schema)
        # zoom 2 is the Mercator square between ±90° longitude.
        edge = 66.51326044311186
        box = [[-90, -edge], [90, edge]]
        tiles = [dict(id="t0-0-0", x=0, y=0, z=0, zoom=2, bounds=box)]
        for y in range(2):
            for x in range(2):
                bounds = [[90 * (x - 1), -edge * y], [90 * x, edge * (1 - y)]]
                tiles.append(dict(id=f"t1-{x}-{y}", x=x, y=y, z=1, zoom=3, bounds=bounds))
        index = dict(kind="amenonu-wide", version=1, id="city", revision=1, bounds=box, tiles=tiles)
        validate.validate(index)
        self.assertFalse(validate.is_valid(dict(index, tiles=tiles[:-1])))
        self.assertFalse(validate.is_valid(dict(index, token="not-public")))
        tiles[1]["url"] = "external"
        self.assertFalse(validate.is_valid(index))

    def test_fixture_assets(self):
        root = EXAMPLE.resolve()
        resources = {}
        for asset in self.scene["assets"]:
            path = (root / asset["path"]).resolve(strict=True)
            self.assertIn(root / "assets", path.parents)
            resources[asset["id"]] = read(path)
        dem = resources["hill"]
        self.assertEqual(len(dem["samplesM"]), dem["columns"] * dem["rows"])
        self.assertIsNone(dem["samplesM"][0])
        self.assertEqual(dem["samplesM"][-3:], [100, 110, 120])
        point = resources["stations"]["features"][0]
        self.assertEqual(point["geometry"]["coordinates"], self.scene["origin"])
        style = self.scene["layers"][1]
        self.assertEqual(dem["samplesM"][4] + point["properties"][style["height"]["field"]], 123)

    def test_delivery_modes(self):
        self.scene["delivery"] = "hosted"
        VALIDATOR.validate(self.scene)
        self.scene["delivery"] = "settings"
        self.assertFalse(VALIDATOR.is_valid(self.scene))
        for asset in self.scene["assets"]:
            del asset["path"]
            asset.update(catalog="city", redistributable=False)
        VALIDATOR.validate(self.scene)
        check_links(self.scene)
        self.scene["delivery"] = "package"
        self.assertFalse(VALIDATOR.is_valid(self.scene))

    def test_symbol_fields_only_in_draft_two_geojson(self):
        scene = read(HERE / "examples" / "symbols" / "scene.json")
        VALIDATOR.validate(scene)
        check_links(scene)
        layer = scene["layers"][0]
        mapping = layer["styleFields"]
        features = read(HERE / "examples" / "symbols" / scene["assets"][0]["path"])["features"]
        for key in mapping.values():
            self.assertTrue(any(key in feature["properties"] for feature in features))
        for bad in ({}, {"script": "style"}, {"widthPx": "$length"}, {"opacity": 0.5}):
            layer["styleFields"] = bad
            self.assertFalse(VALIDATOR.is_valid(scene))
        self.scene["layers"][1]["styleFields"] = mapping
        self.assertFalse(VALIDATOR.is_valid(self.scene))
        self.scene["schemaVersion"] = scene["schemaVersion"]
        self.scene["layers"][0]["styleFields"] = mapping
        VALIDATOR.validate(self.scene)
        with self.assertRaisesRegex(ValueError, "feature style"):
            check_links(self.scene)

    def test_invalid_shapes(self):
        invalid = [
            ((), {"schemaVersion": "amenonu-scene/2.0"}),
            ((), {"session": "do-not-export"}),
            (("vertical",), {"unit": "ft"}),
            (("assets", 0), {"catalog": "another-source"}),
            (("assets", 0), {"redistributable": False}),
            (("assets", 0), {"revision": 0}),
            (("assets", 0), {"token": "do-not-export"}),
            (("layers", 0), {"opacity": 1.01}),
            (("presets", 1), {"modelWidthM": 0}),
            (("presets", 2), {"relief": 5}),
            (("presets", 3), {"placement": "horizontal-hit-test"}),
            (("profiles", 0), {"line": [[139, 35]]}),
        ]
        for path in ["../outside.json", "assets/../outside.json", "assets/%2e%2e/x.json",
                     "file:///local.json", "https://other.invalid/file.json", "assets/data.png?key=x"]:
            invalid.append((("assets", 0), {"path": path}))
        for keys, patch in invalid:
            with self.subTest(keys=keys, patch=patch):
                scene = copy.deepcopy(self.scene)
                obj = scene
                for key in keys:
                    obj = obj[key]
                obj.update(patch)
                self.assertFalse(VALIDATOR.is_valid(scene))

    def test_invalid_links(self):
        for keys, patch, message in [
            ((), {"defaultPreset": "lost"}, "default"),
            ((), {"origin": [0, 0]}, "outside"),
            ((), {"bounds": [[139, 35], [138, 35]]}, "bounds"),
            (("layers", 0), {"id": "poi"}, "duplicate id"),
            (("layers", 0), {"asset": "removed"}, "asset reference"),
            (("presets", 0), {"visible": ["missing"]}, "visible"),
            (("profiles", 0), {"terrain": "poi"}, "terrain reference"),
            (("profiles", 0), {"line": [[139, 35], [139, 35]]}, "degenerate segment"),
        ]:
            with self.subTest(message=message):
                scene = copy.deepcopy(self.scene)
                obj = scene
                for key in keys:
                    obj = obj[key]
                obj.update(patch)
                VALIDATOR.validate(scene)
                with self.assertRaisesRegex(ValueError, message):
                    check_links(scene)


if __name__ == "__main__":
    unittest.main()
