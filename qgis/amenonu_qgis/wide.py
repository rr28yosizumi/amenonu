"""Write one hosted Scene at a time, ordered by level and north-west row."""
import json
import math
from pathlib import Path
from tempfile import TemporaryDirectory

from .scene import bounds, encode, export_scene, identifier, public, revision


def pyramid(view, depth):
    if type(depth) is not int or not 1 <= depth <= 3 or view["zoom"] + depth > 22:
        raise ValueError("広域の分割段数は1〜3、最大ズームは22です。表示範囲を広げてください。")
    (west, _), (_, north) = bounds(view)
    top = math.degrees(math.asinh(math.tan(math.radians(north))))
    for z in range(depth + 1):
        zoom = view["zoom"] + z
        step = 720 / 2**zoom
        for y in range(2**z):
            lat = math.degrees(math.atan(math.sinh(math.radians(top - (y + 0.5) * step))))
            for x in range(2**z):
                center = [west + (x + 0.5) * step, lat] if z else view["center"]
                child = dict(center=center, zoom=zoom)
                tile = dict(id=f"t{z}-{x}-{y}", z=z, x=x, y=y, zoom=zoom, bounds=bounds(child))
                yield tile, child


class Pyramid:
    def __init__(self, folder, view, options):
        self.options = options
        self.tiles = list(pyramid(view, options["depth"]))
        name, rev = identifier(options["id"]), revision(options["revision"])
        public(options["title"])
        public(options["datum"])
        ids = set()
        for a in options["assets"]:
            if not a["redistributable"]:
                raise ValueError("広域配信にはすべての資産の再配布許可が必要です。")
            if identifier(a["id"]) in ids:
                raise ValueError("資産IDが重複しています。")
            ids.add(a["id"])
            public(a["name"])
            public(a["credit"])
            revision(a["revision"])
            public(a["license"])
        self.index = dict(version=1, kind="amenonu-wide", id=name, revision=rev, bounds=bounds(view), tiles=[])
        self.output = Path(folder) / f"{name}-r{rev}-wide"
        self.report = Path(folder) / (self.output.name + ".report.json")
        if any(p.exists() or p.is_symlink() for p in (self.output, self.report)):
            raise ValueError("同名の広域出力があります。版か出力先を変更してください。")
        self.stage = TemporaryDirectory(prefix=".amenonu-wide-", dir=folder)
        self.root = Path(self.stage.name) / "scenes"
        self.root.mkdir()
        self.reports = []
        self.edges = {}
        self.position = 0

    def close(self):
        self.stage.cleanup()

    @property
    def current(self):
        return self.tiles[self.position]

    def share_edges(self, samples):
        # A reprojection kernel may differ slightly between adjacent raster requests.
        # Reuse the preceding tile's raw edge (including NoData) at the same level.
        tile, _ = self.current
        z, x, y = tile["z"], tile["x"], tile["y"]
        if not x and not y:
            self.edges.clear()
        n = math.isqrt(len(samples))
        if y:
            samples[:n] = self.edges[x]
        if x:
            samples[::n] = self.edges["west"]
        self.edges[x] = samples[-n:]
        self.edges["west"] = samples[n-1::n]

    def write(self, results, ground, assets):
        tile, view = self.current
        if ground.get("samples"):
            self.share_edges(ground["samples"])
        options = dict(self.options, id=tile["id"], delivery="hosted", zip=False, assets=assets)
        out = export_scene(self.root, view, results, ground, options)
        report = out.with_name(out.name + ".report.json")
        self.reports.append(dict(id=tile["id"], **json.loads(report.read_text(encoding="utf-8"))))
        report.unlink()
        self.index["tiles"].append(tile)
        self.position += 1
        if self.position < len(self.tiles):
            return False
        (self.root / "wide.json").write_bytes(encode(self.index))
        with self.report.open("xb") as handle:
            handle.write(encode(dict(tiles=self.reports)))
        try:
            self.root.rename(self.output)
        except OSError:
            self.report.unlink()
            raise
        return True
