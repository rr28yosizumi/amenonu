"""Read QGIS geometries and renderer results on the GUI thread, in bounded batches."""
import json
import math
from time import monotonic

from qgis.PyQt.QtCore import QObject, QTimer, pyqtSignal
from qgis.core import (QgsCoordinateReferenceSystem, QgsCoordinateTransform, QgsFeatureRequest,
                       QgsGeometry, QgsWkbTypes, QgsPointXY, QgsProject, QgsRectangle, QgsRenderContext, Qgis, QgsSymbolLayer, NULL)

from .source import apply_time_filter

MAX_FEATURES = 100_000
MAX_VERTICES = 1_000_000


def style(symbol, context, layer, kind, export=False):
    first = symbol.symbolLayer(0)
    notices = []
    casing = outline = None
    if export:
        from qgis.PyQt.QtCore import Qt
        parts = [symbol.symbolLayer(i) for i in range(symbol.symbolLayerCount())]
        parts = [p for p in parts if not hasattr(p, "enabled") or p.enabled()]
        if not parts:
            return dict(alpha=0)
        preferred = {"line": "SimpleLine", "point": "SimpleMarker", "polygon": "SimpleFill"}[kind]
        simple = [p for p in parts if p.layerType() == preferred]
        first = simple[-1] if simple else parts[-1]
        if not simple:
            notices.append("SVG・パターン等を基本記号に置換")
        if kind == "line" and len(simple) > 1:
            casing = simple[-2]
        if kind == "polygon" and parts[-1].layerType() == "SimpleLine":
            outline = parts[-1]
        if len(parts) > 1:
            notices.append("複合記号を主記号と輪郭に集約")
        if kind == "polygon" and hasattr(first, "brushStyle") and first.brushStyle() not in (
                Qt.BrushStyle.SolidPattern, Qt.BrushStyle.NoBrush):
            notices.append("網掛けを単色に置換")
        if kind == "line" and hasattr(first, "penStyle") and first.penStyle() != Qt.PenStyle.SolidLine:
            notices.append("破線等を実線に置換")
    properties = first.dataDefinedProperties()
    prop = QgsSymbolLayer.Property
    expression = context.expressionContext()

    def resolve(key, fallback, color=False, properties=properties):
        if not properties.isActive(key):
            return fallback
        evaluate = properties.valueAsColor if color else properties.valueAsDouble
        value, ok = evaluate(key, expression, fallback)
        return value if ok else fallback

    color = resolve(prop.StrokeColor if kind == "line" else prop.FillColor, first.color() if export else symbol.color(), True)
    angle = 0
    width = 1.0
    shape = "circle"
    stroke = None
    if kind == "point":
        marker = first if export and first.layerType() == "SimpleMarker" else symbol
        width = context.convertToPainterUnits(resolve(prop.Size, marker.size()), marker.sizeUnit())
        angle = resolve(prop.Angle, marker.angle())
        if hasattr(first, "shape"):
            shape = str(getattr(first.shape(), "name", "")).lower()
            if hasattr(first, "encodeShape"):
                shape = first.encodeShape(first.shape()).lower()
    elif kind == "line":
        if export and first.layerType() == "SimpleLine":
            width = context.convertToPainterUnits(resolve(prop.StrokeWidth, first.width()), first.widthUnit())
        else:
            width = context.convertToPainterUnits(resolve(prop.StrokeWidth, symbol.width()), symbol.outputUnit())
    if kind != "line":
        if all(hasattr(first, k) for k in ("strokeColor", "strokeWidth", "strokeWidthUnit")):
            pen = resolve(prop.StrokeColor, first.strokeColor(), True)
            size = context.convertToPainterUnits(resolve(prop.StrokeWidth, first.strokeWidth()), first.strokeWidthUnit())
            if pen.alpha() and size > 0:
                stroke = [pen.name(), min(256 if export else 20, size)]
    if export:
        fill = color.alpha() > 0 and not (hasattr(first, "brushStyle") and first.brushStyle() == Qt.BrushStyle.NoBrush)
        if hasattr(first, "strokeStyle") and first.strokeStyle() == Qt.PenStyle.NoPen:
            stroke = None
        if casing or outline:
            line = casing or outline
            attrs = line.dataDefinedProperties()
            pen = resolve(prop.StrokeColor, line.color(), True, attrs)
            size = context.convertToPainterUnits(resolve(prop.StrokeWidth, line.width(), False, attrs), line.widthUnit())
            if casing:
                size = (size - width) / 2
            if size > 0 and pen.alpha() and line.penStyle() != Qt.PenStyle.NoPen:
                stroke = [pen.name(), min(256, size)]
        if stroke and fill and pen.alpha() != color.alpha():
            notices.append("輪郭線の透過率を塗りに統一")
        alpha = color.alphaF() if fill else (pen.alphaF() if stroke else 0)
        if kind == "line" and hasattr(first, "penStyle") and first.penStyle() == Qt.PenStyle.NoPen:
            alpha = 0
        if not 0.8 <= width <= 256:
            notices.append("記号幅を0.8〜256pxに調整")
        return dict(color=color.name(), alpha=alpha*symbol.opacity()*layer.opacity(), fill=fill,
                    width=min(256, max(0.8, width)), shape=shape, angle=angle, stroke=stroke, notices=notices)
    return dict(color=color.name(), alpha=color.alphaF()*symbol.opacity()*layer.opacity(),
                width=min(100, max(0.8, width)), shape=shape, angle=angle, stroke=stroke)


def originals(layer, canvas, plan, window, ids, token):
    if not layer.crs().isValid():
        raise ValueError("レイヤーのCRSが未定義です。")
    settings = canvas.mapSettings()
    request = QgsFeatureRequest()
    if window is not None and not apply_time_filter(layer, request, window):
        return
    if ids is not None:
        request.setFilterFids(list(ids))
    project = QgsProject.instance()
    crs = layer.crs()
    context = project.transformContext()
    area = None
    if plan["visible"]:
        ring = [QgsPointXY(p.x(), p.y()) for p in settings.visiblePolygon()]
        area = QgsGeometry.fromPolygonXY([ring + [ring[0]]])
        area.transform(QgsCoordinateTransform(settings.destinationCrs(), crs, context))
        request.setFilterRect(area.boundingBox())
    to_geo = QgsCoordinateTransform(crs, QgsCoordinateReferenceSystem("EPSG:4326"), context)
    tile = None
    if "tile" in plan:
        (west, south), (east, north) = plan["tile"]
        tile = QgsRectangle(west, south, east, north)
        from_geo = QgsCoordinateTransform(QgsCoordinateReferenceSystem("EPSG:4326"), crs, context)
        request.setFilterRect(from_geo.transformBoundingBox(tile))
    kind = {Qgis.GeometryType.Point:"point", Qgis.GeometryType.Line:"line",
            Qgis.GeometryType.Polygon:"polygon"}[layer.geometryType()]
    ribbon = plan.get("ribbon")
    mode = ribbon["mode"] if ribbon else "relative"
    if ribbon:
        if kind != "line":
            raise ValueError("リボンにはラインレイヤーを指定してください。")
        if mode == "z" and not QgsWkbTypes.hasZ(layer.wkbType()):
            raise ValueError("頂点ZにはZ座標を持つラインが必要です。")
        numeric = {f.name() for f in layer.fields() if f.isNumeric()}
        for field in (ribbon["widthField"], ribbon["thicknessField"]):
            if field and field not in numeric:
                raise ValueError(f"リボンの数値列 {field} を再設定してください。")
    render = QgsRenderContext.fromMapSettings(settings)
    render.setExpressionContext(layer.createExpressionContext())
    if layer.renderer() is None:
        raise ValueError("QGISのシンボルを設定してください。")
    renderer = layer.renderer().clone()
    renderer.startRender(render, layer.fields())
    try:
        iterator = layer.getFeatures(request)
        try:
            for feature in iterator:
                geom = feature.geometry()
                if geom.isEmpty() or (area is not None and not area.intersects(geom)):
                    yield None
                    continue
                render.expressionContext().setFeature(feature)
                symbol = renderer.symbolForFeature(feature, render)
                if symbol is None:
                    yield None
                    continue
                appearance = style(symbol, render, layer, kind, plan.get("clip", False))
                if appearance["alpha"] <= 0:
                    yield None
                    continue
                height = plan["height"]
                if plan["field"]:
                    value = feature[plan["field"]]
                    if value is not None and value != NULL:
                        height = float(value)
                minimum = -100000 if mode == "absolute" else 0
                if not minimum <= height <= 100000:
                    raise ValueError(f"地物 {feature.id()} の高さは{minimum}〜100,000 mで指定してください。")
                geom.convertToStraightSegment()
                vertices = geom.constGet().nCoordinates()
                if vertices > MAX_VERTICES:
                    raise ValueError("原形の頂点が多すぎます。形状を簡略化してください。")
                if plan.get("clip") and not area.contains(geom):
                    geom = geom.intersection(area)
                    if geom.isEmpty() or geom.type() != layer.geometryType():
                        yield None
                        continue
                geom.transform(to_geo)
                if tile is not None and not tile.contains(geom.boundingBox()):
                    geom = geom.intersection(QgsGeometry.fromRect(tile))
                    if geom.isEmpty() or geom.type() != layer.geometryType():
                        yield None
                        continue
                    vertices = geom.constGet().nCoordinates()
                box = geom.boundingBox()
                if not (-180 <= box.xMinimum() <= box.xMaximum() <= 180 and
                        -85.05112878 <= box.yMinimum() <= box.yMaximum() <= 85.05112878):
                    raise ValueError("3D投影範囲外の地物があります。")
                obj = json.loads(geom.asJson(10))
                multi = obj["type"].startswith("Multi")
                coords = obj["coordinates"]
                parts = coords if multi else [coords]
                cell = dict(id=token(feature.id()), kind=kind, height=height,
                            parts=parts, vertices=vertices, style=appearance)
                if ribbon:
                    deck = cell["ribbon"] = dict(mode=mode, low=height, high=height)
                    for key, label in (("width", "幅員"), ("thickness", "厚み")):
                        field = ribbon[key + "Field"]
                        value = feature[field] if field else None
                        size = ribbon[key] if value is None or value == NULL else float(value)
                        if not 0 <= size <= 100000 or (key == "width" and not size):
                            raise ValueError(f"地物 {feature.id()} の{label}が範囲外です。")
                        deck[key] = size
                    if mode == "z":
                        low, high = math.inf, -math.inf
                        for part in parts:
                            for pt in part:
                                if (len(pt) < 3 or not isinstance(pt[2], (int, float))
                                        or not -100000 <= pt[2] <= 100000):
                                    raise ValueError(f"地物 {feature.id()} の頂点Zを確認してください。")
                                low, high = min(low, pt[2]), max(high, pt[2])
                        deck.update(low=low, high=high)
                yield feature.id(), cell
        finally:
            iterator.close()
    finally:
        renderer.stopRender(render)


class Original(QObject):
    done = pyqtSignal(object, str)
    progress = pyqtSignal(int)
    outside = 0

    def __init__(self, parent, key, plan, layer, canvas):
        super().__init__(parent)
        self.key, self.plan, self.layer, self.canvas = key, plan, layer, canvas
        self.timer = QTimer(self)
        self.timer.timeout.connect(self.pump)
        self.rows = None
        self.cells = {}
        self.tokens = {}
        self.reverse = {}
        self.vertices = 0
        self.count = self.sequence = 0

    def token(self, fid):
        if fid not in self.tokens:
            self.sequence += 1
            self.tokens[fid] = str(self.sequence)
        return self.tokens[fid]

    def start(self, window=None, ids=None):
        for fid in ids or ():
            key = self.tokens.get(fid)
            if key in self.cells:
                self.vertices -= self.cells.pop(key)["vertices"]
                self.reverse.pop(key)
        self.changed = ids
        self.rows = originals(self.layer, self.canvas, self.plan, window, ids, self.token)
        self.timer.start(1)

    def pump(self):
        deadline = monotonic() + 0.004
        try:
            while monotonic() < deadline:
                row = next(self.rows)
                if row is None:
                    continue
                fid, cell = row
                self.vertices += cell["vertices"]
                self.cells[cell["id"]] = cell
                self.reverse[cell["id"]] = fid
                if len(self.cells) > MAX_FEATURES or self.vertices > MAX_VERTICES:
                    raise ValueError("原形の上限（10万地物・100万頂点）を超えました。範囲を絞ってください。")
            self.progress.emit(len(self.cells))
        except StopIteration:
            self.timer.stop()
            self.rows = None
            for fid in self.changed or ():
                if self.tokens.get(fid) not in self.cells:
                    self.tokens.pop(fid, None)
            self.count = len(self.cells)
            self.done.emit(dict(grid={"type":"original"}, cells=list(self.cells.values())), "")
        except Exception as error:
            self.cancel(str(error))

    def cancel(self, message="処理を中止しました。"):
        self.timer.stop()
        if self.rows is not None:
            self.rows.close()
            self.rows = None
            self.done.emit(None, message)
        self.deleteLater()
