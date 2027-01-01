"""Real Qt, CLI and file generation. Simulate the host interfaces without a GIS install."""
import json
import os
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace, ModuleType
from unittest.mock import Mock, patch

os.environ["QT_QPA_PLATFORM"] = "offscreen"
from PyQt6 import QtCore as qc, QtGui, QtWidgets as qw

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.modules.update({"qgis":ModuleType("qgis"),"qgis.PyQt":ModuleType("qgis.PyQt"),
                    "qgis.PyQt.QtCore":qc,"qgis.PyQt.QtGui":QtGui,"qgis.PyQt.QtWidgets":qw})
cli = str(Path(os.environ.get("AMENONU_CLI","../spatial/target/release/amenonu-spatial")).resolve())
app=qw.QApplication([])
main=qw.QMainWindow()


class Layer(qc.QObject):
    crsChanged=qc.pyqtSignal()
    def isInScaleRange(self, scale): return True
    featureAdded=qc.pyqtSignal(int)
    featureDeleted=qc.pyqtSignal(int)
    geometryChanged=qc.pyqtSignal()
    attributeValueChanged=qc.pyqtSignal()
    subsetStringChanged=qc.pyqtSignal()
    updatedFields=qc.pyqtSignal()
    def name(self): return "Demo"
    def id(self): return "demo"
    def fields(self):
        class Fields(list):
            def indexOf(self,name): return 0
        return Fields([SimpleNamespace(name=lambda:"visits",isNumeric=lambda:True)])


class Host(qc.QObject):
    extentsChanged=qc.pyqtSignal()
    readProject=qc.pyqtSignal()
    def readEntry(self, group, key, default): return (default,False)
    scaleChanged=qc.pyqtSignal(float)
    def scale(self): return 1000
    layersChanged=qc.pyqtSignal()
    layersWillBeRemoved=qc.pyqtSignal(list)
    cleared=qc.pyqtSignal()


host=Host()
host.mapLayers=lambda:{}
layer=Layer()
host.layers=lambda:[layer]
host.mapLayer=lambda key:layer if key else None
sys.modules["qgis.core"]=SimpleNamespace(QgsProject=SimpleNamespace(instance=lambda:host), QgsRasterLayer=type('Raster',(),{}), QgsVectorTileLayer=type('Tile',(),{}))
sys.modules["amenonu_qgis.source"]=source=ModuleType("amenonu_qgis.source")
source.canvas_center=lambda canvas:(139.76,35.68)
source.drawable=source.supports=lambda x:x is layer
from amenonu_qgis.core import point
source.extract=lambda *_:(point(139.76,35.68,value) for value in (12,30,None))
import amenonu_qgis
plugin=amenonu_qgis.classFactory(SimpleNamespace(mainWindow=lambda:main,mapCanvas=lambda:host,
    addPluginToMenu=Mock(),removePluginMenu=Mock(),addDockWidget=main.addDockWidget,removeDockWidget=main.removeDockWidget))
from amenonu_qgis import plugin as p
p.QSettings=Mock(return_value=SimpleNamespace(value=lambda *_:cli,setValue=Mock()))
p.QDesktopServices=Mock()
plugin.initGui()
with patch.dict(sys.modules, {"qgis.PyQt.QtWebEngineWidgets": None}), patch("amenonu_qgis.windows_view.available") as available:
    with patch.object(sys, "platform", "win32"):
        available.return_value = False
        assert not p.has_embedded_view()
        available.return_value = True
        assert p.has_embedded_view()
with patch.object(p, "has_embedded_view", return_value=True):
    plugin.action.trigger()
assert not plugin.dock.external.isChecked()
plugin.unload()
plugin.initGui()
with patch.object(p, "has_embedded_view", return_value=False):
    plugin.action.trigger()
dock=plugin.dock
assert dock.external.isChecked() and not dock.external.isEnabled()
assert dock.run.isEnabled()
dock.methods.setCurrentIndex(dock.methods.findData("sum"))
assert dock.fields.currentText()=="visits"


def run():
    loop=qc.QEventLoop()
    dock.run.click()
    assert dock.job,dock.status.text()
    dock.job.done.connect(lambda *_:loop.quit())
    qc.QTimer.singleShot(8000,loop.quit)
    loop.exec()
    assert not dock.job,dock.status.text()
    print(dock.status.text())


run()
url=p.QDesktopServices.openUrl.call_args.args[0]
path=Path(url.toLocalFile())
assert '"value": 42.0' in path.read_text()
dock.run.click()
layer.featureDeleted.emit(3)
assert dock.job is None and not path.exists()
assert "変更" in dock.status.text()
p.extract=lambda *_:(point(139.76,35.68,None) for _ in range(10000))
run()
assert "10,000" in dock.status.text()
p.extract=lambda *_:(point(120+i*.01,35,None) for i in range(4100))
run()
assert "4,096" in dock.status.text()
dock.run.click()
dock.stop.click()
assert dock.job is None
p.extract=source.extract
dock.add_analysis()
dock.kind.setCurrentIndex(dock.kind.findData("square"))
dock.add_analysis()
dock.kind.setCurrentIndex(dock.kind.findData("jis-mesh"))
dock.add_analysis()
assert dock.analyses.count()==3
dock.analyses.setCurrentRow(1)
assert dock.kind.currentData()=="square"
dock.move(-1)
assert list(dock.plans())[0][0]["grid"]["type"]=="square"
dock.run.click()
layer.featureDeleted.emit(10)
assert not dock.job
saved = {}
host.readEntry = lambda group, key, default: (saved.get(key, default), key in saved)
def write_entry(group, key, value):
    saved[key] = value
    return True


host.writeEntry = write_entry
dock.save_plans()
good = json.loads(saved["/analysesV1"])
saved["/groundV1"] = "{"
dock.restore_plans()
assert dock.analyses.count() == 3
dock.save_plans()
assert saved["/groundV1_backup"] == "{"
unknown = [dict(good[0][0], palette="future"), False]
saved["/groundV1"] = "{}"
saved["/analysesV1"] = json.dumps([good[0], unknown, *good[1:]])
dock.restore_plans()
assert dock.analyses.count() == 3 and "4件中1件" in dock.status.text()
dock.close()
plugin.action.trigger()
assert dock.analyses.count() == 3
dock.save_plans()
assert json.loads(saved["/analysesV1"]) == good + [unknown]
dock.restore_plans()
assert dock.analyses.count() == 3
saved["/analysesV1"] = "[broken"
dock.restore_plans()
dock.save_plans()
assert saved["/analysesV1_backup"] == "[broken" and saved["/analysesV1"] == "[]"
host.cleared.emit()
assert not dock.analyses.count() and not dock.rejected


def optimize(dialog, cancel=False):
    loop = qc.QEventLoop()
    dialog.run.click()
    assert dialog.process and not dialog.run.isEnabled(), dialog.status.text()
    dialog.process.finished.connect(loop.quit)
    if cancel:
        dialog.stop.click()
    timeout = qc.QTimer()
    timeout.setSingleShot(True)
    timeout.timeout.connect(loop.quit)
    timeout.start(15000)
    loop.exec()
    assert dialog.process is None and dialog.run.isEnabled(), dialog.status.text()


with tempfile.TemporaryDirectory() as temp:
    folder = Path(temp) / "入力 data"
    folder.mkdir()
    source_file = folder / "地点.geoparquet"
    original = (Path(__file__).resolve().parents[2] / "spatial/examples/points.geoparquet").read_bytes()
    source_file.write_bytes(original)
    dock.iface.activeLayer = lambda: SimpleNamespace(providerType=lambda: "ogr",
                                                    source=lambda: str(source_file) + "|layername=points")
    dock.iface.addVectorLayer = Mock()
    dock.open_optimizer()
    dialog = dock.optimizer
    assert dialog.source.text() == str(source_file)
    assert dialog.order.currentData() == "hilbert" and dialog.size.value() == 128
    optimize(dialog)
    assert dialog.add.isEnabled() and dialog.result_path.is_file(), dialog.log.toPlainText()
    dialog.add.click()
    dock.iface.addVectorLayer.assert_called_once_with(dialog.output.text(), "地点-optimized", "ogr")
    dialog.output.setText(str(source_file))
    dialog.run.click()
    assert not dialog.process and source_file.read_bytes() == original
    dialog.set_source(folder)
    dialog.order.setCurrentIndex(1)
    dialog.size.setValue(1)
    optimize(dialog)
    assert dialog.completed == 2 and not dialog.add.isEnabled() and dialog.open_folder.isEnabled()
    assert "row_groups=" in dialog.log.toPlainText()
    optimize(dialog)
    assert dialog.result_path is None and "already exists" in dialog.log.toPlainText()
    dialog.output.setText(str(Path(temp) / "cancelled"))
    optimize(dialog, cancel=True)
    assert "中止" in dialog.status.text()
    dialog.close()
    print("GeoParquet optimization OK")
plugin.unload()
print("Qt lifecycle OK")
