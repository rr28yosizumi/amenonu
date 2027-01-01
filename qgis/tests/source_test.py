"""Boundary test with a stand-in for PyQGIS. See qgis_smoke.py for the host test."""
import json
from pathlib import Path
import sys
from types import SimpleNamespace as NS, ModuleType
from unittest.mock import Mock
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from PyQt6 import QtCore
request = Mock()
context = object()
canvas_crs = Mock()
layer_crs = Mock()
area = Mock()
area.intersects.side_effect = lambda geom: geom.inside
transform = Mock()
transform.transform.side_effect = lambda p: NS(x=lambda:p[0],y=lambda:p[1])
core = NS(Qgis=NS(GeometryType=NS(Point=0)),QgsCoordinateReferenceSystem=lambda n:n,
    QgsCoordinateTransform=Mock(return_value=transform),QgsGeometry=NS(fromPolygonXY=lambda _:area),
    QgsFeatureRequest=Mock(return_value=request),QgsPointXY=lambda x,y:(x,y),
    QgsProject=NS(instance=lambda:NS(transformContext=lambda:context)),
    QgsWkbTypes=NS(isMultiType=lambda _:False),QgsVectorLayer=object)
sys.modules.update({"qgis":ModuleType("qgis"),"qgis.PyQt":ModuleType("qgis.PyQt"),
                    "qgis.PyQt.QtCore":QtCore,"qgis.core":core})
from amenonu_qgis.source import extract

class Features(list):
    def close(self): self.closed=True

class Feature(dict):
    def __init__(self, value, inside=True):
        super().__init__(visits=value)
        self.inside=inside
    def geometry(self):
        return NS(inside=self.inside,isEmpty=lambda:False,asPoint=lambda:(139,35))
    def id(self): return 12

rows=Features([Feature(12),Feature(34,False),Feature(QtCore.QVariant()),Feature(0)])
layer=NS(crs=lambda:layer_crs,fields=lambda:"fields",getFeatures=lambda _:rows)
settings=NS(destinationCrs=lambda:canvas_crs,
    visiblePolygon=lambda:[QtCore.QPointF(x,y) for x,y in [(0,0),(1,0),(1,1),(0,1)]])
canvas=NS(mapSettings=lambda:settings)
assert [json.loads(x)["value"] for x in extract(layer,canvas,"visits",True) if x]==[12,None,0]
assert rows.closed
request.setFilterRect.assert_called_once_with(area.boundingBox())
request.setDestinationCrs.assert_called_once_with(canvas_crs,context)
core.QgsCoordinateTransform.assert_called_once_with(canvas_crs,"EPSG:4326",context)
assert len(list(extract(layer,canvas,None,False)))==4
core.QgsCoordinateTransform.assert_called_with(layer_crs,"EPSG:4326",context)
print("QGIS adapter boundary OK")

for bad in [float("nan"),float("inf"),float("-inf")]:
    rows=Features([Feature(bad)])
    try:
        list(extract(layer,canvas,"visits",False,indexed=True))
        raise AssertionError("nonfinite value accepted")
    except ValueError as error:
        assert "12" in str(error) and "visits" in str(error)
rows=Features([Feature(None),Feature(42)])
assert [json.loads(x)[1]["value"] for x in extract(layer,canvas,"visits",False,indexed=True)]==[None,42]
