"""Render registered QGIS rasters in the SDK's square Web Mercator footprint."""
import base64
import math
from collections import deque

from qgis.PyQt.QtCore import QObject, QTimer, QSize, QBuffer, QIODevice, pyqtSignal
from qgis.PyQt.QtGui import QColor
from qgis.core import (QgsCoordinateReferenceSystem, QgsCoordinateTransform, QgsMapSettings, QgsMapRendererParallelJob,
                       QgsProject, QgsRasterLayer, QgsRasterProjector, QgsRectangle, QgsVectorTileLayer)

WORLD = 40075016.68557849


def extent(view):
    lon, lat = view["center"]
    x = WORLD * lon / 360
    y = WORLD * math.asinh(math.tan(math.radians(lat))) / (2 * math.pi)
    half = WORLD / 2**view["zoom"]
    return QgsRectangle(x-half, y-half, x+half, y+half)


def backgrounds(canvas, options):
    key = options["base"]
    return [layer for layer in canvas.layers()
            if isinstance(layer, (QgsRasterLayer, QgsVectorTileLayer)) and layer.isValid()
            and layer.isInScaleRange(canvas.scale())
            and (key == layer.id() or (key == "*" and layer.id() != options["dem"]))]


SIDE = 257


def observations(block, width, height):
    if not block or not block.isValid():
        raise ValueError("DEMの読み込みに失敗しました。")
    values = [None] * (width * height)
    for row in range(height):
        for col in range(width):
            if not block.isNoData(row, col):
                z = block.value(row, col)
                if math.isfinite(z):
                    values[row*width + col] = z
    return values


def native_pixels(layer, rect, crs):
    # Only axis-aligned CRSs with a known inverse in the offline viewer.
    code = layer.crs().authid()
    if code not in ("EPSG:3857", "EPSG:4326") or not layer.width() or not layer.height():
        return None
    if layer.crs() != crs:
        transform = QgsCoordinateTransform(crs, layer.crs(), QgsProject.instance())
        rect = transform.transformBoundingBox(rect)
    extent = layer.extent()
    dx = extent.width() / layer.width()
    dy = extent.height() / layer.height()
    if not (dx > 0 and dy > 0):
        return None
    left = max(0, math.floor((rect.xMinimum()-extent.xMinimum()) / dx))
    top = max(0, math.floor((extent.yMaximum()-rect.yMaximum()) / dy))
    right = min(layer.width(), math.ceil((rect.xMaximum()-extent.xMinimum()) / dx))
    bottom = min(layer.height(), math.ceil((extent.yMaximum()-rect.yMinimum()) / dy))
    width, height = right-left, bottom-top
    if not (0 < width <= 1024 and 0 < height <= 1024 and width*height <= 262144):
        return None
    x, y = extent.xMinimum()+left*dx, extent.yMaximum()-top*dy
    window = QgsRectangle(x, y-height*dy, x+width*dx, y)
    block = layer.dataProvider().block(1, window, width, height)
    if not block or not block.isValid():
        return None
    return dict(crs=code, x=x, y=y, dx=dx, dy=dy, width=width, height=height,
                values=observations(block, width, height))


def elevations(layer, rect, crs, side=SIDE, margin=True, allow_empty=False):
    if not isinstance(layer, QgsRasterLayer) or not layer.isValid():
        raise ValueError("DEMレイヤーを確認してください。")
    # Pixel centres at the vertices, including the four edges.
    rect = QgsRectangle(rect)
    if margin:
        rect.scale(1152 / 1024)  # SDK pan margin of 64 px on each side.
    rect.grow(rect.width()/(2*(side-1)))
    source = layer.dataProvider()
    if layer.crs() != crs:
        projector = QgsRasterProjector()
        projector.setCrs(layer.crs(), crs, QgsProject.instance().transformContext())
        if not projector.setInput(source):
            raise ValueError("DEMを再投影できません。")
        source = projector
    values = observations(source.block(1, rect, side, side), side, side)
    queue = deque(i for i, z in enumerate(values) if z is not None)
    if not queue and allow_empty:
        return None, len(values), values
    if not queue:
        raise ValueError("表示範囲にDEMの有効値がありません。")
    # Keep a separate raw grid for measurements, independent of display LOD.
    samples = values.copy()
    missing = len(values) - len(queue)
    # Flood from valid samples; never turn NoData into a zero-height cliff.
    while missing and queue:
        i = queue.popleft()
        for j in (i-side, i+side, i-1, i+1):
            if 0 <= j < len(values) and abs(i%side-j%side) <= 1 and values[j] is None:
                values[j] = values[i]
                queue.append(j)
    return values, missing, samples


class Ground(QObject):
    done = pyqtSignal(object, str)

    def __init__(self, parent, canvas, view, options):
        super().__init__(parent)
        self.canvas, self.options = canvas, options
        self.payload = dict(view=view, opacity=options["opacity"], scale=options["scale"],
                            image=None, heights=None, missing=0, names=[], credits=[])
        self.render = None
        self.closed = False

    def start(self):
        QTimer.singleShot(0, self.prepare)

    def prepare(self):
        if self.closed:
            return
        try:
            rect = extent(self.payload["view"])
            crs = QgsCoordinateReferenceSystem("EPSG:3857")
            if self.options["dem"]:
                layer = QgsProject.instance().mapLayer(self.options["dem"])
                self.payload["heights"], self.payload["missing"], self.payload["samples"] = elevations(
                    layer, rect, crs, margin=not self.options.get("scene_export"),
                    allow_empty=self.options.get("wide", False))
                self.payload["gridSide"] = SIDE
                if not self.options.get("scene_export"):
                    self.payload["pixels"] = native_pixels(layer, rect, crs)
                self.payload["dem"] = layer.name()
            layers = backgrounds(self.canvas, self.options)
            if not layers:
                self.finish()
                return
            self.payload["names"] = [layer.name() for layer in layers]
            self.payload["credits"] = list(dict.fromkeys(
                layer.serverProperties().attribution() for layer in layers if layer.attribution()))
            settings = QgsMapSettings(self.canvas.mapSettings())
            settings.setLayers(layers)
            settings.setRotation(0)
            settings.setDestinationCrs(crs)
            settings.setDevicePixelRatio(1)
            settings.setOutputSize(QSize(1024, 1024))
            settings.setExtent(rect)
            settings.setBackgroundColor(QColor(0,0,0,0))
            self.render = QgsMapRendererParallelJob(settings)
            self.render.finished.connect(self.rendered)
            self.render.start()
        except Exception as e:
            self.finish(str(e))

    @staticmethod
    def png(image):
        buffer = QBuffer()
        buffer.open(QIODevice.OpenModeFlag.WriteOnly)
        if not image.save(buffer, "PNG"):
            raise ValueError("背景画像を生成できません。")
        return base64.b64encode(bytes(buffer.data())).decode("ascii")

    def rendered(self):
        if self.closed:
            return
        try:
            if self.render.errors():
                raise ValueError("背景描画エラー。QGISでレイヤーと接続を確認してください。")
            image = self.render.renderedImage()
            if self.options.get("scene_export"):
                self.payload["image"] = self.png(image)
                self.finish()
                return
            self.payload["image"] = self.png(image.scaled(256, 256))
            self.payload["tiles"] = [
                {"image": self.png(image.copy(x*256, y*256, 256, 256))}
                for y in range(4) for x in range(4)]
            self.finish()
        except Exception as e:
            self.finish(str(e))

    def finish(self, error=""):
        if not self.closed:
            self.closed = True
            h = self.payload["heights"]
            if h and not error and not self.options.get("scene_export"):
                tiles = self.payload.setdefault("tiles", [{} for _ in range(16)])
                # Share boundary samples. DEM includes the SDK's extra pan margin.
                size = (SIDE-1)//4
                for i, tile in enumerate(tiles):
                    start = (i//4 * SIDE + i%4) * size
                    tile["heights"] = [h[start + y*SIDE + x] for y in range(size+1) for x in range(size+1)]
                self.payload["range"] = [min(h), max(h)]
                steps = range(0, SIDE, (SIDE-1)//16)
                self.payload["heights"] = [h[y*SIDE+x] for y in steps for x in steps]
            self.done.emit(self.payload if not error else None, error)
            self.deleteLater()

    def cancel(self, message="背景描画を中止しました。"):
        if self.render and self.render.isActive():
            self.render.finished.disconnect(self.rendered)
            self.render.cancel()
        self.finish(message)
