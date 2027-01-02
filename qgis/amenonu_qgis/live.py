"""A persistent index per analysis. Serialize QGIS reads, coalesce feature edits."""
import json
from tempfile import TemporaryDirectory

from qgis.PyQt.QtCore import QObject, QTimer
from qgis.core import QgsProject

from .bridge import Bridge
from .core import METHODS, config, validate_plan
from .index import Index
from .cube import cube_config
from .job import Job
from .source import camera, extract, supports, drawable, temporal_window


class Live(QObject):
    def __init__(self, dock, exe, plans):
        super().__init__(dock)
        self.canvas = dock.canvas
        self.status = dock.status
        self.exe = exe
        self.plans = plans
        options = dock.ground_options()
        self.options = options if options["base"] or options["dem"] else None
        self.ground_timer = self.timer(180, self.draw_ground)
        self.ground_job = None
        self.ground_error = ""
        self.ground_sources = set()
        self.watch = []
        self.job = self.directory = self.bridge = None
        self.closed = False
        self.generation = 0
        self.dirty = set()
        self.cached = {}
        self.indexes = {}
        self.partial = {}
        self.selected = {}
        self.selection_epoch = {}
        self.select_timer = self.timer(35, self.sync_selection)
        self.select_pending = set()
        self.errors = {}
        self.eligible = set()
        self.recheck = self.timer(30, self.observe)
        self.settle = self.timer(140, self.aggregate)
        self.view = self.window = None
        self.time_label = ""
        self.pending = set()
        self.last_scene = None

    def timer(self, ms, callback):
        timer = QTimer(self)
        timer.setSingleShot(True)
        timer.setInterval(ms)
        timer.timeout.connect(callback)
        return timer

    def bind(self, signal, callback, owner=None):
        signal.connect(callback)
        self.watch.append((signal, callback, owner))

    def start(self):
        project = QgsProject.instance()
        sources = set()
        for p in self.plans:
            validate_plan(p)
            key = p["source"]
            layer = project.mapLayer(key)
            if not (drawable(layer) if p["method"] == "original" else supports(layer)):
                raise ValueError(f'{p["name"]} の元レイヤーを確認してください。')
            if key in sources:
                continue
            sources.add(key)
            def edited(*_, source=key):
                self.invalidate(source)
            def changed(fid, *_, source=key):
                self.feature(source, fid)
            def selected(*_, source=key):
                self.selection_changed(source)
            def styled(*_, source=key):
                self.queue(i for i,p in enumerate(self.plans)
                           if p["source"] == source and p["method"] == "original")
            for signal in (layer.styleChanged, layer.rendererChanged, layer.opacityChanged):
                self.bind(signal, styled, key)
            self.bind(layer.selectionChanged, selected, key)
            for signal in (layer.featureAdded, layer.featureDeleted, layer.geometryChanged,
                           layer.attributeValueChanged):
                self.bind(signal, changed, key)
            for signal in (layer.updatedFields, layer.crsChanged,
                           layer.subsetStringChanged, layer.dataChanged, layer.afterRollBack,
                           layer.afterCommitChanges, layer.editingStopped,
                           layer.temporalProperties().changed):
                self.bind(signal, edited, key)
        for signal in (self.canvas.extentsChanged, self.canvas.rotationChanged,
                       self.canvas.destinationCrsChanged, self.canvas.scaleChanged):
            self.bind(signal, self.pan)
        self.bind(self.canvas.layersChanged, self.visibility)
        self.bind(project.layerTreeRoot().visibilityChanged, self.visibility)
        self.bind(project.layersWillBeRemoved, self.removing)
        self.bind(self.canvas.temporalRangeChanged, self.time_changed)
        self.directory = TemporaryDirectory(prefix="amenonu-live-")
        self.bridge = Bridge(self)
        self.pending.update(range(len(self.plans)))
        self.schedule_ground()
        self.observe()
        return self.bridge.url

    def schedule_ground(self, *_):
        if self.closed or not self.options or not self.bridge:
            return
        self.bridge.invalidate_windows()
        if self.ground_job:
            old, self.ground_job = self.ground_job, None
            old.cancel()
        self.ground_timer.start()

    def draw_ground(self):
        if self.closed or not self.view:
            return
        from .ground import Ground, backgrounds
        try:
            sources = backgrounds(self.canvas, self.options)
            dem = QgsProject.instance().mapLayer(self.options["dem"])
            if dem and dem not in sources:
                sources.append(dem)
            for layer in sources:
                if layer.id() not in self.ground_sources:
                    for signal in (layer.styleChanged, layer.dataChanged):
                        self.bind(signal, self.schedule_ground, layer.id())
                    if hasattr(layer,"opacityChanged"):
                        self.bind(layer.opacityChanged, self.schedule_ground, layer.id())
                    self.ground_sources.add(layer.id())
            job = Ground(self, self.canvas, self.view, self.options)
            self.ground_job = job
            job.done.connect(lambda payload, err: self.ground_ready(job, payload, err))
            job.start()
        except Exception as error:
            self.ground_ready(self.ground_job, None, str(error))

    def ground_ready(self, job, payload, error):
        if self.closed or self.ground_job is not job:
            return
        self.ground_job = None
        self.ground_error = error
        self.bridge.ground = payload
        self.bridge.ground_id += 1
        self.publish()

    def unbind(self, ids=None):
        keep = []
        for signal, callback, owner in self.watch:
            if ids is not None and owner not in ids:
                keep.append((signal, callback, owner))
                continue
            try:
                signal.disconnect(callback)
            except (RuntimeError, TypeError):
                pass
        self.watch = keep

    def removing(self, ids):
        if self.closed:
            return
        if self.ground_sources.intersection(ids):
            self.unbind(ids)
            self.ground_sources.difference_update(ids)
            self.schedule_ground()
        removed = {i for i,p in enumerate(self.plans) if p["source"] in ids}
        if removed:
            self.unbind(ids)
            self.eligible.difference_update(removed)
            self.discard(removed)
            self.interrupt(removed)
            self.publish()
            self.visibility()

    def discard(self, indices):
        for i in indices:
            self.drop_index(i)
            self.partial.pop(i, None)
            self.cached.pop(i, None)
            self.errors.pop(i, None)
            self.dirty.discard(i)

    def pan(self, *_):
        self.schedule_ground()
        self.queue(i for i,p in enumerate(self.plans) if p["visible"])

    def visibility(self, *_):
        self.schedule_ground()
        self.queue(())

    def time_changed(self, *_):
        self.schedule_ground()
        project = QgsProject.instance()
        timed = set()
        for i, plan in enumerate(self.plans):
            layer = project.mapLayer(plan["source"])
            if "time" in plan.get("axes", {}):
                continue
            if drawable(layer) and layer.temporalProperties().isActive():
                timed.add(i)
        self.queue(timed)

    def invalidate(self, source):
        self.queue(i for i,p in enumerate(self.plans) if p["source"] == source)

    def drop_index(self, i):
        index = self.indexes.pop(i, None)
        self.selected.pop(i, None)
        if index:
            if self.job is index:
                self.job = None
            index.cancel()

    def interrupt(self, indices):
        if self.job and self.job.key in indices:
            self.drop_index(self.job.key)

    def feature(self, source, fid):
        if self.closed:
            return
        for i in self.eligible:
            if self.plans[i]["source"] != source:
                continue
            if i in self.indexes and (i in self.partial or
                                      (i not in self.pending and i not in self.dirty)):
                ids = self.partial.setdefault(i, set())
                ids.add(fid)
                if len(ids) > 8192:
                    self.partial.pop(i)
            self.pending.add(i)
        self.queue(())

    def queue(self, indices):
        if self.closed:
            return
        full = set(indices)
        for i in full:
            self.partial.pop(i, None)
        self.pending.update(full)
        self.interrupt(full)
        if not self.recheck.isActive():
            self.recheck.start()

    def observe(self):
        if self.closed:
            return
        try:
            visible = {layer.id() for layer in self.canvas.layers()
                       if drawable(layer) and layer.isInScaleRange(self.canvas.scale())}
            allowed = {i for i,p in enumerate(self.plans) if p["source"] in visible}
            hidden = self.eligible - allowed
            self.interrupt(hidden)
            self.discard(hidden)
            self.pending.update(allowed - self.eligible)
            self.eligible = allowed
            self.view = camera(self.canvas)
            self.window = temporal_window(self.canvas)
            self.time_label = "" if self.window is None else " – ".join(
                dt.toString("yyyy/MM/dd HH:mm:ss") or "…" for dt in
                (self.window.begin(), self.window.end()))
            changed = self.pending & allowed
            self.pending.clear()
            self.dirty.update(changed)
            if changed:
                self.settle.start()
            self.publish()
        except Exception as e:
            self.interrupt(range(len(self.plans)))
            self.discard(range(len(self.plans)))
            self.eligible.clear()
            self.publish(str(e))

    def publish(self, problem=""):
        if self.closed:
            return
        version = tuple((i, item["version"]) for i,item in sorted(self.cached.items()))
        layers = None
        if version != self.last_scene:
            layers = [self.cached[i] for i,_ in version]
            self.last_scene = version
        busy = bool(self.job or self.dirty or self.pending or self.ground_job or self.ground_timer.isActive())
        message = problem or self.ground_error or " / ".join(self.errors.values())
        if not message:
            message = ("更新中…" if busy else f"{len(version)} 分析を表示" if version
                       else "背景・地形を表示" if self.options and not self.plans
                       else "対象範囲に地物がありません" if self.eligible else "表示中の対象層なし")
        self.status.setText("ライブ · " + message)
        cursor = (self.window.begin().toMSecsSinceEpoch()
                  if self.window and self.window.begin().isValid() else None)
        self.bridge.publish(dict(view=self.view, time=self.time_label, cursor=cursor, busy=busy,
                                 message=message, selected=self.selected), layers)

    def aggregate(self):
        if self.closed or self.job or self.settle.isActive():
            return
        if self.recheck.isActive():
            self.settle.start()
            return
        while self.dirty:
            i = min(self.dirty)
            self.dirty.remove(i)
            p = self.plans[i]
            self.errors.pop(i, None)
            layer = QgsProject.instance().mapLayer(p["source"])
            try:
                if not drawable(layer) or i not in self.eligible:
                    self.discard([i])
                    continue
                if p["field"] and p["field"] not in [f.name() for f in layer.fields() if f.isNumeric()]:
                    raise ValueError("数値列を再設定してください。")
                ids = self.partial.pop(i, None) if i in self.indexes else None
                if "axes" in p:
                    self.drop_index(i)
                    header = cube_config(p)
                    window = None if "time" in p["axes"] else self.window
                    rows = extract(layer, self.canvas, p["field"], p["visible"], window, axes=p["axes"])
                    job = Job(self, self.directory.name, rows)
                    job.key = i
                    self.generation += 1
                    self.job = self.indexes[i] = job
                    job.done.connect(lambda data, error, job=job:
                        self.failed(job, error) if error else self.finish(job, data, job.count, job.outside))
                    job.start(self.exe, header)
                    return
                if p["method"] == "original":
                    from .original import Original
                    if ids is None or self.window is not None:
                        self.drop_index(i)
                        raw = Original(self, i, p, layer, self.canvas)
                        self.indexes[i] = raw
                        raw.done.connect(lambda data, error, job=raw:
                            self.failed(job, error) if error else self.finish(job, data, job.count, 0))
                        ids = None
                    self.generation += 1
                    self.job = self.indexes[i]
                    self.job.start(self.window, ids)
                    return
                if ids is None:
                    self.drop_index(i)
                    header = config(10, p["method"], p["grid"])
                    self.indexes[i] = Index(self, i, header)
                rows = extract(layer, self.canvas, p["field"], p["visible"], self.window,
                               indexed=True, ids=ids)
                self.generation += 1
                self.job = self.indexes[i]
                self.job.update(rows, ids)
                return
            except Exception as e:
                self.discard([i])
                self.errors[i] = p["name"] + " · " + str(e)
        self.publish()

    def failed(self, index, error):
        i = index.key
        if self.closed or self.indexes.get(i) is not index:
            return
        self.discard([i])
        self.errors[i] = self.plans[i]["name"] + " · " + error
        self.publish()
        self.aggregate()

    def finish(self, index, data, rows, outside):
        if self.closed or self.job is not index:
            return
        self.job = None
        i = index.key
        p = self.plans[i]
        if "axes" in p:
            self.indexes.pop(i, None)
        if i not in self.dirty and i not in self.pending:
            self.cached.pop(i, None)
            self.selected.pop(i, None)
            if data["cells"]:
                self.cached[i] = dict(key=i, version=self.generation, dataset=data, name=p["name"],
                    caption=(p["field"] + " · " if p["field"] else "") + METHODS.get(p["method"], "原形"),
                    rows=rows, outside=outside, palette=p["palette"],
                    height=0 if "ribbon" in p else p["height"], opacity=p["opacity"])
                self.select_pending.add(i)
                self.select_timer.start()
        self.publish()
        if self.dirty:
            self.aggregate()

    def selection_changed(self, source):
        self.selection_epoch[source] = self.selection_epoch.get(source, 0) + 1
        self.select_pending.update(i for i in self.eligible if self.plans[i]["source"] == source)
        self.select_timer.start()

    def valid(self, i, index, version, epoch):
        return (not self.closed and self.indexes.get(i) is index and self.job is not index
                and i not in self.dirty and i not in self.pending
                and self.cached.get(i, {}).get("version") == version
                and self.selection_epoch.get(self.plans[i]["source"], 0) == epoch)

    def sync_selection(self):
        ids = {}
        while self.select_pending:
            i = self.select_pending.pop()
            if i not in self.cached or i not in self.indexes:
                continue
            source = self.plans[i]["source"]
            if source not in ids:
                layer = QgsProject.instance().mapLayer(source)
                if not drawable(layer):
                    continue
                ids[source] = layer.selectedFeatureIds()
            try:
                self.query_selection(i, ids[source])
            except OSError as error:
                self.failed(self.indexes[i], str(error))

    def query_selection(self, i, ids):
        index = self.indexes[i]
        version = self.cached[i]["version"]
        epoch = self.selection_epoch.get(self.plans[i]["source"], 0)
        cells = set()

        def step(reply=None, offset=0):
            if not self.valid(i, index, version, epoch):
                return
            if reply:
                cells.update(reply["selected"])
            if self.plans[i]["method"] == "original":
                cells.update(index.tokens[fid] for fid in ids if fid in index.tokens)
                offset = len(ids)
            if offset < len(ids):
                packet = json.dumps(ids[offset:offset+20000]).encode()
                index.send(b"selected " + packet + b"\n", lambda r: step(r, offset+20000))
            elif self.selected.get(i, []) != sorted(cells):
                self.selected[i] = sorted(cells)
                self.publish()
        step()

    def pick(self, i, version, cell):
        index = self.indexes.get(i)
        if not index or i not in self.cached or self.recheck.isActive():
            return False
        source = self.plans[i]["source"]
        epoch = self.selection_epoch.get(source, 0)
        if "axes" in self.plans[i] or not self.valid(i, index, version, epoch) or (cell and cell not in index.cells):
            return False
        layer = QgsProject.instance().mapLayer(source)
        if not drawable(layer) or layer not in self.canvas.layers():
            return False
        self.selection_epoch[source] = epoch = epoch + 1

        def apply(reply):
            if self.valid(i, index, version, epoch):
                layer.selectByIds(reply["ids"])
                self.selection_changed(source)

        if cell and self.plans[i]["method"] == "original":
            apply({"ids": [index.reverse[cell]]})
        elif cell:
            try:
                index.send(b"pick " + cell.encode("ascii") + b"\n", apply)
            except OSError as error:
                self.failed(index, str(error))
                return False
        else:
            apply({"ids": []})
        return True

    def stop(self):
        if self.closed:
            return
        self.closed = True
        self.ground_timer.stop()
        if self.ground_job:
            self.ground_job.cancel()
        self.recheck.stop()
        self.settle.stop()
        self.unbind()
        self.select_timer.stop()
        for i in list(self.indexes):
            self.drop_index(i)
        if self.bridge:
            self.bridge.stop()
        if self.directory:
            self.directory.cleanup()
        self.deleteLater()
