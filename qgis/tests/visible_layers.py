"""Run with the QGIS Python interpreter, not inside a user's project."""
import os
import sys
from tempfile import TemporaryDirectory
from pathlib import Path
from unittest.mock import Mock, patch

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
from qgis.core import (QgsApplication, QgsCoordinateReferenceSystem, QgsFeature, QgsGeometry,
                       QgsProject, QgsRasterLayer, QgsRectangle, QgsVectorLayer)
from qgis.gui import QgsMapCanvas
from qgis.PyQt.QtCore import QEventLoop, QTimer
from qgis.PyQt.QtWidgets import QMainWindow

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from amenonu_qgis import plugin


def vector(kind, name, wkt=None):
    layer = QgsVectorLayer(kind + "?crs=EPSG:4326", name, "memory")
    if wkt:
        feature = QgsFeature()
        feature.setGeometry(QgsGeometry.fromWkt(wkt))
        assert layer.dataProvider().addFeatures([feature])[0]
        layer.updateExtents()
    return QgsProject.instance().addMapLayer(layer)


app = QgsApplication([], True)
app.initQgis()
window = QMainWindow()
canvas = QgsMapCanvas(window)
canvas.setDestinationCrs(QgsCoordinateReferenceSystem("EPSG:4326"))
canvas.setExtent(QgsRectangle(139.74, 35.66, 139.78, 35.70))
point = vector("Point", "観測", "POINT(139.76 35.68)")
line = vector("LineString", "観測", "LINESTRING(139.76 35.68,139.761 35.681)")
area = vector("Polygon", "面", "POLYGON((139.76 35.68,139.761 35.68,139.76 35.681,139.76 35.68))")
empty = vector("Point", "空")
hidden = vector("Point", "非表示")
outside = vector("Point", "縮尺外")
outside.setScaleBasedVisibility(True)
outside.setMinimumScale(1)
assert not outside.isInScaleRange(canvas.scale())
canvas.setLayers([point, empty, line, area, outside])
iface = Mock()
iface.mainWindow.return_value = window
iface.mapCanvas.return_value = canvas
with patch.object(plugin, "QSettings"), patch.object(plugin, "QDesktopServices") as browser:
    dock = plugin.Dock(iface)
    dock.cli.clear()
    dock.external.setChecked(True)
    dock.ground_only.setChecked(True)
    dock.add_visible.click()
    plans = list(dock.plans())
    assert [p["source"] for p, _ in plans] == [x.id() for x in (point, empty, line, area)]
    assert all(enabled and p["method"] == "original" and p["field"] is None for p, enabled in plans)
    assert not dock.ground_only.isChecked()
    dock.add_visible.click()
    assert list(dock.plans()) == plans
    loop = QEventLoop()
    browser.openUrl.side_effect = lambda url: loop.quit() or True
    QTimer.singleShot(15000, loop.quit)
    dock.run.click()
    if dock.job:
        loop.exec() if hasattr(loop, "exec") else loop.exec_()
    print(dock.status.text())
    assert browser.openUrl.call_count == 1 and "3 分析" in dock.status.text() and "空" in dock.status.text()
    dock.analyses.item(0).setCheckState(plugin.Qt.CheckState.Unchecked)
    before = list(dock.plans())
    canvas.setLayers([hidden, point, line, area])
    dock.add_visible.click()
    assert list(dock.plans())[:-1] == before
    assert list(dock.plans())[-1][0]["source"] == hidden.id()
    with TemporaryDirectory() as tmp:
        path = Path(tmp) / "sample.asc"
        path.write_text("ncols 2\nnrows 2\nxllcorner 139.76\nyllcorner 35.68\ncellsize 0.001\n1 2\n3 4\n")
        raster = QgsRasterLayer(str(path), "背景")
        assert raster.isValid()
        QgsProject.instance().addMapLayer(raster)
        canvas.setLayers([point, raster])
        dock.dem.setCurrentIndex(dock.dem.findData(raster.id()))
        dock.add_visible.click()
        assert not dock.base.currentData()
        dock.dem.setCurrentIndex(0)
        dock.add_visible.click()
        assert dock.base.currentData() == "*"
        dock.base.setCurrentIndex(dock.base.findData(raster.id()))
        dock.add_visible.click()
        assert dock.base.currentData() == raster.id()
        dock.shutdown()
        canvas.setLayers([])
        QgsProject.instance().removeMapLayer(raster.id())
print("Visible layers OK")
