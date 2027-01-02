import os
import json
from contextlib import contextmanager
from pathlib import Path
import shutil
import sys
from tempfile import TemporaryDirectory

from qgis.PyQt.QtCore import QSettings, Qt, QUrl
from qgis.PyQt.QtGui import QDesktopServices
from qgis.PyQt.QtWidgets import (QCheckBox, QComboBox, QDockWidget, QFileDialog,
                                 QFormLayout, QLabel, QLineEdit, QPushButton,
                                 QSpinBox, QDoubleSpinBox, QWidget, QTabWidget)
try:
    from qgis.PyQt.QtGui import QAction
except ImportError:
    from qgis.PyQt.QtWidgets import QAction
from qgis.PyQt.QtWidgets import (QHBoxLayout, QListWidget, QListWidgetItem,
                                 QScrollArea, QVBoxLayout)
from qgis.core import QgsProject

from .core import METHODS, PALETTES, GRIDS, RIBBON_MODES, grid_config, config, render_scene, validate_plan
from . import ux_text
from .state import DockState, record_settings
from .job import Job, probe, cancel_probe
from .cube import cube_config, instant, validate_axes
from datetime import datetime, timezone
from .source import extract, supports, drawable, canvas_center

TITLE = "Amenonu for QGIS"
CLI_KEY = "Amenonu/SpatialCli"


def has_embedded_view():
    if sys.platform == "darwin":
        return True  # mac_view uses WKWebView.
    if sys.platform == "win32":
        from .windows_view import available
        if available():
            return True
    try:
        from qgis.PyQt.QtWebEngineWidgets import QWebEngineView
    except (ImportError, RuntimeError, OSError):
        return False
    return True


class Plugin:
    def __init__(self, iface):
        self.iface = iface
        self.dock = None

    def initGui(self):
        self.action = QAction(TITLE, self.iface.mainWindow())
        self.action.triggered.connect(self.open)
        self.iface.addPluginToMenu(TITLE, self.action)

    def open(self):
        if self.dock is None:
            self.dock = Dock(self.iface)
            self.iface.addDockWidget(Qt.DockWidgetArea.RightDockWidgetArea, self.dock)
        self.dock.refresh()
        self.dock.show()
        self.dock.raise_()

    def unload(self):
        self.iface.removePluginMenu(TITLE, self.action)
        self.action.deleteLater()
        if self.dock:
            self.dock.shutdown()
            self.iface.removeDockWidget(self.dock)
            self.dock.deleteLater()
            self.dock = None


class Dock(QDockWidget):
    def __init__(self, iface):
        super().__init__(TITLE, iface.mainWindow())
        self.setObjectName("AmenonuSpatialDock")
        self.iface = iface
        self.view_dock = None
        self.optimizer = None
        self.canvas = iface.mapCanvas()
        self.live = None
        self.probe = None
        self.job = None
        self.watch = []
        self.tmp = None
        self.state = DockState()
        self._state_suppress = 0
        self._project_saved_connected = False
        body = QWidget()
        panel = QScrollArea()
        panel.setWidgetResizable(True)
        panel.setWidget(body)
        outer = QVBoxLayout(body)
        form = QFormLayout()
        # Long plain-language labels wrap instead of forcing horizontal
        # scrolling on narrow docks.
        form.setRowWrapPolicy(QFormLayout.RowWrapPolicy.WrapLongRows)
        outer.addLayout(form)

        def heading(key):
            label = QLabel(ux_text.HEADINGS[key])
            font = label.font()
            font.setBold(True)
            label.setFont(font)
            form.addRow(label)
            return label

        def note_row(text):
            label = QLabel(text)
            label.setWordWrap(True)
            form.addRow(label)
            return label

        def row(key, control):
            form.addRow(ux_text.LABELS[key], control)
            label = form.labelForField(control)
            tip = ux_text.TOOLTIPS[key]
            control.setToolTip(tip)
            if label is not None:
                label.setToolTip(tip)
            return label

        # First-run guide: only already-implemented features are mentioned.
        self.guide_heading = heading("guide")
        self.guide = note_row(ux_text.GUIDE_TEXT)
        self.guide.setToolTip(ux_text.TOOLTIPS["guide"])
        self.sample_button = QPushButton(ux_text.SAMPLE_BUTTON)
        self.sample_button.setToolTip(ux_text.TOOLTIPS["sample"])
        self.sample_button.clicked.connect(self.add_sample)
        form.addRow(self.sample_button)
        self.cli_note = note_row(ux_text.CLI_NOTE)
        self.cli = QLineEdit(str(QSettings().value(CLI_KEY, "") or shutil.which("amenonu-spatial") or ""))
        self.cli.setPlaceholderText("amenonu-spatial の実行ファイル")
        self.cli.setToolTip(ux_text.TOOLTIPS["cli"])
        self.browse_button = QPushButton("参照…")
        self.browse_button.setToolTip(ux_text.TOOLTIPS["browse"])
        self.browse_button.clicked.connect(self.browse)
        self.optimize_button = QPushButton("GeoParquetを最適化…")
        self.optimize_button.setToolTip(ux_text.TOOLTIPS["optimize"])
        self.optimize_button.clicked.connect(self.open_optimizer)
        self.layers, self.methods, self.fields = QComboBox(), QComboBox(), QComboBox()
        self.kind, self.mesh, self.palette = QComboBox(), QComboBox(), QComboBox()
        for key in METHODS:
            self.methods.addItem(ux_text.METHOD_LABELS[key], key)
        for key in GRIDS:
            self.kind.addItem(ux_text.KIND_LABELS[key], key)
        for key, label in PALETTES.items():
            self.palette.addItem(label, key)
        self.kind.addItem(ux_text.KIND_LABELS["ribbon"], "ribbon")
        for size in (250, 500, 1000):
            self.mesh.addItem(f"{size} m", size)

        def number(low, high, value, suffix=""):
            box = QSpinBox()
            box.setRange(low, high)
            box.setValue(value)
            box.setSuffix(suffix)
            return box

        self.resolution = number(0, 15, 10)
        self.size = number(1, 100000, 100, " m")
        self.rings = number(0, 31, 5)
        self.center = QLineEdit()
        self.center.setPlaceholderText("経度, 緯度")
        origin = QPushButton("地図中心")
        origin.setToolTip(ux_text.TOOLTIPS["center_button"])
        origin.clicked.connect(self.set_center)
        self.center_button = origin
        self.height = number(0, 100000, 0, " m")
        self.height.setSpecialValueText("自動")
        self.opacity = number(0, 100, 100, " %")
        self.visible = QCheckBox("キャンバスの表示範囲内のみ")
        self.visible.setChecked(True)
        self.title = QLineEdit()
        self.title.setPlaceholderText("空欄なら元のレイヤー名")
        self.base, self.dem = QComboBox(), QComboBox()
        self.base_alpha = number(0, 100, 100, " %")
        self.relief = number(1, 20, 1, " 倍")
        self.ground_only = QCheckBox("背景・地形だけを表示")
        self.add_visible = QPushButton("表示中のレイヤーを一括追加")
        self.add_visible.setToolTip(ux_text.TOOLTIPS["add_visible"])
        self.add_visible.clicked.connect(self.add_visible_layers)
        heading("layer")
        form.addRow(self.add_visible)
        row("layers", self.layers)
        self.visible.setToolTip(ux_text.TOOLTIPS["visible"])
        form.addRow(self.visible)
        row("title", self.title)
        heading("style")
        row("kind", self.kind)
        self.h3_hint = QLabel(ux_text.h3_edge_hint(self.resolution.value()))
        self.h3_hint.setWordWrap(True)
        self.resolution.valueChanged.connect(
            lambda value: self.h3_hint.setText(ux_text.h3_edge_hint(value)))
        self.grid_rows = []
        for key, label_key, control in (("h3", "resolution", self.resolution),
                                        ("jis-mesh", "mesh", self.mesh),
                                        ("square", "size", self.size),
                                        ("square", "rings", self.rings)):
            self.grid_rows.append((key, row(label_key, control), control))
        form.addRow(origin, self.center)
        self.center.setToolTip(ux_text.TOOLTIPS["center"])
        self.grid_rows.append(("square", form.labelForField(self.center), self.center))
        form.addRow(QLabel(""), self.h3_hint)
        self.grid_rows.append(("h3", form.labelForField(self.h3_hint), self.h3_hint))
        row("methods", self.methods)
        row("fields", self.fields)
        row("palette", self.palette)
        row("height", self.height)
        self.ribbon_mode = QComboBox()
        for key in RIBBON_MODES:
            self.ribbon_mode.addItem(ux_text.RIBBON_MODE_LABELS[key], key)
        self.ribbon_rows = []

        def ribbon_row(label_key, widget):
            self.ribbon_rows.append((row(label_key, widget), widget))

        def metres(value, minimum=0):
            box = QDoubleSpinBox()
            # Preserve fractional metre settings on restore/edit.
            box.setDecimals(6)
            box.setRange(minimum, 100000)
            box.setValue(value)
            box.setSuffix(" m")
            return box

        self.road_width, self.deck_depth = metres(10, 0.000001), metres(1.5)
        self.width_field, self.depth_field = QComboBox(), QComboBox()
        ribbon_row("width_field", self.width_field)
        ribbon_row("road_width", self.road_width)
        ribbon_row("depth_field", self.depth_field)
        ribbon_row("deck_depth", self.deck_depth)
        ribbon_row("ribbon_mode", self.ribbon_mode)
        self.elevation = QComboBox()
        row("elevation", self.elevation)
        self.base_height = number(0, 100000, 0, " m")
        row("base_height", self.base_height)
        self.deck_height = metres(0)
        ribbon_row("deck_height", self.deck_height)
        self.options = [(form.labelForField(c), c) for c in
                        (self.methods, self.fields, self.palette, self.height, self.elevation, self.base_height)]
        self.time_field, self.z_field = QComboBox(), QComboBox()
        self.begin, self.end = QLineEdit(), QLineEdit()
        for edit in (self.begin, self.end):
            edit.setPlaceholderText("2025-01-01T00:00:00Z")
        self.seconds = number(1, 86400, 3600, " 秒")
        self.bottom = number(-100000, 100000, -100, " m")
        self.top = number(-100000, 100000, 500, " m")
        self.thickness = number(1, 100000, 10, " m")
        self.axis_rows = []
        for axis, label_key, control in (
            (None, "time_field", self.time_field), ("time", "begin", self.begin),
            ("time", "end", self.end), ("time", "seconds", self.seconds),
            (None, "z_field", self.z_field), ("z", "bottom", self.bottom),
            ("z", "top", self.top), ("z", "thickness", self.thickness)):
            self.axis_rows.append((axis, row(label_key, control), control))
        for combo in (self.time_field, self.z_field):
            combo.currentIndexChanged.connect(self.show_axes)
        row("opacity", self.opacity)
        heading("ground")
        row("base", self.base)
        row("base_alpha", self.base_alpha)
        row("dem", self.dem)
        row("relief", self.relief)
        self.ground_only.setToolTip(ux_text.TOOLTIPS["ground_only"])
        form.addRow(self.ground_only)
        heading("analyses")

        def buttons(*entries):
            box = QHBoxLayout()
            made = []
            for label, handler, tip in entries:
                button = QPushButton(label)
                button.setToolTip(ux_text.TOOLTIPS[tip])
                button.clicked.connect(handler)
                box.addWidget(button)
                made.append(button)
            form.addRow(box)
            return made

        self.add_button, self.update_button = buttons(
            ("分析を追加", self.add_analysis, "add_analysis"),
            ("選択を更新", self.update_analysis, "update_analysis"))
        self.analyses = QListWidget()
        self.analyses.setToolTip(ux_text.TOOLTIPS["analyses"])
        self.analyses.setMinimumHeight(90)
        self.analyses.setMaximumHeight(154)
        form.addRow(self.analyses)
        (self.move_up_button, self.move_down_button,
         self.remove_button, self.save_button) = buttons(
            ("↑", lambda: self.move(-1), "move_up"), ("↓", lambda: self.move(1), "move_down"),
            ("削除", self.remove_analysis, "remove_analysis"),
            ("設定を記録", self.save_plans, "save_plans"))
        self.note = note_row("一覧が空なら上の設定で単独表示。追加後はチェックした分析を表示します。"
                             "「設定を記録」の後は、QGISプロジェクト自体の保存も必要です。")
        heading("advanced")
        form.addRow(ux_text.LABELS["cli"], self.cli)
        cli_label = form.labelForField(self.cli)
        if cli_label is not None:
            cli_label.setToolTip(ux_text.TOOLTIPS["cli"])
        form.addRow(self.browse_button)
        form.addRow(self.optimize_button)
        outer.addStretch()
        self.scene_request = None
        self.scene_tmp = None
        self.wide = None
        self.wide_button = QPushButton("広域配信用に分割…")
        self.wide_button.setToolTip(ux_text.TOOLTIPS["wide"])
        self.wide_button.clicked.connect(lambda: self.start(export=True, wide=True))
        self.export_button = QPushButton("Amenonu Scene を書き出す…")
        self.export_button.setToolTip(ux_text.TOOLTIPS["export"])
        self.export_button.clicked.connect(lambda: self.start(export=True))
        # Primary action: larger and bold so the first step is unambiguous.
        self.run = QPushButton("3Dビューを開く")
        self.run.setToolTip(ux_text.TOOLTIPS["run"])
        self.run.setMinimumHeight(38)
        run_font = self.run.font()
        run_font.setBold(True)
        if run_font.pointSize() > 0:
            run_font.setPointSize(run_font.pointSize() + 2)
        self.run.setFont(run_font)
        self.live_button = QPushButton("ライブ開始")
        self.live_button.clicked.connect(self.toggle_live)
        self.live_button.setToolTip(ux_text.TOOLTIPS["live"])
        self.stop = QPushButton("中止")
        self.stop.setToolTip(ux_text.TOOLTIPS["stop"])
        self.run.clicked.connect(self.start)
        self.stop.clicked.connect(lambda: self.cancel())
        self.status = QLabel()
        self.status.setWordWrap(True)
        # Keep cancellation and progress accessible on compact screens.
        frame = QWidget()
        layout = QVBoxLayout(frame)
        self.tabs = QTabWidget()
        self.tabs.addTab(panel, "分析設定")
        layout.addWidget(self.tabs)
        actions = QHBoxLayout()
        actions.addWidget(self.run)
        actions.addWidget(self.stop)
        self.can_embed = has_embedded_view()
        self.external = QCheckBox("外部ブラウザで開く（VR用）")
        if self.can_embed:
            self.external.setToolTip(ux_text.TOOLTIPS["external"] + "オフの場合はQGIS内の「Amenonu 3D」に表示します。")
        else:
            self.external.setChecked(True)
            self.external.setText("外部ブラウザで開く（内蔵表示は利用不可）")
            self.external.setToolTip("内蔵ブラウザを利用できないため、既定のブラウザで表示します。")
        layout.addWidget(self.external)
        layout.addLayout(actions)
        layout.addWidget(self.live_button)
        self.secondary_note = QLabel(ux_text.SECONDARY_NOTE)
        self.secondary_note.setWordWrap(True)
        layout.addWidget(self.secondary_note)
        scene_actions = QHBoxLayout()
        scene_actions.addWidget(self.export_button)
        scene_actions.addWidget(self.wide_button)
        layout.addLayout(scene_actions)
        self.state_label = QLabel()
        self.state_label.setWordWrap(True)
        layout.addWidget(self.state_label)
        layout.addWidget(self.status)
        self.setWidget(frame)
        self.editor = body
        self.base.currentIndexChanged.connect(self.update_controls)
        self.dem.currentIndexChanged.connect(self.update_controls)
        self.ground_only.toggled.connect(self.update_controls)
        self.layers.currentIndexChanged.connect(self.columns)
        self.methods.currentIndexChanged.connect(self.update_controls)
        self.ribbon_mode.currentIndexChanged.connect(self.show_grid)
        self.kind.currentIndexChanged.connect(self.show_grid)
        self.analyses.currentRowChanged.connect(self.edit_selected)
        self.analyses.itemChanged.connect(self.update_controls)
        self.canvas.layersChanged.connect(self.refresh)
        self.canvas.scaleChanged.connect(self.refresh)
        project = QgsProject.instance()
        project.cleared.connect(self.clear)
        project.layersWillBeRemoved.connect(self.cancel)
        project.readProject.connect(self.restore_plans)
        # QgsProject.projectSaved is emitted after the project file has
        # been written and closed (QGIS 3.2+); only then may the dock
        # claim the settings are saved to disk.
        if hasattr(project, "projectSaved"):
            project.projectSaved.connect(self._project_saved)
            self._project_saved_connected = True
        self._connect_state_signals()
        with self._suppressed_state():
            self.show_grid()
            self.refresh()
        self.restore_plans()
        self._refresh_state()

    @contextmanager
    def _suppressed_state(self):
        """Programmatic widget changes must not look like user edits."""
        self._state_suppress += 1
        try:
            yield
        finally:
            self._state_suppress -= 1

    def _refresh_state(self):
        label = getattr(self, "state_label", None)
        if label is not None:
            label.setText("状態: " + self.state.label())

    def _editor_changed(self, *_):
        if not self._state_suppress:
            self.state.mark_edited()
            self._refresh_state()

    def _ground_changed(self, *_):
        if not self._state_suppress:
            self.state.mark_listed(reflected=False)
            self._refresh_state()

    def _item_changed(self, *_):
        if not self._state_suppress:
            self.state.mark_listed(reflected=False)
            self._refresh_state()

    def _project_saved(self, *_):
        was_waiting = self.state.awaiting_disk
        self.state.mark_disk_saved()
        self._refresh_state()
        if was_waiting and not self.state.unrecorded and not self.state.unreflected:
            self.status.setText("QGISプロジェクトを保存しました。Amenonu設定もディスク保存済みです。")

    def _connect_state_signals(self):
        for combo in (self.layers, self.kind, self.methods, self.fields, self.palette,
                      self.mesh, self.ribbon_mode, self.width_field, self.depth_field,
                      self.elevation, self.time_field, self.z_field):
            combo.currentIndexChanged.connect(self._editor_changed)
        for spin in (self.resolution, self.size, self.rings, self.height, self.opacity,
                     self.road_width, self.deck_depth, self.base_height, self.deck_height,
                     self.seconds, self.bottom, self.top, self.thickness):
            spin.valueChanged.connect(self._editor_changed)
        for edit in (self.title, self.center, self.begin, self.end):
            edit.textChanged.connect(self._editor_changed)
        self.visible.toggled.connect(self._editor_changed)
        for combo in (self.base, self.dem):
            combo.currentIndexChanged.connect(self._ground_changed)
        for spin in (self.base_alpha, self.relief):
            spin.valueChanged.connect(self._ground_changed)
        self.ground_only.toggled.connect(self._ground_changed)
        self.analyses.itemChanged.connect(self._item_changed)

    def set_center(self):
        try:
            x, y = canvas_center(self.canvas)
            self.center.setText(f"{x:.10f}, {y:.10f}")
        except Exception as error:
            self.status.setText(str(error))

    def show_axes(self, *_):
        for axis, label, control in self.axis_rows:
            show = self.kind.currentData() not in ("original", "ribbon") and (
                not axis or bool((self.time_field if axis == "time" else self.z_field).currentData()))
            label.setVisible(show)
            control.setVisible(show)

    def show_grid(self, *_):
        self.show_axes()
        for key, label, control in self.grid_rows:
            label.setVisible(key == self.kind.currentData())
            control.setVisible(key == self.kind.currentData())
        original = self.kind.currentData() == "original"
        ribbon = self.kind.currentData() == "ribbon"
        mode = self.ribbon_mode.currentData()
        self.deck_height.setMinimum(-100000 if mode == "absolute" else 0)
        for label, control in self.ribbon_rows:
            show = ribbon and (control is not self.deck_height or mode != "z")
            label.setVisible(show)
            control.setVisible(show)
        for label, control in self.options:
            show = (control is self.elevation and mode != "z") if ribbon else (
                original == (control in (self.elevation, self.base_height)))
            label.setVisible(show)
            control.setVisible(show)
        self.update_controls()
        if self.kind.currentData() == "square" and not self.center.text():
            self.set_center()

    def browse(self):
        path, _ = QFileDialog.getOpenFileName(self, "信頼できる Amenonu Spatial CLI を選択")
        if path:
            self.cli.setText(path)

    def open_optimizer(self):
        if self.optimizer is None:
            from .optimize_dialog import OptimizeDialog
            self.optimizer = OptimizeDialog(self)
            self.optimizer.cli_ready.connect(self.remember_cli)
        if not self.optimizer.isVisible():
            self.optimizer.cli.setText(self.cli.text())
            self.optimizer.use_active(quiet=True)
        self.optimizer.show()
        self.optimizer.raise_()
        self.optimizer.activateWindow()

    def remember_cli(self, path):
        self.cli.setText(path)
        QSettings().setValue(CLI_KEY, path)

    def ground_options(self):
        return dict(base=self.base.currentData() or "", dem=self.dem.currentData() or "",
                    opacity=self.base_alpha.value(), scale=self.relief.value(),
                    only=self.ground_only.isChecked())

    def refresh_ground(self):
        from qgis.core import QgsRasterLayer, QgsVectorTileLayer
        options = self.ground_options()
        for combo, key in ((self.base, "base"), (self.dem, "dem")):
            combo.blockSignals(True)
            combo.clear()
            combo.addItem("なし", "")
            if key == "base":
                combo.addItem("表示中のラスタ・タイルを合成", "*")
            for layer in QgsProject.instance().mapLayers().values():
                if not layer.isValid():
                    continue
                if key == "base" and isinstance(layer, (QgsRasterLayer, QgsVectorTileLayer)):
                    combo.addItem(layer.name(), layer.id())
                elif (key == "dem" and isinstance(layer, QgsRasterLayer) and layer.bandCount()
                      and layer.providerType() != "wms"):
                    combo.addItem(layer.name(), layer.id())
            combo.setCurrentIndex(max(0, combo.findData(options[key])))
            combo.blockSignals(False)

    def refresh(self, *_):
        self.refresh_ground()
        previous = self.layers.currentData()
        self.layers.blockSignals(True)
        self.layers.clear()
        for layer in self.canvas.layers():
            if drawable(layer) and layer.isInScaleRange(self.canvas.scale()):
                self.layers.addItem(layer.name() + " · " + layer.id()[-6:], layer.id())
        self.layers.setCurrentIndex(max(0, self.layers.findData(previous)))
        self.layers.blockSignals(False)
        if self.job and self.layers.currentData() != previous:
            self.cancel()
        self.columns()
        if not self.job and not self.live:
            self.status.setText("設定を確認し、3Dビューを開いてください。" if self.layers.count()
                                else "表示するベクターレイヤーをQGISで有効にしてください。")

    def layer(self):
        return QgsProject.instance().mapLayer(self.layers.currentData() or "")

    def columns(self, *_):
        with self._suppressed_state():
            self._columns()
        self.update_controls()

    def _columns(self):
        old = self.fields.currentText()
        self.fields.clear()
        layer = self.layer()
        if drawable(layer) and layer.isInScaleRange(self.canvas.scale()):
            self.fields.addItems([f.name() for f in layer.fields() if f.isNumeric()])
        for combo in (self.time_field, self.z_field):
            old_axis = combo.currentData()
            combo.clear()
            combo.addItem("使用しない", None)
            if combo is self.z_field:
                combo.addItem("ジオメトリ Z（m）", "@geometryZ")
            if drawable(layer):
                for f in layer.fields():
                    if combo is self.time_field or f.isNumeric():
                        combo.addItem(f.name(), f.name())
            combo.setCurrentIndex(max(0, combo.findData(old_axis)))
        for combo, fixed in ((self.elevation, "固定高"), (self.width_field, "固定幅"),
                             (self.depth_field, "固定厚")):
            previous = combo.currentData()
            combo.clear()
            combo.addItem(fixed, None)
            for i in range(self.fields.count()):
                field = self.fields.itemText(i)
                combo.addItem(field, field)
            combo.setCurrentIndex(max(0, combo.findData(previous)))
        single = supports(layer)
        line = False
        if not single and drawable(layer):
            from qgis.core import Qgis
            line = layer.geometryType() == Qgis.GeometryType.Line
        self.kind.setEnabled(single or line)
        for i in range(self.kind.count()):
            key = self.kind.itemData(i)
            enabled = key == "original" or (line if key == "ribbon" else single)
            self.kind.model().item(i).setEnabled(enabled)
        if drawable(layer) and not self.kind.model().item(self.kind.currentIndex()).isEnabled():
            self.kind.setCurrentIndex(self.kind.findData("original"))
        if self.fields.findText(old) >= 0:
            self.fields.setCurrentText(old)

    def update_controls(self, *_):
        # First-run guide only while the analysis list is empty.
        guide_visible = not self.analyses.count()
        self.guide_heading.setVisible(guide_visible)
        self.guide.setVisible(guide_visible)
        self.sample_button.setVisible(guide_visible)
        numeric = self.kind.currentData() not in ("original", "ribbon") and self.methods.currentData() != "count"
        self.fields.setEnabled(numeric)
        self.editor.setEnabled(not self.job and not self.live)
        self.external.setEnabled(self.can_embed and not self.job and not self.live)
        ok = self.layers.count() and (not numeric or self.fields.count())
        if self.analyses.count():
            ok = any(enabled for _, enabled in self.plans())
        has_ground = bool(self.base.currentData() or self.dem.currentData())
        if self.ground_only.isChecked() or (not self.layers.count() and not self.analyses.count()):
            ok = has_ground
        self.run.setEnabled(bool(ok and not self.job and not self.live))
        self.export_button.setEnabled(self.run.isEnabled())
        self.wide_button.setEnabled(self.run.isEnabled())
        self.live_button.setEnabled(bool(self.live or (ok and not self.job)))
        self.live_button.setText("ライブ停止" if self.live else "ライブ開始")
        self.stop.setEnabled(bool(self.job))
        self.state.set_running(bool(self.job or self.live), live=bool(self.live))
        self._refresh_state()

    def recipe(self):
        layer = self.layer()
        if self.kind.currentData() in ("original", "ribbon") and drawable(layer):
            plan = dict(source=layer.id(), name=self.title.text().strip() or layer.name(),
                        method="original", field=self.elevation.currentData(), grid=grid_config("original"),
                        visible=self.visible.isChecked(), palette="lagoon",
                        height=self.base_height.value(), opacity=self.opacity.value())
            if self.kind.currentData() == "ribbon":
                mode = self.ribbon_mode.currentData()
                plan["ribbon"] = dict(mode=mode, width=self.road_width.value(),
                    thickness=self.deck_depth.value(), widthField=self.width_field.currentData(),
                    thicknessField=self.depth_field.currentData())
                plan["height"] = self.deck_height.value() if mode != "z" else 0
                if mode == "z":
                    plan["field"] = None
            return plan
        if not supports(layer):
            raise ValueError("点レイヤーを選択してください。")
        method = self.methods.currentData()
        field = self.fields.currentText() if method != "count" else None
        if field == "":
            raise ValueError("数値列を選択してください。")
        kind = self.kind.currentData()
        grid = grid_config(kind, self.resolution.value(),
                           self.mesh.currentData() if kind == "jis-mesh" else self.size.value(),
                           self.center.text().split(","), self.rings.value())
        axes = {}
        if self.time_field.currentData():
            try:
                axes["time"] = dict(field=self.time_field.currentData(), start=instant(self.begin.text()),
                                    end=instant(self.end.text()), step=self.seconds.value()*1000)
            except ValueError as e:
                raise ValueError("開始・終了はISO 8601で入力してください。") from e
        if self.z_field.currentData():
            axes["z"] = dict(field=self.z_field.currentData(), start=self.bottom.value(),
                             end=self.top.value(), step=self.thickness.value())
        plan = dict(source=layer.id(), name=self.title.text().strip() or layer.name(),
                    method=method, field=field, grid=grid, visible=self.visible.isChecked(),
                    palette=self.palette.currentData(), height=self.height.value(),
                    opacity=self.opacity.value())

        if axes:
            plan["axes"] = axes
            cube_config(plan)
        return plan

    def plans(self):
        for i in range(self.analyses.count()):
            item = self.analyses.item(i)
            yield item.data(Qt.ItemDataRole.UserRole), item.checkState() == Qt.CheckState.Checked

    def put(self, plan, enabled=True, row=None, *, select=True, reflected=False):
        item = QListWidgetItem()
        item.setData(Qt.ItemDataRole.UserRole, plan)
        item.setCheckState(Qt.CheckState.Checked if enabled else Qt.CheckState.Unchecked)
        kind = GRIDS[plan["grid"]["type"]]
        if "axes" in plan:
            kind += (" · 時系列" if "time" in plan["axes"] else "") + (" · Voxel" if "z" in plan["axes"] else "")
        item.setText(f'{plan["name"]}  ·  {kind}  ·  {METHODS.get(plan["method"], plan["field"] or "固定高")}')
        if "ribbon" in plan:
            item.setText(f'{plan["name"]}  ·  リボン  ·  {RIBBON_MODES[plan["ribbon"]["mode"]]}')
        item.setToolTip(f'{plan["source"]} / {plan["field"] or kind}')
        if row is None:
            self.analyses.addItem(item)
        else:
            self.analyses.takeItem(row)
            self.analyses.insertItem(row, item)
        if not self._state_suppress:
            self.state.mark_listed(reflected=reflected)
        if select:
            self.analyses.setCurrentItem(item)
            self.update_controls()
        self._refresh_state()

    def add_visible_layers(self):
        from .ground import backgrounds
        seen = {plan["source"] for plan, _ in self.plans()}
        added = skipped = 0
        scale = self.canvas.scale()
        for layer in self.canvas.layers():
            if not drawable(layer) or not layer.isInScaleRange(scale):
                continue
            if layer.id() in seen:
                skipped += 1
                continue
            # Each layer has its own schema. Do not carry over the editor's field or axes.
            plan = dict(source=layer.id(), name=layer.name() or layer.id(),
                        method="original", field=None, grid=grid_config("original"),
                        visible=self.visible.isChecked(), palette="lagoon", height=0, opacity=100)
            self.put(plan, select=False)
            seen.add(layer.id())
            added += 1
        options = self.ground_options()
        composite = [] if options["base"] else backgrounds(self.canvas, dict(options, base="*"))
        if composite:
            self.base.setCurrentIndex(self.base.findData("*"))
        if added:
            self.ground_only.setChecked(False)
        self.update_controls()
        message = f"原形を{added}件追加しました。" if added else "追加できる新しいベクターレイヤーはありません。"
        if skipped:
            message += f" 追加済み {skipped}件。"
        if composite:
            message += f" ラスタ・タイル{len(composite)}件を背景に設定しました。"
        self.status.setText(message)

    def add_sample(self):
        """Add the synthetic CLI-free sample as a new memory layer.

        Never overwrites the existing project or layers: it only adds one
        new layer (or reuses the previously added sample) and points the
        editor at it in original form, so "3Dビューを開く" succeeds
        without the Spatial CLI.
        """
        from qgis.core import QgsFeature, QgsGeometry, QgsPointXY, QgsVectorLayer
        from . import sample_data
        project = QgsProject.instance()
        layer = None
        for candidate in project.mapLayers().values():
            if candidate.customProperty("amenonu/sample"):
                layer = candidate
                break
        if layer is None:
            uri = (f"Polygon?crs=EPSG:4326&field={sample_data.NAME_FIELD}:string(80)"
                   f"&field={sample_data.HEIGHT_FIELD}:double")
            layer = QgsVectorLayer(uri, sample_data.LAYER_NAME, "memory")
            if not layer.isValid():
                self.status.setText("サンプルレイヤーを作成できませんでした。")
                return
            features = []
            for building in sample_data.sample_buildings():
                feature = QgsFeature(layer.fields())
                feature.setGeometry(QgsGeometry.fromPolygonXY(
                    [[QgsPointXY(lon, lat) for lon, lat in building["ring"]]]))
                feature.setAttributes([building["name"], building[sample_data.HEIGHT_FIELD]])
                features.append(feature)
            if not layer.dataProvider().addFeatures(features):
                self.status.setText("サンプル地物を追加できませんでした。")
                return
            layer.setCustomProperty("amenonu/sample", True)
            layer.updateExtents()
            project.addMapLayer(layer)
        # Frame the sample so the first 3D view succeeds even when a
        # background/DEM (which follows the QGIS camera) is configured.
        try:
            from qgis.core import (QgsCoordinateReferenceSystem,
                                   QgsCoordinateTransform, QgsRectangle)
            min_lon, min_lat, max_lon, max_lat = sample_data.sample_extent()
            transform = QgsCoordinateTransform(
                QgsCoordinateReferenceSystem("EPSG:4326"),
                self.canvas.mapSettings().destinationCrs(),
                project.transformContext())
            extent = transform.transformBoundingBox(
                QgsRectangle(min_lon, min_lat, max_lon, max_lat))
            extent.scale(1.4)
            self.canvas.setExtent(extent)
            self.canvas.refresh()
        except Exception:
            pass  # visible=False below still extracts every building.
        self.refresh()
        index = self.layers.findData(layer.id())
        if index < 0:
            self.status.setText("サンプルを追加しました。QGISでレイヤーの表示を有効にしてください。")
            return
        self.layers.setCurrentIndex(index)
        self.columns()
        self.kind.setCurrentIndex(self.kind.findData("original"))
        self.elevation.setCurrentIndex(max(0, self.elevation.findData(sample_data.HEIGHT_FIELD)))
        self.title.setText(sample_data.LAYER_NAME)
        self.ground_only.setChecked(False)
        self.visible.setChecked(False)
        self.show_grid()
        self.state.mark_edited()
        self.update_controls()
        self.status.setText(
            "架空のサンプル建物を新しいレイヤーとして追加しました（既存プロジェクトは上書きしていません）。"
            "下の「3Dビューを開く」を押してください。原形表示なのでCLIは不要です。")

    def add_analysis(self):
        try:
            self.put(self.recipe(), reflected=True)
            self.status.setText("分析を追加しました。設定を変えて別の分析も追加できます。")
        except ValueError as error:
            self.status.setText(str(error))

    def update_analysis(self):
        row = self.analyses.currentRow()
        if row < 0:
            self.status.setText("更新する分析を選択してください。")
            return
        try:
            self.put(self.recipe(), list(self.plans())[row][1], row, reflected=True)
            self.status.setText("分析を更新しました。")
        except ValueError as error:
            self.status.setText(str(error))

    def remove_analysis(self):
        row = self.analyses.currentRow()
        if row >= 0:
            self.analyses.takeItem(row)
            if not self._state_suppress:
                self.state.mark_listed(reflected=False)
                self.state.mark_edited()
        self.update_controls()

    def move(self, delta):
        row = self.analyses.currentRow()
        if row >= 0 and 0 <= row + delta < self.analyses.count():
            item = self.analyses.takeItem(row)
            self.analyses.insertItem(row + delta, item)
            self.analyses.setCurrentItem(item)
            if not self._state_suppress:
                self.state.mark_listed(reflected=False)
            self._refresh_state()

    def edit_selected(self, row):
        if row < 0:
            return
        with self._suppressed_state():
            self._edit_selected(row)
        if not self._state_suppress:
            self.state.mark_editor_loaded()
            self._refresh_state()

    def _edit_selected(self, row):
        plan = self.analyses.item(row).data(Qt.ItemDataRole.UserRole)
        self.layers.setCurrentIndex(self.layers.findData(plan["source"]))
        self.title.setText(plan["name"])
        axes = plan.get("axes", {})
        for axis, combo in (("time", self.time_field), ("z", self.z_field)):
            combo.setCurrentIndex(max(0, combo.findData(axes.get(axis, {}).get("field"))))
        if "time" in axes:
            t = axes["time"]
            for key, edit in (("start", self.begin), ("end", self.end)):
                edit.setText(datetime.fromtimestamp(t[key]/1000, timezone.utc).isoformat())
            self.seconds.setValue(t["step"]//1000)
        if "z" in axes:
            z = axes["z"]
            self.bottom.setValue(z["start"])
            self.top.setValue(z["end"])
            self.thickness.setValue(z["step"])
        if plan["method"] == "original":
            self.elevation.setCurrentIndex(max(0, self.elevation.findData(plan["field"])))
            if "ribbon" in plan:
                r = plan["ribbon"]
                self.ribbon_mode.setCurrentIndex(self.ribbon_mode.findData(r["mode"]))
                self.deck_height.setValue(plan["height"])
                self.road_width.setValue(r["width"])
                self.deck_depth.setValue(r["thickness"])
                for combo, key in ((self.width_field, "widthField"), (self.depth_field, "thicknessField")):
                    combo.setCurrentIndex(max(0, combo.findData(r[key])))
            else:
                self.base_height.setValue(plan["height"])
        else:
            self.methods.setCurrentIndex(self.methods.findData(plan["method"]))
        if plan["field"]:
            self.fields.setCurrentIndex(self.fields.findText(plan["field"]))
        grid = plan["grid"]
        self.kind.setCurrentIndex(self.kind.findData("ribbon" if "ribbon" in plan else grid["type"]))
        if grid["type"] == "square":
            self.center.setText(", ".join(map(str, grid["center"])))
            self.size.setValue(grid["size"])
            self.rings.setValue(grid["rings"])
        elif grid["type"] == "jis-mesh":
            self.mesh.setCurrentIndex(self.mesh.findData(grid["size"]))
        elif grid["type"] == "h3":
            self.resolution.setValue(grid["resolution"])
        self.visible.setChecked(plan["visible"])
        self.palette.setCurrentIndex(self.palette.findData(plan["palette"]))
        if "ribbon" not in plan:
            self.height.setValue(plan["height"])
        self.opacity.setValue(plan["opacity"])
        self.update_controls()

    def save_plans(self):
        """Record list + ground settings into the QGIS project entries.

        This is only step one of saving: the project file itself must
        still be saved in QGIS, so the state becomes "recorded, waiting
        for project save" -- never "saved" -- until projectSaved fires.
        Both entry writes are checked; on partial failure the original
        settings are restored and no success is reported.
        """
        project = QgsProject.instance()
        result = record_settings(
            project,
            json.dumps(self.ground_options()),
            json.dumps(list(self.plans()) + self.rejected),
            backups=self.unreadable)
        if not result.ok:
            self.status.setText(result.message)
            self._refresh_state()
            return
        self.unreadable.clear()
        self.state.mark_recorded()
        message = ("QGISに記録しました（プロジェクト保存待ち）。"
                   "QGISプロジェクト自体も保存してください。"
                   "保存が完了するまでディスク保存済みにはなりません。")
        if self.state.unreflected:
            message += "編集中の設定は一覧に未反映のため、記録されていません。"
        self.status.setText(message)
        self._refresh_state()

    def restore_plans(self, *args):
        self._state_suppress += 1
        try:
            self._restore_plans()
        finally:
            self._state_suppress -= 1
        project = QgsProject.instance()
        if args:
            # readProject: entries just came from the project file.
            disk_saved = True
        else:
            # Dock opened on an existing project: only claim disk-saved
            # for a named project with no unsaved changes.
            file_name = project.fileName() if hasattr(project, "fileName") else ""
            is_dirty = project.isDirty() if hasattr(project, "isDirty") else True
            disk_saved = bool(file_name) and not is_dirty
        self.state.mark_restored(disk_saved=disk_saved,
                                 recorded=getattr(self, "_restored_recorded", True))
        self._refresh_state()

    def _restore_plans(self):
        self.analyses.clear()
        self.rejected = []
        self.unreadable = {}
        warnings = []
        project = QgsProject.instance()
        text, analyses_ok = project.readEntry("Amenonu", "/analysesV1", "[]")
        ground, ground_ok = project.readEntry("Amenonu", "/groundV1", "{}")
        self._restored_recorded = bool(analyses_ok or ground_ok)
        self.refresh_ground()
        try:
            g = json.loads(ground)
            for combo,key in ((self.base,"base"),(self.dem,"dem")):
                combo.setCurrentIndex(max(0, combo.findData(g.get(key,""))))
            self.base_alpha.setValue(int(g.get("opacity",100)))
            self.relief.setValue(int(g.get("scale",1)))
            self.ground_only.setChecked(bool(g.get("only",False)))
        except (TypeError, ValueError, AttributeError, OverflowError):
            self.unreadable["/groundV1"] = ground
            warnings.append("背景設定を読み込めませんでした。")
            self.base.setCurrentIndex(0)
            self.dem.setCurrentIndex(0)
            self.base_alpha.setValue(100)
            self.relief.setValue(1)
            self.ground_only.setChecked(False)
        try:
            entries = json.loads(text)
            if not isinstance(entries, list):
                raise ValueError()
        except (TypeError, ValueError):
            self.unreadable["/analysesV1"] = text
            warnings.append("保存済みの分析設定が不正です。")
            entries = []
        for entry in entries:
            try:
                plan, enabled = entry
                validate_plan(plan)
                if not isinstance(enabled, bool):
                    raise ValueError()
                self.put(plan, enabled)
            except (TypeError, KeyError, ValueError, AttributeError, OverflowError, IndexError):
                self.rejected.append(entry)
        if self.rejected:
            warnings.append(f"{len(entries)}件中{len(self.rejected)}件を読み込めませんでした。")
        self.update_controls()
        if warnings:
            self.status.setText(" ".join(warnings))

    def prepare(self):
        exe = Path(self.cli.text().strip()).expanduser()
        plans = [p for p, enabled in self.plans() if enabled]
        if self.ground_only.isChecked() or (not self.analyses.count() and not self.layers.count()):
            if not (self.base.currentData() or self.dem.currentData()):
                raise ValueError("背景またはDEMを選択してください。")
            self.exe = ""
            return []
        if not self.analyses.count():
            plans = [self.recipe()]
        if not plans:
            raise ValueError("表示する分析をチェックしてください。")
        if any(p["method"] != "original" for p in plans) and (
                not exe.is_absolute() or not exe.is_file() or not os.access(exe, os.X_OK)):
            raise ValueError("参照から Amenonu Spatial CLI の実行ファイルを指定してください。")
        self.exe = str(exe) if self.cli.text().strip() else ""
        validate_axes(plans)
        return plans

    def close_view(self):
        view, self.view_dock = self.view_dock, None
        if view:
            view.detach()

    def show_view(self, url, live=False):
        if self.external.isChecked():
            if not QDesktopServices.openUrl(url):
                raise ValueError("既定のブラウザを開けません。")
            self.close_view()
            return
        from .view_dock import ViewDock
        try:
            if self.view_dock is None:
                self.view_dock = ViewDock(self)
                self.iface.addDockWidget(Qt.DockWidgetArea.BottomDockWidgetArea, self.view_dock)
                window = self.iface.mainWindow()
                window.resizeDocks([self.view_dock], [int(window.height()*0.48)], Qt.Orientation.Vertical)
            self.view_dock.display(url, live)
        except Exception as e:
            self.close_view()
            raise ValueError(f"QGIS内で表示できません。「外部ブラウザで開く」を選択してください。 {e}") from e

    def toggle_live(self):
        if self.live:
            self.stop_live()
            return
        if self.job:
            return
        try:
            if self.probe:
                return
            plans = self.prepare()
            if any(p["method"] != "original" for p in plans):
                exe = self.exe
                self.status.setText("CLI を確認中…")
                probe(self, exe, lambda: self.open_live(plans, exe), self.status.setText)
            else:
                self.open_live(plans, self.exe)
        except Exception as error:
            self.status.setText(str(error))

    def open_live(self, plans, exe):
        try:
            from .live import Live
            if (self.prepare(), self.exe) != (plans, exe):
                raise ValueError("設定が変更されました。再実行してください。")
            self.live = Live(self, self.exe, plans)
            url = self.live.start()
            self.show_view(QUrl(url), live=True)
            if self.exe:
                QSettings().setValue(CLI_KEY, self.exe)
            self.update_controls()
        except Exception as error:
            self.stop_live()
            self.status.setText(str(error))

    def stop_live(self):
        if self.live:
            live, self.live = self.live, None
            live.stop()
            self.close_view()
            self.update_controls()
            self.status.setText("ライブを停止しました。")

    def start(self, *, export=False, wide=False):
        if self.job or self.live or self.probe:
            return
        try:
            plans = self.prepare()
            if (export or wide) and any("ribbon" in p for p in plans):
                raise ValueError("Scene書き出しはリボン未対応です。対象を外すか原形に変更してください。")
            if wide and any(p["method"] != "original" for p in plans):
                raise ValueError("広域配信は背景・DEM・原形に対応します。格子・時空間集計を外してください。")
            if export:
                from .source import camera
                options = self.ground_options()
                keys = [key + ":" + options[key] for key in ("base", "dem") if options[key]]
                keys.extend(json.dumps([p["source"], p["method"], p["field"], p["grid"]["type"],
                                       sorted(p.get("axes", {}))]) for p in plans)
                self.scene_request = (camera(self.canvas), keys, dict(options, scene_export=True, wide=wide))
            self.queue, self.results = [], []
            self.empty_layers = []
            if export:
                self.scene_tmp = TemporaryDirectory(prefix="amenonu-export-")
            else:
                self.cleanup_files()
                self.tmp = TemporaryDirectory(prefix="amenonu-")
            watched = set()
            for p in plans:
                validate_plan(p)
                layer = QgsProject.instance().mapLayer(p["source"])
                if not (drawable(layer) if p["method"] == "original" else supports(layer)) or layer not in self.canvas.layers() or not layer.isInScaleRange(self.canvas.scale()):
                    raise ValueError(f'{p["name"]} の元レイヤーを表示するか、チェックを外してください。')
                if p["field"] and p["field"] not in [f.name() for f in layer.fields() if f.isNumeric()]:
                    raise ValueError(f'{p["name"]} の数値列を再設定してください。')
                self.queue.append((dict(p, visible=True, clip=True) if export else p, layer))
                if layer.id() not in watched:
                    watched.add(layer.id())
                    for signal in (layer.featureAdded, layer.featureDeleted, layer.geometryChanged,
                                   layer.attributeValueChanged, layer.subsetStringChanged,
                                   layer.updatedFields, layer.crsChanged):
                        signal.connect(self.changed)
                        self.watch.append(signal)
            if wide:
                self.wide = self.prepare_wide()
                if not self.wide:
                    self.reset_jobs()
                    self.status.setText("広域書き出しを中止しました。")
                    return
                self.wide_plans = self.queue
            for signal in (self.canvas.extentsChanged, self.canvas.layersChanged):
                signal.connect(self.changed)
                self.watch.append(signal)
            if wide:
                self.next_tile()
            else:
                self.next_job()
        except Exception as error:
            self.fail(str(error))

    def prepare_wide(self):
        from .ground import backgrounds
        from .scene_dialog import SceneDialog
        view, keys, options = self.scene_request
        layers = backgrounds(self.canvas, options)
        dem = QgsProject.instance().mapLayer(options["dem"])
        if not layers and not dem:
            raise ValueError("広域配信には背景またはDEMを選択してください。")
        # Review public metadata before starting any extraction across the region.
        info = dict(names=[layer.name() for layer in layers], image=bool(layers),
                    dem=dem.name() if dem else "", samples=bool(dem))
        sources = [dict(dataset=dict(grid=dict(type="original")), name=p["name"],
                        labelSource=(p["source"], {})) for p, _ in self.queue]
        dialog = SceneDialog(self, view, sources, info, keys, options["scale"], wide=True)
        dialog.exec()
        dialog.deleteLater()
        return dialog.output

    def next_tile(self):
        tile, _ = self.wide.current
        options = self.wide.options
        self.results = []
        self.queue = [] if options.get("detailOnly") and tile["z"] < options["depth"] else [
            (dict(p, tile=tile["bounds"]), layer) for p, layer in self.wide_plans]
        self.next_job()

    def write_tile(self, ground):
        from .scene_dialog import public_labels
        assets = [dict(a) for a in self.wide.options["assets"]]
        offset = len(assets) - len(self.wide_plans)
        for item, meta in zip(self.results, assets[offset:]):
            column = meta.pop("labelColumn", None)
            if column is not None:
                meta["labels"] = public_labels(QgsProject.instance(), item["labelSource"], column)
        if self.wide.write(self.results, ground, assets[:offset+len(self.results)]):
            self.status.setText(f"広域書き出し完了 {self.wide.position}領域 · {self.wide.output}")
            self.reset_jobs()
        else:
            self.next_tile()

    def next_job(self):
        if not self.queue:
            self.complete_scene()
            return
        p, layer = self.queue.pop(0)
        self.current = p
        if p["method"] == "original":
            from .original import Original
            self.plan = None
            self.job = Original(self, 0, p, layer, self.canvas)
            self.job.done.connect(self.finished)
            self.job.progress.connect(self.progress)
            self.update_controls()
            self.job.start()
            return
        self.plan = cube_config(p) if "axes" in p else config(10, p["method"], p["grid"])
        rows = extract(layer, self.canvas, p["field"], p["visible"],
                       **({"axes": p["axes"]} if "axes" in p else {}))
        self.job = Job(self, (self.scene_tmp or self.tmp).name, rows)
        self.job.done.connect(self.finished)
        self.job.progress.connect(self.progress)
        self.update_controls()
        self.progress(0)
        self.job.start(self.exe, self.plan)

    def progress(self, count):
        index = len(self.results) + 1
        unit = "地物" if self.current["method"] == "original" else "点"
        self.status.setText(f'{index}/{index + len(self.queue)}  {self.current["name"]} · {count:,} {unit}')

    def changed(self, *_):
        if self.job:
            self.job.cancel("抽出中に層または表示範囲が変更されました。再実行してください。")

    def cancel(self, *_):
        if self.job:
            self.job.cancel()

    def reset_jobs(self):
        if self.wide:
            self.wide.close()
            self.wide = None
            self.wide_plans = []
        self.scene_request = None
        if self.scene_tmp:
            self.scene_tmp.cleanup()
            self.scene_tmp = None
        for signal in self.watch:
            try:
                signal.disconnect(self.changed)
            except (TypeError, RuntimeError):
                pass
        self.watch.clear()
        self.queue = []
        self.results = []
        self.update_controls()

    def fail(self, message):
        if self.job:
            self.job.cancel(message)
            return
        if self.scene_request is None:
            self.cleanup_files()
        self.reset_jobs()
        self.status.setText(message)

    def finished(self, data, error):
        job, self.job = self.job, None
        p = self.current
        if p["method"] == "original":
            job.deleteLater()
        try:
            if error:
                raise ValueError(error)
            if not self.wide and (not job.count or not data["cells"]):
                if not self.plan:
                    if not self.scene_request and (self.queue or self.results or
                                                   self.base.currentData() or self.dem.currentData()):
                        self.empty_layers.append(p["name"])
                        self.next_job()
                        return
                    raise ValueError("対象範囲に表示できる地物がありません。")
                raise ValueError("対象範囲に点がありません。格子の中心と範囲も確認してください。")
            if self.plan and 'axes' not in p and any(data[key] != value for key, value in self.plan.items() if key != "cells"):
                raise ValueError("CLIの集計設定と出力が一致しません。")
            caption = (p["field"] + " · " if p["field"] else "") + METHODS.get(p["method"], "原形")
            self.results.append(dict(dataset=data, name=p["name"], caption=caption,
                                     rows=job.count-job.outside, outside=job.outside,
                                     palette=p["palette"], height=0 if "ribbon" in p else p["height"], opacity=p["opacity"]))
            if self.scene_request and p["method"] == "original":
                self.results[-1]["labelSource"] = (p["source"], job.reverse)
            if self.queue:
                self.next_job()
                return
            self.complete_scene()
        except Exception as e:
            self.fail(f'{p["name"]} · {e}')

    def complete_scene(self):
        options = self.scene_request[2] if self.scene_request else self.ground_options()
        if options["base"] or options["dem"]:
            from .ground import Ground
            from .source import camera
            view = self.wide.current[1] if self.wide else camera(self.canvas)
            self.job = Ground(self, self.canvas, view, options)
            self.job.done.connect(self.open_scene)
            self.update_controls()
            prefix = f"領域 {self.wide.position+1}/{len(self.wide.tiles)} · " if self.wide else ""
            self.status.setText(prefix + "背景・地形を描画中…")
            self.job.start()
        else:
            self.open_scene(None, "")

    def open_scene(self, ground, error):
        self.job = None
        try:
            if error:
                raise ValueError(error)
            if self.wide:
                self.write_tile(ground)
                return
            if self.scene_request:
                from .scene_dialog import SceneDialog
                view, keys, options = self.scene_request
                dialog = SceneDialog(self, view, self.results, ground, keys, options["scale"])
                dialog.exec()
                self.status.setText(f"書き出し完了 {dialog.output}" if dialog.output else "書き出しを中止しました。")
                dialog.deleteLater()
                self.reset_jobs()
                return
            output = Path(self.tmp.name) / "view.html"
            render_scene(output, self.results, ground)
            self.show_view(QUrl.fromLocalFile(str(output)))
            if self.exe:
                QSettings().setValue(CLI_KEY, self.exe)
            counts = " / ".join(f'{v["name"]} {v["rows"]:,} ' +
                                ("地物" if v["dataset"].get("grid", {}).get("type") == "original" else "点")
                                for v in self.results)
            message = f"{len(self.results)} 分析を表示 · {counts}" if counts else "背景・地形を表示"
            if self.empty_layers:
                message += " / 対象地物なし: " + "、".join(self.empty_layers)
            self.status.setText(message)
            self.reset_jobs()
        except Exception as e:
            self.fail(str(e))

    def cleanup_files(self):
        if self.tmp:
            self.tmp.cleanup()
            self.tmp = None

    def release(self):
        if self.optimizer:
            self.optimizer.close()
        self.close_view()
        cancel_probe(self)
        self.stop_live()
        self.cancel()
        self.cleanup_files()

    def clear(self, *_):
        self.release()
        with self._suppressed_state():
            self.rejected = []
            self.unreadable = {}
            self.base.setCurrentIndex(0)
            self.dem.setCurrentIndex(0)
            self.ground_only.setChecked(False)
            self.analyses.clear()
            self.title.clear()
            self.center.clear()
        self.state.reset()
        self.update_controls()
        self._refresh_state()

    def shutdown(self):
        self.clear()
        QgsProject.instance().readProject.disconnect(self.restore_plans)
        self.canvas.layersChanged.disconnect(self.refresh)
        self.canvas.scaleChanged.disconnect(self.refresh)
        if self._project_saved_connected:
            QgsProject.instance().projectSaved.disconnect(self._project_saved)
            self._project_saved_connected = False
        QgsProject.instance().cleared.disconnect(self.clear)
        QgsProject.instance().layersWillBeRemoved.disconnect(self.cancel)

    def closeEvent(self, event):
        self.release()
        super().closeEvent(event)
