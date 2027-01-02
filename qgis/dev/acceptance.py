"""Executed after plugin startup in a dedicated QGIS test profile (startup.py)."""
import re
from time import monotonic
from qgis.core import QgsDateTimeRange
from qgis.PyQt.QtCore import QDateTime, QProcess
import shutil
from qgis.core import (QgsVectorLayer, QgsFeature, QgsGeometry, QgsProject,
                       QgsRectangle, QgsCoordinateReferenceSystem)
from qgis.PyQt.QtCore import Qt, QObject, pyqtSlot, QUrl
from qgis.PyQt.QtGui import QDesktopServices


class Test(QObject):
    def __init__(self):
        super().__init__(iface.mainWindow())
        self.canvas = iface.mapCanvas()
        self.project = QgsProject.instance()
        self.delivered = None
        self.finished = False
        self.result = None
        self.steps = self.scenarios()

    @pyqtSlot(QUrl)
    def receive(self, url):
        # Intercept only the dedicated test instance's file handoff; open
        # exact copies in the browser checks instead of launching many tabs.
        self.delivered = Path(url.toLocalFile())

    def start(self):
        assert not self.project.mapLayers(), "Test needs a blank project"
        QDesktopServices.setUrlHandler("file", self.receive)
        self.project.setCrs(QgsCoordinateReferenceSystem("EPSG:3857"))
        self.canvas.setDestinationCrs(self.project.crs())
        self.layer = QgsVectorLayer("Point?crs=EPSG:3857&field=visits:double&field=observed:datetime&field=altitude:double", "Amenonu test", "memory")
        assert self.layer.isValid()
        rows = []
        for n, value in enumerate((12, 30, None)):
            f = QgsFeature(self.layer.fields())
            f.setGeometry(QgsGeometry.fromWkt("POINT(15558760 4256800)"))
            f["visits"] = value
            f["altitude"] = [-5, 0, 15][n]
            f["observed"] = QDateTime.fromMSecsSinceEpoch(1735689600000 + n*3600000)
            rows.append(f)
        assert self.layer.dataProvider().addFeatures(rows)[0]
        self.layer.updateExtents()
        self.project.addMapLayer(self.layer)
        self.canvas.setExtent(QgsRectangle(15558260,4256300,15559260,4257300))
        self.canvas.refresh()
        QTimer.singleShot(600, self.advance)
        QTimer.singleShot(150000, self.timeout)

    def timeout(self):
        if not self.finished:
            try:
                raise TimeoutError("Timed out on " + str(report["checks"]))
            except Exception:
                failure()

    def select(self, layer, method="sum", visible=True):
        self.dock = utils.plugins[name].dock
        d = self.dock
        d.refresh()
        index = d.layers.findData(layer.id())
        assert index >= 0, (layer.name(),d.status.text(),len(self.canvas.layers()))
        d.layers.setCurrentIndex(index)
        d.visible.setChecked(visible)
        d.methods.setCurrentIndex(d.methods.findData(method))
        d.fields.setCurrentText("visits")
        assert d.run.isEnabled(), d.status.text()
        self.delivered = None
        self.result = None
        d.run.click()
        assert d.job, d.status.text()
        d.job.done.connect(self.completed)

    def completed(self, data, error):
        self.result = (data,error)
        QTimer.singleShot(80,self.advance)

    def check(self, label, value, total=3, cells=1):
        data, error = self.result
        assert not error, error
        assert self.delivered and self.delivered.is_file(), self.dock.status.text()
        html = self.delivered.read_text(encoding="utf8")
        content = re.search(r'<script type="application/json" id="payload">(.*?)</script>',html).group(1)
        payload = json.loads(content)
        assert payload["layers"][0]["dataset"] == data and payload["layers"][0]["rows"] == total, payload["rows"]
        assert len(data["cells"]) == cells, len(data["cells"])
        actual = sum(c["value"] for c in data["cells"])
        assert actual == value, (actual,value)
        shutil.copyfile(self.delivered, out/(label+".html"))
        report["checks"].append(dict(case=label,points=total,cells=cells,value=actual))
        save("running")

    def scenarios(self):
        d = utils.plugins[name].dock
        assert not d.external.isChecked()
        self.select(self.layer, visible=False)
        yield
        assert self.delivered is None and d.view_dock, d.status.text()
        embedded = d.view_dock
        yield from self.wait(lambda:embedded.web.title()=="Amenonu 3D · ready", "embedded snapshot")
        assert embedded.isVisible()
        panel = embedded.panel
        yield from self.wait(lambda:panel.state.get("full"),"map only")
        assert d.tabs.currentWidget() is panel and panel.layers.count()==1
        panel.controls["opacity"].setValue(58)
        yield from self.wait(lambda:panel.state.get("opacity")=="58","Qt opacity")
        panel.layers.item(0).setCheckState(Qt.CheckState.Unchecked)
        yield from self.wait(lambda:not panel.state["layers"][0]["visible"],"Qt visibility")
        d.live_button.click()
        yield from self.wait(lambda:d.live and d.live.cached and embedded.web.title().endswith(" · "+str(d.live.bridge.scene)), "embedded live")
        assert d.view_dock is embedded
        yield from self.wait(lambda:panel.state.get("live") and panel.layers.count()==1,"live Qt panel")
        embedded.close()
        assert d.live is None and d.view_dock is None
        report["checks"].append("embedded WebGL snapshot + live scene + native controls + close")
        d.external.setChecked(True)
        self.canvas.setExtent(QgsRectangle(15558260,4256300,15559260,4257300))
        QTimer.singleShot(400,self.advance)
        yield
        self.select(self.layer)
        yield
        self.check("test",42)
        fid=next(f.id() for f in self.layer.getFeatures() if f["visits"] == 30)
        assert self.layer.startEditing()
        assert self.layer.changeAttributeValue(fid,0,50)
        self.select(self.layer)
        yield
        self.check("edit",62)
        assert self.layer.rollBack()
        self.select(self.layer)
        yield
        self.check("rollback",42)
        for method,expected in [("count",3),("mean",21),("max",30),("min",12)]:
            self.select(self.layer,method,False)
            yield
            self.check(method,expected)
        self.canvas.setExtent(QgsRectangle(400,400,700,700))
        self.select(self.layer)
        yield
        assert self.delivered is None and "点がありません" in self.dock.status.text(), self.dock.status.text()
        report["checks"].append("exclude outside canvas")
        utils.reloadPlugin(name)
        show_plugin().dock.external.setChecked(True)
        report["checks"].append("reload")
        self.sample=QgsVectorLayer(str(root/"sample.geojson"),"東京駅周辺（架空）","ogr")
        assert self.sample.isValid()
        self.project.addMapLayer(self.sample)
        self.canvas.setExtent(QgsRectangle(15550000,4245000,15570000,4267000))
        self.canvas.refresh()
        QTimer.singleShot(500,self.advance)
        yield
        self.select(self.sample,visible=False)
        yield
        expected=sum(f["visits"] for f in self.sample.getFeatures())
        self.check("sample",expected,109,104)
        self.select(self.sample)
        yield
        self.check("canvas",expected,109,104)
        self.select(self.sample)
        self.dock.stop.click()
        yield
        assert self.delivered is None and self.dock.job is None
        report["checks"].append("cancel")
        d = self.dock
        d.visible.setChecked(False)
        d.title.setText("来訪者数")
        d.add_analysis()
        d.kind.setCurrentIndex(d.kind.findData("square"))
        d.center.setText("139.767125, 35.681236")
        d.size.setValue(150)
        d.rings.setValue(5)
        d.palette.setCurrentIndex(d.palette.findData("sunset"))
        d.opacity.setValue(65)
        d.height.setValue(180)
        d.title.setText("正方形の件数")
        d.methods.setCurrentIndex(d.methods.findData("count"))
        d.add_analysis()
        d.layers.setCurrentIndex(d.layers.findData(self.layer.id()))
        d.kind.setCurrentIndex(d.kind.findData("jis-mesh"))
        d.palette.setCurrentIndex(d.palette.findData("violet"))
        d.opacity.setValue(85)
        d.height.setValue(260)
        d.title.setText("測定値の合計")
        d.methods.setCurrentIndex(d.methods.findData("sum"))
        d.add_analysis()
        assert d.analyses.count() == 3, d.status.text()
        d.move(-1)
        d.move(1)
        d.analyses.setCurrentRow(1)
        assert d.size.value() == 150 and d.opacity.value() == 65
        d.opacity.setValue(70)
        d.update_analysis()
        d.add_analysis()
        d.analyses.currentItem().setCheckState(Qt.CheckState.Unchecked)
        saved = list(d.plans())
        d.save_plans()
        d.analyses.clear()
        d.restore_plans()
        assert list(d.plans()) == saved
        self.delivered = None
        d.run.click()
        assert d.job, d.status.text()
        while d.job:
            QTimer.singleShot(25, self.advance)
            yield
        assert self.delivered and not d.job, d.status.text()
        html = self.delivered.read_text(encoding="utf8")
        items = json.loads(re.search(r'id="payload">(.*?)</script>',html).group(1))["layers"]
        assert [i["dataset"]["grid"]["type"] for i in items] == ["h3","square","jis-mesh"]
        assert [i["opacity"] for i in items] == [100,70,85]
        assert [i["palette"] for i in items] == ["lagoon","sunset","violet"]
        assert [i["height"] for i in items] == [0,180,260]
        totals = [sum(c["value"] for c in i["dataset"]["cells"]) for i in items]
        assert totals == [expected,109,42], totals
        shutil.copyfile(self.delivered,out/"multi.html")
        report["checks"].append(dict(case="two sources, three grids, style, order, save", totals=totals))
        d.analyses.setCurrentRow(3)
        d.remove_analysis()
        assert d.analyses.count() == 3
        yield from self.cube_scenarios()
        yield from self.live_scenarios(fid)
        yield from self.original_scenarios()
        self.project.removeMapLayer(self.layer.id())
        assert utils.unloadPlugin(name)
        report["checks"].append("unload")

    @pyqtSlot(QUrl)
    def capture(self, url):
        self.url = url.toString()

    def wait(self, condition, label, attempts=120):
        for _ in range(attempts):
            QTimer.singleShot(100, self.advance)
            yield
            if condition():
                return
        raise AssertionError((label, self.dock.status.text()))

    def live_check(self, label, total, rows=3, cells=1):
        live = self.dock.live
        yield from self.wait(lambda: not (live.job or live.dirty or live.pending or
                            live.recheck.isActive() or live.settle.isActive()), label)
        assert not live.errors, live.errors
        item = live.cached.get(0)
        if total is None:
            assert not item, label
        else:
            assert item, self.dock.status.text()
            values = item["dataset"]["cells"]
            assert sum(c["value"] for c in values if c["value"] is not None) == total, (label, values)
            if cells is None:
                cells = len(values)
            assert len(values) == cells and item["rows"] == rows, label
        report["camera"] = live.view
        command = dict(label=label, count=len(live.cached), revision=live.bridge.revision, time=live.time_label,
                       view=live.view, summary=f"{rows:,} 点  /  {cells} セル" if item else "")
        self.browser.write((json.dumps(command) + "\n").encode())
        yield from self.wait(self.browser.canReadLine, "Chromium " + label)
        assert bytes(self.browser.readLine()).strip() == b"ok"
        report["checks"].append("live " + label)
        save("running")

    def cube_scenarios(self):
        d = self.dock
        d.analyses.clear()
        d.layers.setCurrentIndex(d.layers.findData(self.layer.id()))
        d.kind.setCurrentIndex(d.kind.findData("h3"))
        d.methods.setCurrentIndex(d.methods.findData("sum"))
        d.fields.setCurrentText("visits")
        d.visible.setChecked(False)
        d.time_field.setCurrentIndex(d.time_field.findData("observed"))
        d.z_field.setCurrentIndex(d.z_field.findData("altitude"))
        d.begin.setText("2025-01-01T00:00:00Z")
        d.end.setText("2025-01-01T04:00:00Z")
        d.bottom.setValue(-10)
        d.top.setValue(20)
        d.thickness.setValue(10)
        d.add_analysis()
        saved = list(d.plans())
        assert saved and "axes" in saved[0][0], d.status.text()
        d.save_plans()
        d.analyses.clear()
        d.restore_plans()
        assert list(d.plans()) == saved
        self.delivered = None
        d.run.click()
        yield from self.wait(lambda:not d.job,"cube snapshot")
        assert self.delivered and self.delivered.exists(),d.status.text()
        shutil.copyfile(self.delivered,out/"cube.html")
        QDesktopServices.setUrlHandler("http",self.capture)
        try:
            d.live_button.click()
        finally:
            QDesktopServices.unsetUrlHandler("http")
        assert d.live, d.status.text()
        yield from self.wait(lambda:d.live.cached or d.live.errors,"live cube")
        assert not d.live.errors, d.live.errors
        entry = d.live.cached[0]
        cells = entry["dataset"]["cells"]
        assert sorted((c["timeIndex"], c["zIndex"], c["value"]) for c in cells)==[(0,0,12),(1,1,30),(2,2,None)], cells
        self.browser = QProcess(self)
        self.browser.setWorkingDirectory(str(root))
        self.browser.setStandardErrorFile(str(out/"cube-browser.log"))
        self.browser.start("node",[str(root/"tests/cube.mjs"),str(out)])
        for hour in [0,1,2,4,0]:
            begin = QDateTime.fromMSecsSinceEpoch(1735689600000+hour*3600000)
            self.canvas.setTemporalRange(QgsDateTimeRange(begin,begin.addSecs(3600),True,False))
            self.canvas.refresh()
            yield from self.wait(lambda:d.live.bridge.state.get("cursor")==begin.toMSecsSinceEpoch(),"cube cursor")
            self.browser.write(((self.url if self.url else str(-1 if hour==4 else hour))+"\n").encode())
            self.url = ""
            yield from self.wait(lambda:self.browser.canReadLine() or self.browser.state()==QProcess.ProcessState.NotRunning,"cube browser")
            assert bytes(self.browser.readLine()).strip()==b"ok","cube-browser.log"
            assert d.live.cached[0] is entry
        self.browser.closeWriteChannel()
        yield from self.wait(lambda:self.browser.state()==QProcess.ProcessState.NotRunning,"cube exit")
        assert self.browser.exitCode()==0,"cube-browser.log"
        d.live_button.click()
        self.canvas.setTemporalRange(QgsDateTimeRange(QDateTime(),QDateTime()))
        d.analyses.clear()
        d.time_field.setCurrentIndex(0)
        d.z_field.setCurrentIndex(0)
        report["checks"].append("cube + negative altitude + playback + time and altitude slices + live cursor")

    def live_scenarios(self, fid):
        d = self.dock
        d.analyses.clear()
        d.layers.setCurrentIndex(d.layers.findData(self.layer.id()))
        d.kind.setCurrentIndex(d.kind.findData("h3"))
        d.visible.setChecked(True)
        self.canvas.setExtent(QgsRectangle(15558260,4256300,15559260,4257300))
        d.add_analysis()
        d.layers.setCurrentIndex(d.layers.findData(self.sample.id()))
        d.title.setText("全域")
        d.visible.setChecked(False)
        d.add_analysis()
        d.layers.setCurrentIndex(d.layers.findData(self.layer.id()))
        d.kind.setCurrentIndex(d.kind.findData("jis-mesh"))
        d.title.setText("地域メッシュ")
        d.visible.setChecked(True)
        d.add_analysis()
        reference = self.project.layerTreeRoot().findLayer(self.sample.id())
        reference.setItemVisibilityChecked(False)
        yield from self.wait(lambda: self.sample not in self.canvas.layers(), "hide reference")
        props = self.layer.temporalProperties()
        props.setMode(Qgis.VectorTemporalMode.FeatureDateTimeInstantFromField)
        props.setStartField("observed")
        props.setIsActive(True)
        QDesktopServices.setUrlHandler("http", self.capture)
        try:
            d.live_button.click()
        finally:
            QDesktopServices.unsetUrlHandler("http")
        assert d.live, d.status.text()
        self.browser = QProcess(self)
        self.browser.setWorkingDirectory(str(root))
        self.browser.setStandardErrorFile(str(out/"live-browser.log"))
        self.browser.start("node", [str(root/"tests/live.mjs"), str(out)])
        self.browser.write((self.url + "\n").encode())
        yield from self.live_check("initial", 42)
        yield from self.wait(lambda: self.layer.selectedFeatureCount() == 3, "3D pick")
        yield from self.wait(lambda: all(d.live.selected.get(i) for i in (0,2)), "linked cells")
        yield from self.live_check("linked", 42)
        yield from self.wait(lambda: self.layer.selectedFeatureCount() == 0, "clear pick")
        assert self.layer.startEditing()
        for v in (35, 40, 50):
            assert self.layer.changeAttributeValue(fid, 0, v)
        yield from self.live_check("attribute", 62)
        assert d.live.indexes[0].incremental and d.live.indexes[0].read == 1
        f = QgsFeature(self.layer.fields())
        f["visits"] = 8
        f.setGeometry(QgsGeometry.fromWkt("POINT(15558760 4256800)"))
        assert self.layer.addFeature(f)
        yield from self.live_check("add", 70, 4)
        added = next(f.id() for f in self.layer.getFeatures() if f["visits"] == 8)
        assert self.layer.changeGeometry(added, QgsGeometry.fromWkt("POINT(15559060 4256800)"))
        yield from self.live_check("move", 70, 4, 2)
        assert d.live.indexes[0].incremental and d.live.indexes[0].read == 1
        self.layer.selectByIds([fid, added])
        yield from self.wait(lambda: len(d.live.selected.get(0, [])) == 2, "multi-selection")
        yield from self.live_check("selected", 70, 4, 2)
        self.layer.removeSelection()
        assert self.layer.deleteFeature(added)
        yield from self.live_check("delete", 62)
        assert d.live.indexes[0].incremental and d.live.indexes[0].scanned == 0
        assert self.layer.rollBack()
        yield from self.live_check("rollback", 42)
        node = self.project.layerTreeRoot().findLayer(self.layer.id())
        node.setItemVisibilityChecked(False)
        yield from self.live_check("hide", None)
        node.setItemVisibilityChecked(True)
        yield from self.live_check("show", 42)
        before = d.live.view
        self.canvas.setExtent(QgsRectangle(15560260,4256300,15561260,4257300))
        yield from self.live_check("pan", None)
        self.canvas.setExtent(QgsRectangle(15558560,4256600,15558960,4257000))
        yield from self.live_check("zoom", 42)
        assert d.live.view["zoom"] > before["zoom"], (before, d.live.view, self.canvas.extent().toString())
        reference.setItemVisibilityChecked(True)
        yield from self.wait(lambda: 1 in d.live.cached, "second layer")
        yield from self.live_check("multiple", 42)
        original = d.live.cached[1]
        assert original["rows"] == 109
        for hour, expected in enumerate([12, 30]):
            begin = QDateTime.fromMSecsSinceEpoch(1735689600000 + hour*3600000)
            self.canvas.setTemporalRange(QgsDateTimeRange(begin, begin.addSecs(3600), True, False))
            self.canvas.refresh()
            yield from self.live_check("time" + str(hour), expected, 1)
            assert d.live.time_label and d.live.cached[1] is original
        assert self.layer.startEditing()
        assert self.layer.changeAttributeValue(fid, 0, 41)
        yield from self.live_check("timed edit", 41, 1)
        assert d.live.indexes[0].incremental
        assert self.layer.changeAttributeValue(fid, 1, begin.addSecs(7200))
        yield from self.live_check("out of time", None)
        assert self.layer.rollBack()
        yield from self.live_check("restore time", 30, 1)
        self.project.removeMapLayer(self.sample.id())
        yield from self.live_check("remove source", 30, 1)
        assert len(d.live.cached) == 2
        self.canvas.setTemporalRange(QgsDateTimeRange(QDateTime(), QDateTime()))
        yield from self.live_check("all time", 42)
        # Large edit burst exceeds the fallback threshold. Then edit one feature.
        assert self.layer.startEditing()
        features = []
        for n in range(50000):
            f = QgsFeature(self.layer.fields())
            f.setGeometry(QgsGeometry.fromWkt(f"POINT({15558650+n%220} {4256690+n//220})"))
            f["visits"] = 1
            features.append(f)
        start = monotonic()
        assert self.layer.addFeatures(features)
        yield from self.live_check("bulk", 50042, 50003, None)
        full = monotonic()-start
        assert d.live.indexes[0].read == 50003
        start = monotonic()
        assert self.layer.changeAttributeValue(fid, 0, 50)
        yield from self.live_check("single", 50062, 50003, None)
        index = d.live.indexes[0]
        assert index.incremental and index.read == 1 and index.scanned < 50003
        report["large"] = dict(rows=50003, read=index.read, scanned=index.scanned,
                               fullSeconds=full, editSeconds=monotonic()-start)
        d.live_button.click()
        assert self.layer.rollBack()
        assert not d.live
        self.browser.closeWriteChannel()
        yield from self.wait(lambda: self.browser.state() == QProcess.ProcessState.NotRunning, "stop")
        assert self.browser.exitCode() == 0

    def original_scenarios(self):
        from qgis.core import (QgsFillSymbol, QgsLineSymbol, QgsMarkerSymbol,
                               QgsRendererCategory, QgsCategorizedSymbolRenderer,
                               QgsSingleSymbolRenderer)
        from qgis.PyQt.QtGui import QColor
        def make(kind, name, shapes):
            layer = QgsVectorLayer(kind+"?crs=EPSG:3857&field=meters:double&field=zone:integer", name, "memory")
            features = []
            for wkt, h, zone in shapes:
                feature = QgsFeature(layer.fields())
                feature.setGeometry(QgsGeometry.fromWkt(wkt))
                feature.setAttributes([h,zone])
                features.append(feature)
            assert layer.dataProvider().addFeatures(features)[0]
            layer.updateExtents()
            self.project.addMapLayer(layer)
            return layer

        x, y = 15558760, 4256800
        def ring(a,b,w,l):
            return "(" + ",".join(f"{x+i} {y+j}" for i,j in
                   [(a,b),(a+w,b),(a+w,b+l),(a,b+l),(a,b)]) + ")"
        shapes = []
        for i in range(6):
            for j in range(4):
                a,b = i*90-260, j*100-188
                if i >= 4 and j <= 1:
                    continue
                outline = ring(a,b,68,74)
                if (i,j) == (1,2):
                    outline += "," + ring(a+14,b+14,40,45)
                shapes.append(("POLYGON("+outline+")", 15+(i*19+j*31)%85, (i+j)%2))
        blocks = make("Polygon","建物・用途別",shapes)
        colors = ["#247d93","#e77c44"]
        cats = [QgsRendererCategory(n,QgsFillSymbol.createSimple({"color":color,"outline_color":"#234052"}),str(n))
                for n,color in enumerate(colors)]
        blocks.setRenderer(QgsCategorizedSymbolRenderer("zone",cats))
        roads = make("MultiLineString","道路", [("MULTILINESTRING(("+
            f"{x-340} {y},{x+330} {y}),({x-2} {y-260},{x-2} {y+260}))",0,0)])
        roads.setRenderer(QgsSingleSymbolRenderer(QgsLineSymbol.createSimple({"color":"#304665","width":"2"})))
        points = make("Point","施設",[(f"POINT({x+i} {y+j})",0,0) for i,j in
                      [(120,-140),(145,-165),(210,-60),(175,-60),(130,-70)]])
        from qgis.core import QgsProperty, QgsSymbolLayer
        marker = QgsMarkerSymbol.createSimple({"color":"#000000","size":"6","name":"triangle"})
        marker.symbolLayer(0).setDataDefinedProperty(QgsSymbolLayer.Property.FillColor,
            QgsProperty.fromExpression("if(zone=0, '#f44272', '#aa3311')"))
        points.setRenderer(QgsSingleSymbolRenderer(marker))
        self.canvas.setExtent(QgsRectangle(x-355,y-280,x+355,y+280))
        self.canvas.refresh()
        yield from self.wait(lambda: blocks in self.canvas.layers(), "load shapes")
        d = self.dock
        d.refresh()
        d.analyses.clear()
        bridge = make("LineStringZ", "高架", [(f"LINESTRING Z ({x-200} {y} 12,{x} {y+80} 24,{x+200} {y} 16)", 12.5, None)])
        yield from self.wait(lambda: bridge in self.canvas.layers(), "load bridge")
        d.refresh()
        d.layers.setCurrentIndex(d.layers.findData(bridge.id()))
        assert d.kind.isEnabled()
        d.kind.setCurrentIndex(d.kind.findData("ribbon"))
        d.width_field.setCurrentIndex(d.width_field.findData("meters"))
        d.depth_field.setCurrentIndex(d.depth_field.findData("zone"))
        d.deck_depth.setValue(1.234567)
        d.road_width.setValue(12.345678)
        for mode, level in (("relative", 7.543219), ("absolute", -2.543219), ("z", 0)):
            d.ribbon_mode.setCurrentIndex(d.ribbon_mode.findData(mode))
            d.title.setText("高架 · " + d.ribbon_mode.currentText())
            d.deck_height.setValue(level)
            d.add_analysis()
        saved = list(d.plans())
        d.save_plans()
        d.analyses.clear()
        d.restore_plans()
        assert len(saved) == 3 and list(d.plans()) == saved
        d.analyses.setCurrentRow(1)
        assert d.recipe() == saved[1][0]
        assert d.road_width.value() == 12.345678
        assert d.deck_depth.value() == 1.234567
        assert d.deck_height.value() == -2.543219
        self.delivered = None
        d.run.click()
        yield from self.wait(lambda: not d.job, "manual ribbons")
        assert self.delivered, d.status.text()
        html = self.delivered.read_text(encoding="utf8")
        layers = json.loads(re.search(r'id="payload">(.*?)</script>',html).group(1))["layers"]
        decks = [v["dataset"]["cells"][0]["ribbon"] for v in layers]
        assert [r["low"] for r in decks] == [7.543219, -2.543219, 12], decks
        assert decks[2]["high"] == 24
        assert all(r["width"] == 12.5 and r["thickness"] == 1.234567 for r in decks)
        shutil.copyfile(self.delivered, out/"ribbon.html")
        QDesktopServices.setUrlHandler("http", self.capture)
        try:
            d.live_button.click()
        finally:
            QDesktopServices.unsetUrlHandler("http")
        assert d.live, d.status.text()
        def widths():
            return [v["dataset"]["cells"][0]["ribbon"]["width"] for v in d.live.cached.values()]
        yield from self.wait(lambda: len(d.live.cached) == 3 or d.live.errors, "live ribbons")
        assert widths() == [12.5]*3, d.live.errors
        assert bridge.startEditing()
        assert bridge.changeAttributeValue(next(bridge.getFeatures()).id(), 0, 8.75)
        yield from self.wait(lambda: widths() == [8.75]*3 or d.live.errors, "live deck width")
        assert not d.live.errors, d.live.errors
        d.live_button.click()
        assert bridge.rollBack()
        d.analyses.clear()
        self.project.removeMapLayer(bridge.id())
        d.refresh()
        report["checks"].append("ribbon settings, attributes, NULL fallback and LineStringZ")
        for layer in [blocks, roads, points, points]:
            d.layers.setCurrentIndex(d.layers.findData(layer.id()))
            d.visible.setChecked(True)
            d.title.setText(layer.name())
            grid = d.analyses.count() == 3
            d.kind.setCurrentIndex(d.kind.findData("h3" if grid else "original"))
            d.opacity.setValue(46 if grid else 100)
            d.height.setValue(40)
            if grid:
                d.methods.setCurrentIndex(d.methods.findData("count"))
                d.title.setText("施設の分布")
                d.resolution.setValue(11)
            d.elevation.setCurrentIndex(1 if layer is blocks else 0)
            d.base_height.setValue(55 if layer is points else 0)
            d.add_analysis()
        assert d.analyses.count() == 4, d.status.text()
        saved = list(d.plans())
        d.save_plans()
        d.analyses.clear()
        d.restore_plans()
        assert list(d.plans()) == saved
        self.delivered = None
        d.run.click()
        yield from self.wait(lambda: not d.job, "manual originals")
        assert self.delivered, d.status.text()
        shutil.copyfile(self.delivered,out/"original.html")
        QDesktopServices.setUrlHandler("http", self.capture)
        try:
            d.live_button.click()
        finally:
            QDesktopServices.unsetUrlHandler("http")
        assert d.live, d.status.text()
        yield from self.wait(lambda: len(d.live.cached)==4 or d.live.errors, "live originals")
        assert not d.live.errors, d.live.errors
        def cells(i):
            return d.live.cached[i]["dataset"]["cells"]
        assert {c["style"]["color"] for c in cells(0)}==set(colors)
        assert len(cells(0))==20 and any(len(c["parts"][0])==2 for c in cells(0))
        assert len(cells(1)[0]["parts"])==2 and len(cells(2))==5
        assert cells(2)[0]["style"]["color"] == "#f44272", cells(2)[0]
        assert {c["height"] for c in cells(0)}=={h for _,h,_ in shapes}
        self.browser = QProcess(self)
        self.browser.setWorkingDirectory(str(root))
        self.browser.setStandardErrorFile(str(out/"original-browser.log"))
        self.browser.start("node",[str(root/"tests/original.mjs"),str(out)])
        self.browser.write((self.url+"\n").encode())
        yield from self.wait(self.browser.canReadLine, "original rendering")
        assert bytes(self.browser.readLine()).strip()==b"ok"
        assert blocks.selectedFeatureCount()==1, "3D pick on building"
        fid=next(blocks.getFeatures()).id()
        assert blocks.startEditing()
        assert blocks.changeAttributeValue(fid,0,121)
        roads.setRenderer(QgsSingleSymbolRenderer(QgsLineSymbol.createSimple({"color":"#578244","width":"1"})))
        points.selectByIds([next(points.getFeatures()).id()])
        yield from self.wait(lambda: max(c["height"] for c in cells(0))==121 and
            cells(1)[0]["style"]["color"]=="#578244" and d.live.selected.get(2) and d.live.selected.get(3), "style + edit")
        self.browser.closeWriteChannel()
        yield from self.wait(lambda:self.browser.state()==QProcess.ProcessState.NotRunning, "rendering changes")
        assert self.browser.exitCode()==0, "original-browser.log"
        d.live_button.click()
        assert blocks.rollBack()
        yield from self.terrain_scenarios()
        for layer in (blocks,roads,points):
            self.project.removeMapLayer(layer.id())
        report["checks"].append("original point + multi-line + buildings with holes + categories + live edit + selection + H3")
        save("running")

    def terrain_scenarios(self):
        from osgeo import gdal, osr
        from qgis.core import QgsRasterLayer
        from qgis.PyQt.QtGui import QImage, QColor
        import math
        import struct
        import base64
        d = self.dock
        x, y = 15558760, 4256800
        crs = osr.SpatialReference()
        crs.ImportFromEPSG(3857)
        def raster(name, bands, dtype):
            file = out / (name+".tif")
            ds = gdal.GetDriverByName("GTiff").Create(str(file), 512, 512, bands, dtype)
            ds.SetGeoTransform((x-1280,5,0,y+1280,0,-5))
            ds.SetProjection(crs.ExportToWkt())
            return ds
        dem = raster("altitude",1,gdal.GDT_Float32)
        heights = [100+(col-256)*0.18+(256-row)*0.08+14*math.sin((col-256)/27)*math.cos((row-256)/35)
                   for row in range(512) for col in range(512)]
        # A patch within the displayed area has no elevation observations.
        for row in range(216,225):
            heights[row*512+215:row*512+224] = [-9999.0]*9
        dem.GetRasterBand(1).SetNoDataValue(-9999)
        dem.GetRasterBand(1).WriteRaster(0,0,512,512,struct.pack("=262144f",*heights))
        dem = None
        land = raster("land",3,gdal.GDT_Byte)
        for band in range(3):
            data = bytes((([140,200,180] if col<210+24*math.sin(row/26) else
                     [220,229,201] if (row//16+col//16)%2 else [197,220,188])[band])
                     for row in range(512) for col in range(512))
            land.GetRasterBand(band+1).WriteRaster(0,0,512,512,data)
        land = None
        gdal.Warp(str(out/"altitude-geo.tif"), str(out/"altitude.tif"),
                  dstSRS="EPSG:4326", format="GTiff", resampleAlg="near")
        elevation = QgsRasterLayer(str(out/"altitude-geo.tif"),"テスト標高")
        background = QgsRasterLayer(str(out/"land.tif"),"土地被覆")
        assert elevation.isValid() and background.isValid()
        self.project.addMapLayer(elevation)
        self.project.layerTreeRoot().findLayer(elevation.id()).setItemVisibilityChecked(False)
        self.project.addMapLayer(background)
        tile = QImage(256,256,QImage.Format.Format_RGB32)
        tile.fill(QColor("#5989b0"))
        for a in range(0,256,32):
            for b in range(256):
                tile.setPixelColor(a,b,QColor("#94bed5"))
                tile.setPixelColor(b,a,QColor("#94bed5"))
        tile_dir = out/"tiles"
        for i in range(2):
            for j in range(2):
                folder=tile_dir/"1"/str(i)
                folder.mkdir(exist_ok=True,parents=True)
                assert tile.save(str(folder/f"{j}.png"))
        xyz = QgsRasterLayer("type=xyz&zmin=1&zmax=1&url="+tile_dir.as_uri()+"/{z}/{x}/{y}.png","XYZ local","wms")
        assert xyz.isValid()
        self.project.addMapLayer(xyz)
        yield from self.wait(lambda: xyz in self.canvas.layers() and background in self.canvas.layers(), "raster load")
        d.refresh()
        d.ground_only.setChecked(True)
        d.base.setCurrentIndex(d.base.findData(xyz.id()))
        self.delivered = None
        d.run.click()
        yield from self.wait(lambda: not d.job, "XYZ snapshot")
        assert self.delivered, d.status.text()
        def payload():
            html = self.delivered.read_text(encoding="utf8")
            return json.loads(re.search(r'id="payload">(.*?)</script>',html).group(1))["ground"]
        image = QImage.fromData(base64.b64decode(payload()["image"]))
        assert image.pixelColor(128,128).blue()>140, image.pixelColor(128,128).name()
        shutil.copyfile(self.delivered,out/"xyz.html")
        self.project.removeMapLayer(xyz.id())
        d.ground_only.setChecked(False)
        d.base.setCurrentIndex(d.base.findData("*"))
        d.dem.setCurrentIndex(d.dem.findData(elevation.id()))
        d.base_alpha.setValue(82)
        d.relief.setValue(2)
        assert d.ground_options()["dem"]==elevation.id()
        d.save_plans()
        d.dem.setCurrentIndex(0)
        d.restore_plans()
        assert d.ground_options()["dem"]==elevation.id()
        self.delivered=None
        d.run.click()
        yield from self.wait(lambda:not d.job,"terrain snapshot")
        assert self.delivered,d.status.text()
        g=payload()
        assert len(g["heights"])==289 and abs(g["heights"][144]-100)<1
        assert g["heights"][16]>g["heights"][-17]
        assert len(g["tiles"]) == 16 and all(len(t["heights"]) == 4225 for t in g["tiles"])
        assert g["tiles"][0]["heights"][64::65] == g["tiles"][1]["heights"][::65]
        assert 0<g["missing"]<1500 and min(g["heights"])>0, g["missing"]
        assert g["gridSide"] == 257 and len(g["samples"]) == 66049 and g["samples"].count(None) == g["missing"]
        pixels = g["pixels"]
        assert pixels["crs"]=="EPSG:4326" and None in pixels["values"]
        width, height = pixels["width"], pixels["height"]
        assert len(pixels["values"]) == width*height <= 262144
        # Compare the entire native window with the source, including every NoData cell.
        raw = gdal.Open(str(out/"altitude-geo.tif"))
        gt = raw.GetGeoTransform()
        left = round((pixels["x"]-gt[0])/gt[1])
        top = round((pixels["y"]-gt[3])/gt[5])
        band = raw.GetRasterBand(1)
        expected = struct.unpack(f"={width*height}f", band.ReadRaster(left, top, width, height))
        assert pixels["values"] == [None if z == band.GetNoDataValue() else z for z in expected]
        band = raw = None
        assert g["names"]==["土地被覆"] and g["image"]
        shutil.copyfile(self.delivered,out/"terrain.html")
        # Use the actual export button, job queue and modal form. Supply synthetic permissions only here.
        from amenonu_qgis.scene_dialog import SceneDialog, export_scene
        from tempfile import mkdtemp
        output_parent = Path(mkdtemp(prefix="scene-", dir=out))
        from qgis.core import QgsLineSymbol, QgsSingleSymbolRenderer
        road = self.project.mapLayersByName("道路")[0]
        old_renderer = road.renderer().clone()
        casing = QgsLineSymbol.createSimple({"color":"#234052", "width":"3"})
        inner = QgsLineSymbol.createSimple({"color":"#578244", "width":"1"})
        casing.appendSymbolLayer(inner.symbolLayer(0).clone())
        casing.setOpacity(.7)
        road.setRenderer(QgsSingleSymbolRenderer(casing))
        original_exec = SceneDialog.exec
        def export_review(dialog):
            dialog.fields["title"].setText("Test terrain")
            dialog.fields["id"].setText("terrain-test")
            dialog.fields["zip"].setChecked(False)
            for i in range(dialog.table.rowCount()):
                for j, value in enumerate(("Layer", f"layer-{i}", "1", "Amenonu test", "CC0"), 1):
                    dialog.table.item(i, j).setText(value)
                dialog.table.cellWidget(i, 6).setChecked(True)
            labels = dialog.table.cellWidget(2, 7)
            assert labels.currentData() is None and labels.findData("zone") > 0
            labels.setCurrentIndex(labels.findData("zone"))
            if dialog.wide:
                from amenonu_qgis.wide import Pyramid
                assert dialog.fields["delivery"].currentData() == "hosted"
                dialog.output = Pyramid(output_parent, dialog.snapshot[0], dialog.options(include_labels=True))
                return
            dialog.save()
            assert "labels" not in dialog.options()["assets"][2]
            dialog.output = export_scene(output_parent, *dialog.snapshot, dialog.options(include_labels=True))
        SceneDialog.exec = export_review
        try:
            d.export_button.click()
            yield from self.wait(lambda: not d.job, "Scene export")
            grid_item = d.analyses.item(3)
            grid_item.setCheckState(Qt.CheckState.Unchecked)
            d.wide_button.click()
            yield from self.wait(lambda: not d.job, "wide export", attempts=700)
            grid_item.setCheckState(Qt.CheckState.Checked)
            wide = output_parent / "terrain-test-r1-wide"
            assert wide.exists(), d.status.text()
            index = json.loads((wide / "wide.json").read_text())
            assert len(index["tiles"]) == 5 and not list(wide.rglob("*.report.json"))
            def local(tile, asset):
                return json.loads((wide / (tile + "-r1") / "assets" / asset).read_text())
            west = local("t1-0-0","layer-1.json")["samplesM"]
            east = local("t1-1-0","layer-1.json")["samplesM"]
            assert west[256::257] == east[::257] and west != east
            points = [len(local(t["id"], "layer-4.geojson")["features"]) for t in index["tiles"][1:]]
            assert sum(points) == 5 and min(points) == 0, points
            for tile in index["tiles"]:
                child = wide / (tile["id"] + "-r1")
                manifest = json.loads((child / "scene.json").read_text())
                assert manifest["bounds"] == tile["bounds"] and manifest["delivery"] == "hosted"
                assert QImage(str(child / "assets/layer-0.png")).width() == 1024
            report["checks"].append("wide 2x2 hosted scenes + clipped features + DEM shared seams")
        finally:
            SceneDialog.exec = original_exec
            road.setRenderer(old_renderer)
        exported = output_parent / "terrain-test-r1"
        assert exported.exists(), d.status.text()
        scene = json.loads((exported / "scene.json").read_text())
        assert len(scene["presets"]) == 4 and scene["layers"][0]["opacity"] == .82
        assert QImage(str(exported / "assets/layer-0.png")).width() == 1024
        assert scene["schemaVersion"] == "amenonu-scene/1.0-draft.2"
        assert scene["layers"][2]["labelField"] == "label"
        assert scene["layers"][3]["styleFields"]["widthPx"] == "width"
        def properties(index):
            geo = json.loads((exported / f"assets/layer-{index}.geojson").read_text())
            return geo["features"][0]["properties"]
        polygon, line, point = (properties(i) for i in (2,3,4))
        assert polygon["label"] in ("0","1") and polygon["stroke"] == "#234052" and polygon["fill"]
        assert line["stroke"] == "#234052" and line["stroke_width"] > 0 and abs(line["opacity"] - .7) < .001
        assert point["size"] > 0 and point["color"] == "#f44272" and point["shape"] == "triangle"
        assert all("zone" not in values for values in (polygon,line,point))
        assert all("label" not in values for values in (line, point))
        report["checks"].append("Scene draft 2 labels + outlines + composite roads + triangle symbols")
        heights = json.loads((exported / "assets/layer-1.json").read_text())
        assert heights["columns"] == 257 and None in heights["samplesM"]
        QDesktopServices.setUrlHandler("http",self.capture)
        try:
            d.live_button.click()
        finally:
            QDesktopServices.unsetUrlHandler("http")
        assert d.live,d.status.text()
        self.browser=QProcess(self)
        self.browser.setWorkingDirectory(str(root))
        self.browser.setStandardErrorFile(str(out/"terrain-browser.log"))
        self.browser.start("node",[str(root/"tests/terrain.mjs"),str(out)])
        self.browser.write((self.url+"\n").encode())
        yield from self.wait(lambda: self.browser.canReadLine() or self.browser.state()==QProcess.ProcessState.NotRunning,
                             "terrain browser", attempts=700)
        assert bytes(self.browser.readLine()).strip()==b"ok", "terrain-browser.log"
        report["checks"].append("Simulated HMD live terrain freeze, table, life-size, pan and desktop return")
        cache = d.live.bridge.windows
        assert 2 <= len(cache.entries) <= 6 and cache.size <= cache.limit
        assert d.live.bridge.ground["view"] == d.live.view
        old=d.live.bridge.ground_id
        self.canvas.setExtent(QgsRectangle(x-265,y-280,x+445,y+280))
        yield from self.wait(lambda:d.live.bridge.ground_id>old,"terrain pan")
        assert not d.live.bridge.windows.entries and not d.live.bridge.jobs
        report["checks"].append("3D terrain pan, zoom, source refetch, bounded LRU, invalidation")
        g=d.live.bridge.ground
        assert g and g["view"]==d.live.view and g["heights"][144]>105, d.status.text()
        self.project.layerTreeRoot().findLayer(background.id()).setItemVisibilityChecked(False)
        yield from self.wait(lambda:not d.live.bridge.ground["image"],"hide raster")
        self.browser.closeWriteChannel()
        yield from self.wait(lambda:self.browser.state()==QProcess.ProcessState.NotRunning,"terrain exit")
        assert self.browser.exitCode()==0,"terrain-browser.log"
        d.live_button.click()
        d.external.setChecked(False)
        d.ground_only.setChecked(True)
        d.run.click()
        yield from self.wait(lambda: d.view_dock and d.view_dock.panel.state.get("measureControl"), "embedded terrain profile")
        panel = d.view_dock.panel
        panel.controls["measure"].click()
        yield from self.wait(lambda: panel.state.get("measure"), "Qt profile toggle")
        assert not panel.save_csv.isEnabled()
        d.view_dock.close()
        d.external.setChecked(True)
        d.ground_only.setChecked(False)
        report["checks"].append("DEM profile, NoData, stable elevation at 1x/5x/20x and far LOD, Qt toggle")
        d.dem.setCurrentIndex(0)
        d.base.setCurrentIndex(0)
        self.project.removeMapLayer(background.id())
        self.project.removeMapLayer(elevation.id())
        report["checks"].append("XYZ, GeoTIFF, DEM + H3 + originals, transparency, pan, hide")

    def advance(self):
        try:
            next(self.steps)
        except StopIteration:
            self.finished=True
            QDesktopServices.unsetUrlHandler("file")
            self.project.setDirty(False)  # Only the blank test project, after removing both fixtures.
            save("passed")
            QTimer.singleShot(150,QApplication.quit)
        except Exception:
            self.finished=True
            QDesktopServices.unsetUrlHandler("file")
            if hasattr(self, "browser"):
                self.browser.closeWriteChannel()
                self.browser.waitForFinished(1500)
            if hasattr(self, "layer") and self.layer.isEditable():
                self.layer.rollBack()
            self.project.setDirty(False)
            if name in utils.plugins:
                utils.unloadPlugin(name)
            failure()


test = Test()
test.start()
