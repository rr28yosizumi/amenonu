"""Portable input/output. Spatial performs the actual aggregation."""
import json
import math
from pathlib import Path

BASE = Path(__file__).resolve().parent
METHODS = {"count": "件数", "sum": "合計", "mean": "平均", "min": "最小", "max": "最大"}


PALETTES = {"lagoon": "青緑", "sunset": "夕焼け", "forest": "森林", "violet": "紫"}
RIBBON_MODES = {"relative": "地表相対高", "absolute": "絶対標高", "z": "頂点Z（標高）"}
GRIDS = {"h3": "H3", "square": "正方形", "jis-mesh": "標準地域メッシュ", "original": "原形（QGISシンボル）"}


def grid_config(kind, resolution=10, size=100, center=None, rings=5):
    if kind == "original":
        return {"type": kind}
    if kind == "h3" and isinstance(resolution, int) and 0 <= resolution <= 15:
        return {"type": kind, "resolution": resolution}
    if kind == "jis-mesh" and size in (250, 500, 1000):
        return {"type": kind, "size": size}
    if kind == "square" and isinstance(size, int) and 1 <= size <= 100000:
        if not isinstance(rings, int) or not 0 <= rings <= 31:
            raise ValueError("正方形の周数は0〜31です。")
        if not center or len(center) != 2:
            raise ValueError("中心を経度, 緯度の順に入力してください。")
        lon, lat = map(float, center)
        point(lon, lat, None)
        return {"type": kind, "center": [lon, lat], "size": size, "rings": rings}
    raise ValueError("格子の設定を確認してください。")


def config(resolution, method, grid=None):
    if method not in METHODS or not 0 <= resolution <= 15:
        raise ValueError("H3設定が不正です。")
    return {"schemaVersion": "1.0", "crs": "OGC:CRS84",
            "grid": grid or grid_config("h3", resolution),
            "metric": {"name": "observations", "unit": "件" if method == "count" else "",
                       "aggregation": method}, "cells": []}


def compatible_cli(info):
    try:
        live = info["cli"]["live"]
        return live["protocol"] == 1 and live["maxCells"] >= 4096
    except (KeyError, TypeError):
        return False


def point(lon, lat, value, **dimensions):
    if not (-180 <= lon <= 180 and -85.05112878 <= lat <= 85.05112878):
        raise ValueError("投影可能な経緯度を超えています。CRSと対象範囲を確認してください。")
    if value is not None and not math.isfinite(value):
        raise ValueError("集計列に非有限値があります。")
    return (json.dumps(dict(lon=lon, lat=lat, value=value, **dimensions), allow_nan=False) + "\n").encode()


def arguments(path, cube=False):
    return ["cube" if cube else "aggregate", str(path), "-", "--format", "ndjson",
            "--max-cells", "65536" if cube else "4096", "--no-spill", "--threads", "2"]


def render(output, dataset, name, caption, rows, height):
    render_scene(output, [dict(dataset=dataset, name=name, caption=caption, rows=rows,
                               height=height, palette="lagoon", opacity=100, outside=0)])


def render_scene(output, layers, ground=None):
    if not layers and not ground:
        raise ValueError("表示する分析がありません。")
    for layer in layers:
        cells = layer["dataset"]["cells"]
        if not cells:
            raise ValueError("表示できる点がありません。表示範囲を確認してください。")
        if "config" not in layer["dataset"] and layer["dataset"]["grid"]["type"] != "original" and len(cells) > 4096:
            raise ValueError("4,096セルを超えています。格子を粗くしてください。")
        if (layer["palette"] not in PALETTES or not 0 <= layer["opacity"] <= 100
                or not 0 <= layer["height"] <= 100000):
            raise ValueError("分析の表示設定が不正です。")
    output.write_text(viewer_html({"layers": layers, "ground": ground}), encoding="utf8")


def viewer_html(scene):
    payload = json.dumps(scene, allow_nan=False)
    template = (BASE / "viewer.html").read_text(encoding="utf8")
    bundle = (BASE / "viewer.js").read_text(encoding="utf8")
    # Insert the data last so even placeholder-like layer names are inert.
    html = template.replace("__VIEWER__", bundle.replace("</script", r"<\/script"))
    return html.replace("__SCENE__", payload.replace("<", r"\u003c"), 1)


def validate_plan(p):
    if "axes" in p:
        from .cube import cube_config
        cube_config(p)
    if set(p) - {"axes", "ribbon"} != {"name", "source", "method", "grid", "palette", "opacity", "height", "visible", "field"}:
        raise ValueError("不明な分析設定です。")
    grid = p["grid"]
    canonical = grid_config(grid["type"], grid.get("resolution"), grid.get("size"),
                            grid.get("center"), grid.get("rings"))
    original = grid["type"] == "original"
    minimum = 0
    if "ribbon" in p:
        r = p["ribbon"]
        if (not original or "axes" in p or not isinstance(r, dict)
                or set(r) != {"mode", "width", "thickness", "widthField", "thicknessField"}
                or r["mode"] not in tuple(RIBBON_MODES)
                or any(v is not None and (not isinstance(v, str) or not v)
                       for v in (r["widthField"], r["thicknessField"]))
                or any(type(r[k]) not in (int, float) for k in ("width", "thickness"))
                or not 0 < r["width"] <= 100000 or not 0 <= r["thickness"] <= 100000
                or (r["mode"] == "z" and (p["field"] or p["height"]))):
            raise ValueError("リボンの設定を確認してください。")
        if r["mode"] == "absolute":
            minimum = -100000
    valid_column = isinstance(p["field"], str) and bool(p["field"])
    if p["method"] == "count":
        valid_column = p["field"] is None
    elif original:
        valid_column = valid_column or p["field"] is None
    if (grid != canonical or not all(isinstance(p[k], str) and p[k] for k in ("name", "source"))
            or (p["method"] != "original" if original else p["method"] not in METHODS) or p["palette"] not in PALETTES
            or not isinstance(p["visible"], bool)
            or type(p["height"]) not in ((int, float) if "ribbon" in p else (int,)) or not minimum <= p["height"] <= 100000
            or not isinstance(p["opacity"], int) or not 0 <= p["opacity"] <= 100
            or not valid_column):
        raise ValueError("分析設定を確認してください。")
