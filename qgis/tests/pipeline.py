"""Check the installed CLI and create a browser test and a sample map."""
from pathlib import Path
import os
import math
import sys
import json
import subprocess
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from amenonu_qgis.core import config, arguments, point, render, grid_config

CLI = os.environ.get("AMENONU_CLI", "../spatial/target/release/amenonu-spatial")
out = Path("build")
out.mkdir(exist_ok=True)


def run(method, rows, res=10, grid=None):
    path = out / "test.json"
    path.write_text(json.dumps(config(res, method, grid)), encoding="utf8")
    return json.loads(subprocess.check_output([CLI, *arguments(path)],input=b"".join(rows)))


class Check(unittest.TestCase):
    def test_capabilities(self):
        from amenonu_qgis.core import compatible_cli
        self.assertFalse(compatible_cli({}))
        self.assertFalse(compatible_cli({"cli":{"live":{"protocol":1,"maxCells":1024}}}))
        self.assertTrue(compatible_cli(json.loads(subprocess.check_output([CLI,"api-info"]))))

    def test_metrics(self):
        for method, expected in [("count",4),("sum",42),("mean",14),("min",0),("max",30)]:
            grid = run(method, [point(139.767125,35.681236,v) for v in [12,30,None,0]])
            self.assertEqual(grid["cells"], [{"id":"8a2f5a32d95ffff","value":expected}])
        grid = run("sum",[point(139.76,35.68,42)])
        render(out / "test.html",grid,"東京駅の観測点","来訪者数（合計）",1,0)

    def test_grid_variants(self):
        tokyo = (139.767125, 35.681236)
        rows = [point(*tokyo, n) for n in (0, 4, None, 8)]
        square = grid_config("square", center=tokyo, size=100, rings=0)
        for grid in [square, grid_config("square", center=tokyo, rings=31), grid_config("h3", 10)] + [
                grid_config("jis-mesh", size=s) for s in [250, 500, 1000]]:
            for method, expected in zip(["count", "sum", "mean", "min", "max"], [4, 12, 4, 0, 8]):
                result = run(method, rows, grid=grid)
                self.assertEqual(result["grid"], grid)
                self.assertEqual([c["value"] for c in result["cells"]], [expected])
        one = run("count", rows + [point(140, 36, None)], grid=square)
        self.assertEqual(one["cells"], [{"id":"0,0", "value":4}])
        for size in [0, 125, 2000]:
            with self.assertRaises(ValueError):
                grid_config("jis-mesh", size=size)
        with self.assertRaises(ValueError):
            grid_config("square", center=tokyo, rings=32)

    def test_validation(self):
        for row in [(181,0,1),(0,90,1),(0,0,float("nan"))]:
            with self.assertRaises(ValueError):
                point(*row)
        with self.assertRaises(ValueError):
            render(out / "bad.html", {"cells": []},"","",0,0)
        rows = [point(120+i*0.01,35,None) for i in range(4097)]
        self.assertEqual(len(run("count", rows[:4096], 12)["cells"]), 4096)
        with self.assertRaises(subprocess.CalledProcessError):
            run("count", rows, 12)

    def cube(self, grid, axes, rows, label):
        from amenonu_qgis.cube import cube_config, check_result
        from amenonu_qgis.core import render_scene
        cfg = cube_config(dict(axes=axes, method="sum", grid=grid))
        path = out / "cube-test.json"
        path.write_text(json.dumps(cfg))
        data = json.loads(subprocess.check_output([CLI, *arguments(path, True)], input=b"".join(rows)))
        check_result(data, cfg)
        render_scene(out / (label+".html"), [dict(name="東京駅周辺（架空）", caption="観測量の合計",
                     dataset=data, rows=len(rows), outside=0, palette="lagoon", height=0, opacity=100)])
        return data["cells"]

    def test_dimensions(self):
        from amenonu_qgis.cube import instant, validate_axes
        start = instant("2025-01-01T09:00:00+09:00")
        self.assertEqual(start, 1735689600000)
        t = dict(field="at", start=start, end=start+3600000, step=1800000)
        z = dict(field="z", start=-10, end=15, step=10)
        grid = grid_config("jis-mesh", size=250)
        rows = [point(139.767,35.681,1,timeMs=start+i) for i in (0,1799999,1800000,3600000)]
        c = self.cube(grid, {"time":t}, rows, "time-only")
        self.assertEqual(sorted((v["timeIndex"],v["value"]) for v in c), [(0,2),(1,1)])
        rows = [point(139.767,35.681,1,altitudeM=h) for h in (-11,-10,-0.1,0,14.9,15)]
        c = self.cube(grid_config("h3"), {"z":z}, rows, "height-only")
        self.assertEqual(sorted((v["zIndex"],v["value"]) for v in c), [(0,2),(1,1),(2,1)])
        p = dict(grid=grid, axes={"time":t}, method="sum")
        for change in (dict(step=0),dict(end=start),dict(step=1000)):
            with self.assertRaises(ValueError):
                validate_axes([p, dict(p, axes={"time":dict(t,**change)})])

    def test_voxel_demo(self):
        start = 1735689600000
        step = 900000
        axes = dict(time=dict(field="at",start=start,end=start+16*step,step=step),
                    z=dict(field="z",start=-30,end=150,step=30))
        grid = grid_config("square",size=50,center=[139.767,35.681],rings=7)
        rows = []
        for f in range(16):
            a = f*math.pi/8
            for x in range(-6,7):
                for y in range(-6,7):
                    d = (x-3*math.cos(a))**2+(y-3*math.sin(a))**2
                    n = int(6*math.exp(-d/12)+2*math.exp(-(x*x+y*y)/32))
                    for h in range(min(6,n)):
                        rows.append(point(139.767+x*.000553,35.681+y*.00045,
                                          round(100*math.exp(-d/16)-h*4+8),
                                          timeMs=start+f*step,altitudeM=h*30-15))
        cells = self.cube(grid, axes, rows, "voxel-demo")
        self.assertEqual(len(cells),len(rows))
        self.assertEqual({c["timeIndex"] for c in cells},set(range(16)))

    def test_ribbon_demo(self):
        from amenonu_qgis.core import render_scene, validate_plan
        plan = dict(source="demo", name="高架", grid=grid_config("original"), visible=True,
                    method="original", field=None, height=-2.5, opacity=100, palette="lagoon",
                    ribbon=dict(mode="absolute", width=12, thickness=1.5, widthField=None, thicknessField=None))
        validate_plan(plan)
        for invalid in (dict(mode="relative"), dict(mode="z"), dict(width=0),
                        dict(thickness=-1), dict(width=float("nan"))):
            with self.assertRaises(ValueError):
                validate_plan(dict(plan, ribbon=dict(plan["ribbon"], **invalid)))

        def road(name, mode, color, width, thickness, points):
            heights = [p[2] for p in points]
            coords = [[139+x/91288, 35+y/111319, h] for x,y,h in points]
            deck = dict(mode=mode, low=min(heights), high=max(heights), width=width, thickness=thickness)
            cell = dict(id="1", kind="line", parts=[coords], ribbon=deck, height=heights[0],
                        style=dict(color=color, alpha=1))
            return dict(name=name, caption="リボン", rows=1, outside=0, palette="lagoon",
                        height=0, opacity=100, dataset=dict(grid=grid_config("original"), cells=[cell]))

        layers = [
            road("高架ランプ", "z", "#dc6534", 11, 1.8,
                 [(230*t-115, 32*math.sin(2*math.pi*t), 2+23*math.sin(math.pi*t)**2)
                  for t in (i/80 for i in range(81))]),
            road("橋梁", "absolute", "#28628a", 13, 2,
                 [(24, -95, 12), (-18, 95, 12)]),
            road("側道", "relative", "#438478", 8, 0.4,
                 [(-93, -68, 0.5), (82, 42, 0.5)]),
            road("直角道路（90°）", "relative", "#8152aa", 12, 2,
                 [(-54, -16, 8), (-54, -108, 8), (65, -108, 8)]),
        ]
        render_scene(out / "ribbon-demo.html", layers)

    def test_profile_demo(self):
        from amenonu_qgis.core import render_scene
        values = [100 + (i%257-128)/2 - (i//257-128)/4 for i in range(66049)]
        samples = [None if 120 <= i%257 <= 136 else v for i,v in enumerate(values)]
        ground = dict(view=dict(center=[139,35], zoom=16), opacity=100, scale=1,
                      image=None, missing=samples.count(None), names=[], credits=[],
                      dem="合成斜面", gridSide=257, samples=samples, range=[min(values),max(values)],
                      heights=[values[y*257+x] for y in range(0,257,16) for x in range(0,257,16)],
                      tiles=[])
        for n in range(16):
            start = (n//4*257 + n%4)*64
            ground["tiles"].append(dict(heights=[values[start+y*257+x] for y in range(65) for x in range(65)]))
        render_scene(out / "profile-demo.html", [], ground)
        # A single-pixel gap below mesh spacing and sub-millimetre variation.
        world = 40075016.68557849
        pixel = world / (32768 * 512)
        ground["pixels"] = dict(crs="EPSG:3857", x=world*139/360 - 256*pixel,
            y=world*math.asinh(math.tan(math.radians(35)))/(2*math.pi) + 256*pixel,
            width=512, height=512, dx=pixel, dy=pixel,
            values=[None if i%512 == 256 else 100+i%512/10000 for i in range(512*512)])
        render_scene(out / "profile-pixels.html", [], ground)

    def test_escape(self):
        bad = "</script><script>alert(1)</script>"
        render(out / "escape.html",run("sum",[point(138,35,None)]),bad,bad,1,0)
        self.assertNotIn(bad,(out / "escape.html").read_text(encoding="utf8"))

    def test_sample(self):
        features = json.loads(Path("sample.geojson").read_text(encoding="utf8"))["features"]
        rows = [point(*f["geometry"]["coordinates"],f["properties"]["visits"]) for f in features]
        grid = run("sum",rows)
        self.assertEqual(sum(c["value"] for c in grid["cells"]),sum(f["properties"]["visits"] for f in features))
        render(out / "sample.html",grid,"東京駅周辺（架空）","visits · 合計",len(rows),0)


if __name__ == "__main__":
    unittest.main()
