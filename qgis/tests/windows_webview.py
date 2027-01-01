"""Run via qgis-bin --code in a disposable profile, with AMENONU_WEBVIEW_TEST set."""
import os
import ctypes as ct
import sys
import traceback
from pathlib import Path

from qgis.core import QgsFeature, QgsGeometry, QgsProject, QgsVectorLayer
from qgis.PyQt.QtCore import QTimer
from qgis.PyQt.QtGui import QImage
from qgis.utils import iface

work = Path(os.environ["AMENONU_WEBVIEW_TEST"])
sys.path.insert(0, str(work / "package"))
log = work / "result.txt"


def report(message):
    with log.open("a", encoding="utf8") as stream:
        print(message, file=stream)


def test():
    global plugin
    import amenonu_qgis
    from amenonu_qgis.windows_view import WindowsView, library
    assert Path(amenonu_qgis.__file__).resolve().parent == work / "package" / "amenonu_qgis"
    project = QgsProject.instance()
    assert not project.mapLayers() and not project.fileName()
    plugin = amenonu_qgis.classFactory(iface)
    plugin.initGui()
    plugin.open()
    iface.mainWindow().resize(1350, 880)
    dock = plugin.dock
    assert dock.can_embed and not dock.external.isChecked()
    for n in range(2):
        layer = QgsVectorLayer("Polygon?crs=EPSG:3857", f"街区 {n}", "memory")
        features = []
        for i in range(5):
            for j in range(5):
                x, y = 15558760 + i*100 + n*20, 4256800 + j*100
                f = QgsFeature()
                f.setGeometry(QgsGeometry.fromWkt(
                    f"POLYGON(({x} {y},{x+65} {y},{x+65} {y+65},{x} {y+65},{x} {y}))"))
                features.append(f)
        assert layer.dataProvider().addFeatures(features)[0]
        layer.updateExtents()
        project.addMapLayer(layer)
    iface.mapCanvas().setDestinationCrs(layer.crs())
    iface.mapCanvas().setExtent(layer.extent())
    iface.mapCanvas().refresh()
    yield
    dock.add_visible.click()
    assert dock.analyses.count() == 2
    for live in (False, True):
        if live:
            dock.toggle_live()
        else:
            dock.run.click()
        for _ in range(100):
            yield
            view = dock.view_dock
            if view and len(view.panel.state.get("layers", [])) == 2 and not view.notice.isVisible():
                break
        report(dock.status.text())
        assert view and isinstance(view.web, WindowsView)
        report((view.web.title(), view.web.size(), len(view.panel.state)))
        report(view.panel.state.get("layers"))
        assert view.web.title().startswith("Amenonu 3D · ready") and view.panel.state
        assert bool(view.panel.state["live"]) == live
        assert len(view.panel.state["layers"]) == 2
        width = view.web.width()
        iface.mainWindow().resize(1250 if not live else 1350, 850)
        yield
        assert view.web.width() != width
        view.panel.controls["split"].click()
        view.panel.controls["gap"].setValue(35)
        for _ in range(20):
            yield
            if view.panel.state["split"] and view.panel.state.get("gap") == "35":
                break
        report((view.panel.state["split"], view.panel.state.get("gap")))
        assert view.panel.state["split"] and view.panel.state["gap"] == "35"
        yield
        path = work / f"live-{live}.png"
        capture = library().captureView
        capture.argtypes = [ct.c_void_p, ct.c_wchar_p]
        capture.restype = ct.c_long
        assert capture(view.web.handle, str(path)) == 0
        for _ in range(20):
            yield
            image = QImage(str(path))
            if not image.isNull():
                break
        assert not image.isNull()
        assert abs(image.width() - view.web.width() * view.web.devicePixelRatioF()) <= 1
        colors = {image.pixel(x, y) for x in range(0, image.width(), 3)
                  for y in range(0, image.height(), 3)}
        report(("colors", len(colors), image.size()))
        assert len(colors) > 20
        view.close()
        yield
        assert dock.view_dock is None and not dock.live
    report("PASS")


def advance():
    try:
        next(steps)
        QTimer.singleShot(250, advance)
        return
    except StopIteration:
        pass
    except Exception:
        report(traceback.format_exc())
    if plugin:
        plugin.unload()
        QgsProject.instance().clear()
    iface.mainWindow().close()


report("Starting")
plugin = None
steps = test()
QTimer.singleShot(1200, advance)
