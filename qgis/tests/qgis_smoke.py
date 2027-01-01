"""Run in the QGIS Python console after installing and enabling the plugin.
Use a blank disposable project. Set the CLI path in the dock first.
"""
from qgis.core import QgsVectorLayer, QgsField, QgsFeature, QgsGeometry, QgsProject
from qgis.PyQt.QtCore import QVariant, QTimer
from qgis.utils import iface, plugins

plugin = plugins["amenonu_qgis"]
plugin.open()
dock = plugin.dock
test_layer = QgsVectorLayer("Point?crs=EPSG:3857", "Amenonu test", "memory")
test_layer.dataProvider().addAttributes([QgsField("visits", QVariant.Double)])
test_layer.updateFields()
for value in (12, 30, None):
    f = QgsFeature(test_layer.fields())
    f.setGeometry(QgsGeometry.fromWkt("POINT(15558760 4256800)"))
    f["visits"] = value
    assert test_layer.dataProvider().addFeature(f)
test_layer.updateExtents()
QgsProject.instance().addMapLayer(test_layer)
iface.setActiveLayer(test_layer)
iface.zoomToActiveLayer()


def smoke():
    dock.refresh()
    index = dock.layers.findData(test_layer.id())
    assert index >= 0
    dock.layers.setCurrentIndex(index)
    dock.visible.setChecked(False)
    dock.methods.setCurrentIndex(dock.methods.findData("sum"))
    dock.fields.setCurrentText("visits")
    dock.run.click()
    print("Expected 3 points, 1 H3 cell, sum 42")


QTimer.singleShot(500, smoke)
