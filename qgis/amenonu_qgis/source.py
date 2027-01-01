"""All QGIS reads and coordinate operations run on the GUI thread."""
import math

from qgis.core import (Qgis, QgsCoordinateReferenceSystem, QgsCoordinateTransform,
                       QgsFeatureRequest, QgsGeometry, QgsPointXY, QgsProject,
                       QgsVectorLayer, QgsWkbTypes)
from qgis.PyQt.QtCore import QVariant
from .core import point


def supports(layer):
    kind = Qgis.GeometryType.Point if hasattr(Qgis, "GeometryType") else QgsWkbTypes.PointGeometry
    return (isinstance(layer, QgsVectorLayer) and layer.isValid()
            and layer.geometryType() == kind and not QgsWkbTypes.isMultiType(layer.wkbType()))


def drawable(layer):
    kinds = Qgis.GeometryType if hasattr(Qgis, "GeometryType") else QgsWkbTypes
    return (isinstance(layer, QgsVectorLayer) and layer.isValid() and
            layer.geometryType() in (kinds.Point, kinds.Line, kinds.Polygon))


def temporal_window(canvas):
    settings = canvas.mapSettings()
    if settings.isTemporal():
        window = settings.temporalRange()
        if not window.isInfinite():
            return window
    return None


def apply_time_filter(layer, request, window):
    from qgis.core import QgsVectorLayerTemporalContext, QgsExpression
    props = layer.temporalProperties()
    if window is None or not props.isActive():
        return True
    if not props.isVisibleInTemporalRange(window):
        return False
    context = QgsVectorLayerTemporalContext()
    context.setLayer(layer)
    text = props.createFilterString(context, window)
    if text:
        expression = QgsExpression(text)
        if expression.hasParserError():
            raise ValueError(expression.parserErrorString())
        request.setExpressionContext(layer.createExpressionContext())
        request.setFilterExpression(text)
    return True


def extract(layer, canvas, field, visible, window=None, *, indexed=False, ids=None, axes=None):
    if not layer.crs().isValid():
        raise ValueError("レイヤーのCRSが未定義です。")
    context = QgsProject.instance().transformContext()
    request = QgsFeatureRequest()
    columns = [field] if field else []
    if axes:
        from .cube import dimensions
        for spec in axes.values():
            name = spec["field"]
            if name == "@geometryZ":
                continue
            if layer.fields().indexOf(name) < 0:
                raise ValueError(f"列 {name} がありません。")
            columns.append(name)
    request.setSubsetOfAttributes(list(dict.fromkeys(columns)), layer.fields())
    if window is not None and not apply_time_filter(layer, request, window):
        return (_ for _ in ())
    temporal = None
    if ids is not None:
        # QGIS has one primary filter. Evaluate the time expression on the
        # changed features so setFilterFids does not remove the time predicate.
        if request.filterExpression() is not None:
            from qgis.core import QgsExpression
            temporal = QgsExpression(request.filterExpression().expression())
            expr_context = layer.createExpressionContext()
            request.setSubsetOfAttributes(list(temporal.referencedColumns()) +
                                          ([field] if field else []), layer.fields())
        request.setFilterFids(list(ids))
    source = layer.crs()
    area = None
    if visible:
        settings = canvas.mapSettings()
        source = settings.destinationCrs()
        ring = [QgsPointXY(p.x(), p.y()) for p in settings.visiblePolygon()]
        if len(ring) < 3:
            raise ValueError("表示領域を取得できません。")
        area = QgsGeometry.fromPolygonXY([ring + [ring[0]]])
        request.setDestinationCrs(source, context)
        request.setFilterRect(area.boundingBox())
    transform = QgsCoordinateTransform(source, QgsCoordinateReferenceSystem("EPSG:4326"), context)
    iterator = layer.getFeatures(request)

    def read():
        try:
            for feature in iterator:
                try:
                    if temporal is not None:
                        expr_context.setFeature(feature)
                        match = temporal.evaluate(expr_context)
                        if temporal.hasEvalError():
                            raise ValueError(temporal.evalErrorString())
                        if not match:
                            continue
                    geom = feature.geometry()
                    if geom.isEmpty():
                        raise ValueError("位置情報がありません。")
                    if area is not None and not area.intersects(geom):
                        yield b""
                        continue
                    p = transform.transform(geom.asPoint())
                    v = feature[field] if field else None
                    if isinstance(v, QVariant):
                        v = None if v.isNull() else v.value()
                    value = None if v is None else float(v)
                    if indexed:
                        if value is not None and not math.isfinite(value):
                            raise ValueError(f"集計列 {field} に非有限値があります。")
                        number = "null" if value is None else repr(value)
                        yield (f'[{feature.id()},{{"lon":{p.x()},"lat":{p.y()},"value":{number}}}]\n').encode()
                    else:
                        yield point(p.x(), p.y(), value, **(dimensions(feature, axes) if axes else {}))
                except Exception as error:
                    raise ValueError(f"地物 {feature.id()} でエラー　{error}") from error
        finally:
            iterator.close()
    return read()

def canvas_center(canvas):
    transform = QgsCoordinateTransform(canvas.mapSettings().destinationCrs(),
                                       QgsCoordinateReferenceSystem("EPSG:4326"),
                                       QgsProject.instance().transformContext())
    p = transform.transform(canvas.center())
    return p.x(), p.y()


def camera(canvas):
    """Fit QGIS's rotated footprint on the SDK's 1024px square map."""
    settings = canvas.mapSettings()
    tr = QgsCoordinateTransform(settings.destinationCrs(), QgsCoordinateReferenceSystem("EPSG:4326"),
                                QgsProject.instance().transformContext())
    lon, lat = canvas_center(canvas)
    if not math.isfinite(lon) or not -85.05112878 <= lat <= 85.05112878:
        raise ValueError("3D地図の投影範囲外です。")

    def north(y):
        return math.asinh(math.tan(math.radians(max(-85.05112878, min(85.05112878, y))))) / (2 * math.pi)

    half = 2 ** -22
    polygon = [QgsPointXY(p.x(), p.y()) for p in settings.visiblePolygon()]
    for a, b in zip(polygon, polygon[1:] + polygon[:1]):
        for t in (0, 0.5):
            p = tr.transform(QgsPointXY(a.x() + t * (b.x() - a.x()), a.y() + t * (b.y() - a.y())))
            half = max(half, abs((p.x() - lon + 180) % 360 - 180) / 360,
                       abs(north(p.y()) - north(lat)))
    return {"center": [(lon + 180) % 360 - 180, lat], "zoom": max(2, -math.log2(half))}
