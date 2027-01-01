"""Qt controls for the internal map. Keep all values in the viewer's units."""
import json
import secrets
from pathlib import Path
from qgis.PyQt.QtNetwork import QHostAddress
try:
    from qgis.PyQt.QtWebSockets import QWebSocketServer
except ImportError:
    from PyQt5.QtWebSockets import QWebSocketServer
from qgis.PyQt.QtCore import Qt, QTimer, QUrl
from qgis.PyQt.QtWidgets import (QCheckBox, QComboBox, QFormLayout, QGroupBox,
    QHBoxLayout, QLabel, QListWidget, QListWidgetItem, QPushButton, QScrollArea,
    QSlider, QSpinBox, QVBoxLayout, QWidget, QFileDialog, QMessageBox)

from .core import PALETTES


def label():
    item = QLabel()
    item.setTextFormat(Qt.TextFormat.PlainText)
    item.setWordWrap(True)
    item.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
    return item


def row(*widgets):
    item = QWidget()
    box = QHBoxLayout(item)
    box.setContentsMargins(0, 0, 0, 0)
    for widget in widgets:
        box.addWidget(widget)
    return item


class MapControls(QScrollArea):
    def __init__(self, parent):
        super().__init__(parent)
        self.setWidgetResizable(True)
        self.setObjectName("AmenonuMapControls")
        self.state = {}
        self.updating = False
        self.server = self.client = None
        self.peers = set()
        self.controls = {}
        self.labels = {}
        self.groups = {}
        self.active = None
        body = QWidget()
        self.setWidget(body)
        layout = QVBoxLayout(body)

        def section(key, title):
            group = self.groups[key] = QGroupBox(title)
            layout.addWidget(group)
            form = QFormLayout(group)
            form.setRowWrapPolicy(QFormLayout.RowWrapPolicy.WrapLongRows)
            form.setFieldGrowthPolicy(QFormLayout.FieldGrowthPolicy.AllNonFixedFieldsGrow)
            return form

        def notes(form, *keys):
            for key in keys:
                self.labels[key] = label()
                if form is layout:
                    layout.addWidget(self.labels[key])
                else:
                    form.addRow(self.labels[key])

        def button(key, caption):
            b = self.controls[key] = QPushButton(caption)
            b.clicked.connect(lambda: self.send(key))
            return b

        def check(key, caption):
            b = self.controls[key] = QCheckBox(caption)
            b.toggled.connect(lambda value: self.send(key, value))
            return b

        def slider(key, low=0, high=100):
            bar = self.controls[key] = QSlider(Qt.Orientation.Horizontal)
            bar.setRange(low, high)
            bar.valueChanged.connect(lambda value: self.send(key, value))
            return bar

        def combo(key, choices):
            box = self.controls[key] = QComboBox()
            for value, caption in choices.items():
                box.addItem(caption, value)
            box.currentIndexChanged.connect(lambda *_: self.send(key, box.currentData()))
            return box

        layout.addWidget(button("reset", "視点をリセット"))
        notes(layout, "pick")
        live = section("live", "ライブ同期")
        notes(live, "liveMsg", "interval")
        live.addRow(check("follow", "QGISの視点に追従"))
        live.addRow(check("stream", "地形を自動取得"))
        notes(live, "streamStatus")
        live.addRow(check("link", "クリックで元地物を選択"))
        notes(live, "selection")
        live.addRow(button("clearSelection", "この層の選択を解除"))

        clock = section("clock", "時間スライス（UTC）")
        clock.addRow(check("followTime", "QGISの時刻に追従"))
        notes(clock, "date")
        clock.addRow(slider("frame"))
        clock.addRow(row(button("play", "再生"), combo("speed",
            {"1000":"1 コマ/秒", "500":"2 コマ/秒", "200":"5 コマ/秒", "100":"10 コマ/秒"})))

        vertical = section("vertical", "高度スライス（地表比）")
        notes(vertical, "band")
        vertical.addRow(slider("slice", -1))
        vertical.addRow(check("cutaway", "地表を隠す（深度表示）"))

        analysis = section("analysis", "分析レイヤー")
        self.layers = QListWidget()
        self.layers.setMaximumHeight(112)
        self.layers.setMinimumHeight(60)
        self.layers.currentItemChanged.connect(self.select)
        self.layers.itemChanged.connect(self.visibility)
        analysis.addRow(self.layers)
        self.layout_buttons = row(button("overlay", "重ねる"), button("split", "縦に分ける"))
        for key in ("overlay", "split"):
            self.controls[key].setCheckable(True)
        analysis.addRow(self.layout_buttons)
        self.gap_value = QLabel()
        self.gap_row = row(QLabel("層の間隔"), slider("gap", 1, 60), self.gap_value)
        self.gap_row.setToolTip("地図の幅に対するレイヤーの間隔")
        analysis.addRow(self.gap_row)
        notes(analysis, "metric", "grid", "summary")
        self.legend = QLabel()
        self.legend.setWordWrap(True)
        self.legend.setTextFormat(Qt.TextFormat.RichText)
        analysis.addRow(self.legend)
        analysis.addRow("配色", combo("palette", PALETTES))
        meters = self.controls["meters"] = QSpinBox()
        meters.setRange(0, 100000)
        meters.setSpecialValueText("自動")
        meters.setSuffix(" m")
        meters.setKeyboardTracking(False)
        meters.valueChanged.connect(lambda n: self.send("meters", n))
        analysis.addRow("最大高", meters)
        notes(analysis, "height")
        self.percent = QLabel()
        analysis.addRow("不透明度", row(slider("opacity"), self.percent))

        ground = section("ground", "背景と地形")
        notes(ground, "baseNames", "altitude")
        self.base = QLabel()
        self.relief = QLabel()
        ground.addRow("背景", row(slider("baseAlpha"), self.base))
        ground.addRow("地形強調", row(slider("relief", 1, 20), self.relief))
        profile = section("measureControl", "標高と地形断面")
        profile.addRow(check("measure", "地表をクリックして計測"))
        profile.addRow(row(button("profileUndo", "1点戻す"), button("profileClear", "クリア")))
        self.save_csv = QPushButton("断面CSVを保存")
        self.save_csv.clicked.connect(self.request_csv)
        self.pending_csv = None
        profile.addRow(self.save_csv)
        self.optional = [(analysis, self.controls[k], "style") for k in ("palette", "meters")]
        self.optional.extend([(ground, self.base.parentWidget(), "baseControl"),
                              (ground, self.relief.parentWidget(), "reliefControl")])
        notes(layout, "performance", "coords", "credits")
        layout.addStretch()

    def load(self, web, url, bridge):
        self.close_panel()
        self.pending_csv = None
        self.session = secrets.token_hex(12)
        self.sequence = 0
        self.state = {}
        self.setEnabled(False)
        self.server = QWebSocketServer("Amenonu", QWebSocketServer.SslMode.NonSecureMode, self)
        self.server.newConnection.connect(self.connect_panel)
        if not self.server.listen(QHostAddress("127.0.0.1"), 0):
            raise RuntimeError(self.server.errorString())
        port = self.server.serverPort()
        # Allow only this control endpoint in the embedded document.
        policy = f"connect-src ws://127.0.0.1:{port} ".encode()
        if bridge:
            bridge.page = bridge.page.replace(b"connect-src ", policy, 1)
        else:
            path = Path(url.toLocalFile())  # private snapshot produced by open_scene
            path.write_bytes(path.read_bytes().replace(b"connect-src ", policy, 1))
        target = QUrl(url)
        target.setFragment(f"dock.{self.session}.{port}." + url.fragment())
        web.load(target)

    def connect_panel(self):
        socket = self.server.nextPendingConnection()
        if len(self.peers) >= 4:
            socket.close()
            socket.deleteLater()
            return
        self.peers.add(socket)
        if hasattr(socket, "setMaxAllowedIncomingMessageSize"):
            socket.setMaxAllowedIncomingMessageSize(2**20)
        socket.textMessageReceived.connect(lambda message: self.receive(socket, message))
        socket.disconnected.connect(lambda: self.disconnect_panel(socket))
        timeout = QTimer(socket)
        timeout.setSingleShot(True)
        timeout.timeout.connect(lambda: socket.close() if socket != self.client else None)
        timeout.start(3000)

    def disconnect_panel(self, socket):
        self.peers.discard(socket)
        if socket == self.client:
            self.client = None
            self.setEnabled(False)
        socket.deleteLater()

    def request_csv(self):
        path, _ = QFileDialog.getSaveFileName(self, "断面CSVを保存", "amenonu-profile.csv", "CSV (*.csv)")
        if path and self.client:
            self.pending_csv = (self.sequence + 1, path)
            self.send("profileCSV")

    def receive(self, socket, message):
        if socket not in self.peers:
            return
        if socket != self.client:
            if self.client or not secrets.compare_digest(message.encode(), self.session.encode()):
                socket.close()
                return
            self.client = socket
            self.sequence = 0
            return
        self.updating = True
        try:
            sequence, data = json.loads(message)
            if "csv" in data:
                if self.pending_csv and sequence == self.pending_csv[0]:
                    _, path = self.pending_csv
                    self.pending_csv = None
                    text = data["csv"]
                    if (text.startswith("distance_m,longitude,latitude,elevation_m\r\n")
                            and all(ch in "0123456789-,.\r\n" for ch in text.split("\n",1)[1])):
                        try:
                            Path(path).write_bytes(text.encode("ascii"))
                        except OSError as exc:
                            QMessageBox.warning(self, "断面CSV", str(exc))
                return
            if sequence == self.sequence:
                self.render(data)
                self.setEnabled(True)
        except (TypeError, KeyError, ValueError, AttributeError):
            socket.close()
        finally:
            self.updating = False

    def close_panel(self):
        self.client = None
        for socket in list(self.peers):
            self.peers.discard(socket)
            socket.abort()
        if self.server:
            self.server.close()
            self.server.deleteLater()
            self.server = None

    def select(self, item, previous):
        if item:
            self.active = item.data(Qt.ItemDataRole.UserRole)
            self.send("active", None, self.active)

    def visibility(self, item):
        self.send("visible", item.checkState() == Qt.CheckState.Checked,
                  item.data(Qt.ItemDataRole.UserRole))

    def send(self, key, value=None, target=None):
        if self.updating or not self.client:
            return
        if key in ("palette", "meters", "opacity"):
            target = self.active
        self.sequence += 1
        self.client.sendTextMessage(json.dumps([self.sequence, [key, value, target]]))

    def render(self, data):
        for key, group in self.groups.items():
            group.setVisible(data[key])
        for key, item in self.labels.items():
            if item.text() != data[key]:
                item.setText(data[key])
            item.setVisible(bool(data[key]))
        for form, field, key in self.optional:
            field.setVisible(data[key])
            form.labelForField(field).setVisible(data[key])
        for key, widget in self.controls.items():
            if isinstance(widget, QCheckBox):
                widget.setChecked(data[key])
            elif isinstance(widget, QComboBox):
                widget.setCurrentIndex(widget.findData(data[key]))
            elif isinstance(widget, QSlider) and not widget.isSliderDown():
                if key in ("frame","slice"):
                    widget.setMaximum(data["frames" if key=="frame" else "levels"])
                widget.setValue(int(data[key]))
            elif isinstance(widget, QSpinBox) and not widget.hasFocus():
                widget.setValue(int(data[key] or 0))
        for widget in (self.save_csv, self.controls["profileUndo"], self.controls["profileClear"]):
            widget.setEnabled(data["measured"])
        self.controls["stream"].setVisible(data["streamControl"])
        self.controls["followTime"].setVisible(data["live"])
        self.controls["play"].setText(data["play"])
        self.controls["clearSelection"].setEnabled(data["clear"])
        self.layout_buttons.setVisible(data["layout"])
        self.gap_row.setVisible(data["layout"] and data["split"])
        self.gap_value.setText(data["gap"]+"%")
        self.controls["split"].setChecked(data["split"])
        self.controls["overlay"].setChecked(not data["split"])
        self.percent.setText(data["opacity"]+"%")
        self.base.setText(data["baseAlpha"]+"%")
        self.relief.setText(data["relief"]+" 倍")
        if self.state.get("layers") != data["layers"]:
            self.layers.clear()
            self.active = None
            for layer in data["layers"]:
                item = QListWidgetItem(layer["name"])
                item.setData(Qt.ItemDataRole.UserRole, layer["id"])
                item.setCheckState(Qt.CheckState.Checked if layer["visible"] else Qt.CheckState.Unchecked)
                self.layers.addItem(item)
                if layer["active"]:
                    self.layers.setCurrentItem(item)
        if self.state.get("legend") != data["legend"] or self.state.get("colors") != data["colors"]:
            from html import escape
            import re
            def chip(color):
                if not re.fullmatch(r"rgb\(\d+, *\d+, *\d+\)",color):
                    return ""
                return f'<span style="color:{color}">■</span> '
            self.legend.setText("".join(map(chip, data["colors"])) + "<br>".join(
                chip(color) + escape(text) for color, text in data["legend"] if text))
        self.state = data
