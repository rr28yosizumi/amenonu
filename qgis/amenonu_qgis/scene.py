"""Convert completed QGIS jobs to the public Amenonu Scene draft 1 and 2 contracts."""
import base64
import csv
import json
import math
import re
import tempfile
import zipfile
from pathlib import Path

PALETTES = {
    "lagoon": ["#a6dbd5", "#53c5ab", "#168e94", "#1766a1", "#504493"],
    "sunset": ["#ffe8a0", "#ffbd65", "#fb824a", "#dd414c", "#9a2240"],
    "forest": ["#daf1ad", "#93d492", "#54af73", "#228655", "#08573a"],
    "violet": ["#ead4fc", "#ce9ff4", "#ab6ad6", "#8040b1", "#462575"],
}
MODES = {"overview": "desktop", "model": "vr-table", "walk": "vr-field", "desk": "ar-table"}


def identifier(value):
    if not re.fullmatch(r"[a-z][a-z0-9_-]{0,63}", value):
        raise ValueError("IDは英小文字で開始し、英小文字・数字・_・- の64文字以内で指定してください。")
    return value


def public(value):
    value = value.strip()
    if not value or len(value) > 512 or re.search(
            r"[\x00-\x1f\\]|(?:file|data|javascript):|(?:^|\s)/|://[^/\s]*@|"
            r"(?:token|api[_-]?key|password|secret|signature|authcfg)\s*[=:]", value, re.I):
        raise ValueError("公開項目は1〜512文字で入力し、ローカルパス・認証情報を除いてください。")
    return value


def revision(value):
    if type(value) is not int or not 1 <= value <= 9007199254740991:
        raise ValueError("版には正の整数を指定してください。")
    return value


def bounds(view):
    lon, lat = view["center"]
    zoom = view["zoom"]
    if not 2 <= zoom <= 22 or not -85.05112878 <= lat <= 85.05112878:
        raise ValueError("表示範囲を確認してください。")
    half = 2 ** -zoom
    y = math.asinh(math.tan(math.radians(lat)))
    result = [[lon + s * half * 360, math.degrees(math.atan(math.sinh(y + s * half * 2 * math.pi)))]
              for s in (-1, 1)]
    if any(not (-180 <= x <= 180 and -85.05112878 <= y <= 85.05112878) for x, y in result):
        raise ValueError("日付変更線や投影限界をまたがないよう範囲を縮めてください。")
    return result


STYLE_FIELDS = dict(opacity="opacity", widthPx="width", sizePx="size", angleDeg="angle",
                    shape="shape", strokeColor="stroke", strokeWidthPx="stroke_width", fill="fill")


def scene_properties(cell, report):
    style = cell["style"]
    kind = cell["kind"]
    notices = set(style.get("notices", []))
    opacity = style.get("alpha", 1)
    if not 0 <= opacity <= 1:
        raise ValueError("地物の不透明度が不正です。")
    props = {"opacity": opacity}
    if kind != "polygon":
        width = style.get("width", 1)
        if not 0 < width <= 256:
            raise ValueError("記号の幅は0より大きく256 px以内にしてください。")
        props["size" if kind == "point" else "width"] = width
    if kind != "line":
        props["fill"] = bool(style.get("fill", True))
    if kind == "point":
        shape = style.get("shape", "circle")
        if shape not in ("circle", "square", "triangle", "diamond"):
            notices.add("未対応の点記号を円に置換")
            shape = "circle"
        props.update(shape=shape, angle=style.get("angle", 0) % 360)
    if style.get("stroke"):
        color, width = style["stroke"]
        if not re.fullmatch("#[a-fA-F0-9]{6}", color) or not 0 <= width <= 256:
            raise ValueError("輪郭線の色または幅が不正です。")
        props.update(stroke=color, stroke_width=width)
    for reason in notices:
        counts = report["approximations"]
        counts[reason] = counts.get(reason, 0) + 1
    return props


def geojson(cells, region, report, layer, labels, extended):
    (west, south), (east, north) = region

    def xy(coords, depth):
        if depth:
            return [xy(point, depth - 1) for point in coords]
        report["vertices"] += 1
        x, y = coords[:2]  # Do not publish source Z/M.
        if not west - 1e-9 <= x <= east + 1e-9 or not south - 1e-9 <= y <= north + 1e-9:
            raise ValueError("範囲外の頂点があります。表示範囲を調整してください。")
        return [max(west, min(east, x)), max(south, min(north, y))]

    features = []
    fields = set()
    report.update(approximations={}, labels=0)
    if labels is not None:
        layer["labelField"] = "label"
    for cell in cells:
        kind, depth = {"point": ("Point", 0), "line": ("LineString", 1),
                       "polygon": ("Polygon", 2)}[cell["kind"]]
        parts = cell["parts"]
        multi = len(parts) > 1
        color = cell["style"]["color"]
        if not re.fullmatch("#[a-fA-F0-9]{6}", color):
            raise ValueError("地物の色が不正です。")
        props = dict(height=cell["height"], color=color)
        if extended:
            appearance = scene_properties(cell, report)
            fields.update(appearance)
            props.update(appearance)
        if labels is not None:
            value = labels.get(cell["id"])
            if value is not None and str(value).strip():
                props["label"] = public(str(value))
                report["labels"] += 1
        features.append(dict(type="Feature", properties=props,
                             geometry=dict(type=("Multi" if multi else "") + kind,
                                           coordinates=xy(parts if multi else parts[0], depth + multi))))
    if fields:
        layer["styleFields"] = {key: value for key, value in STYLE_FIELDS.items() if value in fields}
    return dict(type="FeatureCollection", features=features)


def encode(data):
    return json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")


def sources(results, ground):
    if ground and ground.get("image"):
        yield "background-png", "背景", ground
    if ground and ground.get("samples"):
        yield "dem-json", "地形", ground
    for item in results:
        data = item["dataset"]
        fmt = ("geojson" if data.get("grid", {}).get("type") == "original" else
               "cube-v1" if data["schemaVersion"] == "atlas-cube/1.0" else "grid-v1")
        yield fmt, item["name"], item


def convert(fmt, item, view, layer, report, meta, extended):
    if fmt == "background-png":
        layer["opacity"] = item["opacity"] / 100
        report["approximation"] = "背景を北上PNGに合成。ラベルも含む。"
        return base64.b64decode(item["image"], validate=True)
    if fmt == "dem-json":
        samples = item["samples"]
        n = math.isqrt(len(samples))
        if n < 2 or n * n != len(samples):
            raise ValueError("DEMの寸法が不正です。")
        report.update(count=len(samples), missing=samples.count(None), approximation="EPSG:3857の等間隔格子に再標本化")
        return encode(dict(columns=n, rows=n, samplesM=samples))
    data = item["dataset"]
    cells = data["cells"]
    report.update(count=len(cells), rows=item["rows"], outside=item["outside"])
    layer["opacity"] = item["opacity"] / 100
    if fmt == "geojson":
        layer.update(colorField="color", height=dict(reference="ground", field="height"))
        report["approximation"] = ("表示域で切り出し。Z/Mとラベルの書体・配置は除外。" if extended else
                                   "草案1互換。地物別の不透明度・線幅・輪郭・点記号・Z/Mは除外。")
        report["vertices"] = 0
        return encode(geojson(cells, bounds(view), report, layer, meta.get("labels"), extended))
    # Spatial's dataset config has already been matched against the submitted job.
    # Keep only documented fields from its per-cell output.
    allowed = ("id", "value", "timeIndex", "zIndex") if fmt == "cube-v1" else ("id", "value")
    data = dict(data, cells=[{k: c[k] for k in allowed if k in c} for c in cells])
    values = [c["value"] for c in cells if c["value"] is not None]
    lo, hi = min(values, default=0), max(values, default=1)
    if lo == hi:
        lo, hi = (min(lo, 0), max(hi, 0)) if lo else (0, 1)
    span = 2 * 40075016.68557849 * math.cos(math.radians(view["center"][1])) / 2 ** view["zoom"]
    layer["scale"] = dict(colors=PALETTES[item["palette"]], domain=[lo, hi], missingColor="#89969c",
                          maxHeightM=item["height"] or min(100000, span * 0.24))
    report.update(missing=len(cells)-len(values), approximation="全ビン共通の連続配色。格子の境界は切り抜かない。")
    return encode(data)


def profile_line(path, region):
    """Take coordinates only from the viewer's CSV, never its derived measurements."""
    (west, south), (east, north) = region
    points = []
    with open(path, encoding="utf-8-sig", newline="") as stream:
        reader = csv.DictReader(stream)
        for row in reader:
            try:
                x, y = float(row["longitude"]), float(row["latitude"])
            except (ValueError, TypeError, KeyError):
                raise ValueError("断面CSVのlongitude・latitude列を確認してください。") from None
            if not (west <= x <= east and south <= y <= north):
                raise ValueError("断面線が公開範囲の外にあります。")
            if not points or points[-1] != [x, y]:
                points.append([x, y])
            if len(points) > 4096:
                raise ValueError("断面線の頂点は4,096点以内にしてください。")
    if len(points) < 2:
        raise ValueError("断面線には異なる2点以上が必要です。")
    return points


def presets(options, view, layers):
    result = []
    for key, mode in MODES.items():
        def setting(name):
            return options[key + "_" + name] if key + "_" + name in options else options[name]

        visible = [layer["id"] for layer, meta in zip(layers, options["assets"]) if key in meta.get("modes", MODES)]
        p = dict(id=key, mode=mode, center=view["center"], zoom=view["zoom"],
                 bearingDeg=setting("bearing"), relief=1 if key == "walk" else setting("relief"),
                 visible=visible, quality=setting("quality"), requires=[] if key == "overview" else ["local-floor"])
        if (not visible or not 0 <= p["bearingDeg"] < 360 or not 1 <= p["relief"] <= 20
                or p["quality"] not in ("low", "medium", "high")):
            raise ValueError(f"{mode} の表示レイヤーとプリセットの値を確認してください。")
        if key == "walk":
            p["start"] = view["center"]
        if key in ("model", "desk"):
            p["modelWidthM"] = setting("width")
            if not p["modelWidthM"] > 0:
                raise ValueError("卓上模型の幅を確認してください。")
        if key == "desk":
            p["placement"] = "horizontal-hit-test" if options["hit"] else "fixed"
            if options["hit"]:
                p["requires"].append("hit-test")
        result.append(p)
    return result


def export_scene(folder, view, results, ground, options):
    """Publish a fresh version only after all resources and the private report succeed."""
    delivery = options["delivery"]
    settings = delivery == "settings"
    if delivery not in ("package", "hosted", "settings") or options["default"] not in MODES:
        raise ValueError("配布方式・初期プリセットを確認してください。")
    scene = dict(schemaVersion="amenonu-scene/1.0-draft.1", id=identifier(options["id"]),
                 revision=revision(options["revision"]), title=public(options["title"]), crs="OGC:CRS84",
                 vertical=dict(unit="m", datum=public(options["datum"])), bounds=bounds(view),
                 origin=view["center"], delivery=delivery, assets=[], layers=[], defaultPreset=options["default"])
    items = list(sources(results, ground))
    if not items or len(items) > 256 or len(items) != len(options["assets"]):
        raise ValueError("出力対象を再確認してください。")
    extended = options.get("extended", False) and any(fmt == "geojson" for fmt, _, _ in items)
    if extended:
        scene["schemaVersion"] = "amenonu-scene/1.0-draft.2"
    stem = f'{scene["id"]}-r{scene["revision"]}'
    zipped = delivery == "package" and options["zip"]
    folder = Path(folder)
    destination = folder / (stem + ".zip" if zipped else stem)
    private = folder / (destination.name + ".report.json")
    if any(p.exists() or p.is_symlink() for p in (destination, private)):
        raise ValueError("同名の出力があります。版を増やすか別のフォルダーを選択してください。")
    reports = []
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        root = Path(tmp) / "public"
        root.mkdir()
        if not settings:
            (root / "assets").mkdir()
        for (fmt, _, item), meta in zip(items, options["assets"]):
            key = identifier(meta["id"])
            if not meta.get("modes", MODES):
                raise ValueError("全モードで非表示の資産を除くには分析設定から外してください。")
            if any(a["id"] == key for a in scene["assets"]):
                raise ValueError("資産IDが重複しています。")
            allowed = meta["redistributable"] is True
            if not settings and not allowed:
                raise ValueError("全資産の再配布許可を確認するか「設定のみ」を選択してください。")
            asset = dict(id=key, revision=revision(meta["revision"]), format=fmt, credit=public(meta["credit"]),
                         license=public(meta["license"]), redistributable=allowed)
            layer = dict(id=key, asset=key, name=public(meta["name"]), opacity=1)
            report = dict(id=key, count=1, outside=0, missing=0)
            payload = convert(fmt, item, view, layer, report, meta, extended)
            if report.get("vertices", 0) + sum(r.get("vertices", 0) for r in reports) > 500000:
                raise ValueError("原形がSDKの上限50万頂点を超えています。表示域を狭めてください。")
            if fmt == "dem-json" and options.get("profile"):
                scene["profiles"] = [dict(id="section", terrain=key, line=options["profile"])]
            if settings:
                asset["catalog"] = identifier(options["catalog"])
            else:
                ext = {"background-png": "png", "geojson": "geojson"}.get(fmt, "json")
                asset["path"] = f"assets/{key}.{ext}"
                (root / asset["path"]).write_bytes(payload)
            report.update(bytes=0 if settings else len(payload))
            reports.append(report)
            scene["assets"].append(asset)
            scene["layers"].append(layer)
        scene["presets"] = presets(options, view, scene["layers"])
        manifest = encode(scene)
        if len(manifest) > 4 * 1024 ** 2 or len(manifest) + sum(r["bytes"] for r in reports) > 64 * 1024 ** 2:
            raise ValueError("SDKの読込上限を超えています。公開範囲またはレイヤー数を減らしてください。")
        (root / "scene.json").write_bytes(manifest)
        output = root
        if zipped:
            output = Path(tmp) / "bundle.zip"
            with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:
                for path in sorted(root.rglob("*")):
                    if path.is_file():
                        archive.write(path, path.relative_to(root))
        with private.open("xb") as stream:
            stream.write(encode(dict(bounds=scene["bounds"], assets=reports)))
        try:
            output.rename(destination)
        except OSError:
            private.unlink()
            raise
    return destination
