"""Review the exact QGIS snapshot before publishing it."""
import json
from uuid import uuid4

from qgis.PyQt.QtCore import Qt
from qgis.PyQt.QtWidgets import (QCheckBox, QComboBox, QDialog, QDoubleSpinBox, QFileDialog,
                                 QFormLayout, QHBoxLayout, QLabel, QLineEdit, QPushButton,
                                 QSpinBox, QTableWidget, QTableWidgetItem, QTabWidget, QVBoxLayout, QWidget)
from qgis.core import NULL, QgsFeatureRequest, QgsProject

from .scene import MODES, bounds, export_scene, profile_line, sources


def public_labels(project, source, field):
    """Only query the selected column for features in the publishable snapshot."""
    source_id, reverse = source
    layer = project.mapLayer(source_id)
    if layer is None or layer.fields().indexOf(field) < 0:
        raise ValueError("公開ラベル列が見つかりません。再抽出してください。")
    if not reverse:
        return {}
    tokens = {fid: token for token, fid in reverse.items()}
    request = QgsFeatureRequest().setFilterFids(list(tokens))
    request.setSubsetOfAttributes([field], layer.fields())
    values = {}
    iterator = layer.getFeatures(request)
    try:
        for feature in iterator:
            token = tokens.pop(feature.id())
            value = feature[field]
            if value is None or value == NULL:
                continue
            if not isinstance(value, (str, int, float)):
                raise ValueError("ラベル列には文字列または数値を指定してください。")
            values[token] = str(value)
    finally:
        iterator.close()
    if tokens:
        raise ValueError("公開ラベルの対象が変更されました。再抽出してください。")
    return values


class SceneDialog(QDialog):
    def __init__(self, parent, view, results, ground, keys, relief, wide=False):
        super().__init__(parent)
        self.wide = wide
        self.setWindowTitle("広域配信用の分割書き出し" if wide else "Amenonu Scene の書き出し")
        self.resize(880, 600)
        self.output = None
        self.snapshot = (view, results, ground)
        self.keys = keys
        project = QgsProject.instance()
        self.project = project
        try:
            saved = json.loads(project.readEntry("Amenonu", "/sceneV1", "{}")[0])
            if not isinstance(saved, dict):
                saved = {}
        except ValueError:
            saved = {}
        layout = QVBoxLayout(self)
        top = QHBoxLayout()
        layout.addLayout(top)
        left, right = QFormLayout(), QFormLayout()
        top.addLayout(left)
        top.addLayout(right)
        self.fields = {}

        def field(form, key, label, widget, default):
            value = saved.get(key, default)
            if isinstance(widget, QComboBox):
                widget.setCurrentIndex(max(0, widget.findData(value)))
            elif isinstance(widget, QLineEdit):
                widget.setText(str(value))
            elif isinstance(widget, QCheckBox):
                widget.setChecked(value is True)
            else:
                if type(value) not in (int, float) or not 0 <= value < 2147483648:
                    value = default
                widget.setValue(int(value) if isinstance(widget, QSpinBox) else value)
            form.addRow(label, widget)
            self.fields[key] = widget
            return widget

        def choices(entries):
            combo = QComboBox()
            for key, name in entries.items():
                combo.addItem(name, key)
            return combo

        def number(lo, hi, decimal=False):
            widget = QDoubleSpinBox() if decimal else QSpinBox()
            widget.setRange(lo, hi)
            return widget

        field(left, "title", "公開タイトル", QLineEdit(), "")
        field(left, "id", "シーンID", QLineEdit(), "scene-" + uuid4().hex[:12])
        field(left, "revision", "シーン版", number(1, 2147483647), 1)
        field(left, "datum", "鉛直基準（m）", QLineEdit(), "unknown")
        method = field(left, "delivery", "配布", choices({"package": "同梱", "hosted": "HTTPS掲載用",
                                                       "settings": "設定のみ"}), "package")
        catalog = field(left, "catalog", "カタログID", QLineEdit(), "")
        archive = field(left, "zip", "", QCheckBox("同梱データをZIPにする"), True)

        def update():
            catalog.setEnabled(method.currentData() == "settings")
            archive.setEnabled(method.currentData() == "package")

        if wide:
            method.setCurrentIndex(method.findData("hosted"))
            method.setEnabled(False)
            field(left, "depth", "最大分割", choices({1:"2×2（計5領域）", 2:"4×4（計21領域）",
                                                         3:"8×8（計85領域）"}), 1)
            if results:
                field(left, "detailOnly", "", QCheckBox("原形は最詳細の階層のみ"), False)
        method.currentIndexChanged.connect(update)
        update()
        field(right, "default", "初期表示", choices(MODES), "overview")
        tabs = QTabWidget()
        right.addRow(tabs)
        for key, mode in MODES.items():
            panel = QWidget()
            tabs.addTab(panel, mode)
            form = QFormLayout(panel)
            field(form, key + "_quality", "画質", choices({"low": "低", "medium": "中", "high": "高"}), "medium")
            field(form, key + "_bearing", "方位角（度）", number(0, 359), 0)
            if key != "walk":
                field(form, key + "_relief", "地形強調", number(1, 20), relief)
            if key in ("model", "desk"):
                field(form, key + "_width", "卓上の幅（m）", number(0.01, 100, True), 0.8 if key == "model" else 0.6)
            if key == "desk":
                field(form, "hit", "", QCheckBox("ARで水平面を検出"), False)
        self.profile = []
        if not wide and ground and ground.get("samples"):
            load = QPushButton("断面CSVの座標を追加…")
            load.clicked.connect(self.profile_csv)
            right.addRow(load)
        (w, s), (e, n) = bounds(view)
        layout.addWidget(QLabel(f"公開範囲（背景・標高を含む）　西南 {w:.6f}, {s:.6f}　東北 {e:.6f}, {n:.6f}"))
        items = list(sources(results, ground))
        if len(keys) != len(items):
            raise ValueError("背景またはDEMを取得できません。選択と表示を確認してください。")
        self.label_sources = {}
        if any(fmt == "geojson" for fmt, _, _ in items):
            field(left, "extended", "", QCheckBox("記号・線幅を含める（草案2）"), True)
        self.table = QTableWidget(len(items), 8 + len(MODES))
        self.table.setHorizontalHeaderLabels(["制作元（非公開）", "公開名", "資産ID", "版", "出典", "利用条件", "再配布可", "公開ラベル列", *MODES.values()])
        metadata = saved.get("resources", {})
        for i, (fmt, name, data) in enumerate(items):
            saved_row = metadata.get(keys[i]) if isinstance(metadata, dict) else None
            row = saved_row if isinstance(saved_row, dict) and keys.count(keys[i]) == 1 else {}
            if fmt == "background-png":
                name = " + ".join(data["names"])
            elif fmt == "dem-json":
                name = data["dem"]
            elif not wide:
                name += f' ({data["rows"]:,})'
            source = QLabel(f"{name} · {fmt}")
            source.setTextFormat(Qt.TextFormat.PlainText)
            self.table.setCellWidget(i, 0, source)
            for j, (key, default) in enumerate([("name", {"background-png":"背景", "dem-json":"地形"}.get(fmt, "")),
                                                 ("id", "a-" + uuid4().hex[:12]), ("revision", 1),
                                                 ("credit", ""), ("license", "")], 1):
                self.table.setItem(i, j, QTableWidgetItem(str(row.get(key, default))))
            self.table.setCellWidget(i, 6, QCheckBox("確認済"))
            if fmt == "geojson" and "labelSource" in data:
                source_id, _ = data["labelSource"]
                labels = QComboBox()
                labels.addItem("公開しない", None)
                for attribute in project.mapLayer(source_id).fields():
                    labels.addItem(attribute.name(), attribute.name())
                self.table.setCellWidget(i, 7, labels)
                self.label_sources[i] = data["labelSource"]
            for j, key in enumerate(MODES, 8):
                visible = QCheckBox("表示")
                visible.setChecked(key in row["modes"] if isinstance(row.get("modes"), list) else True)
                self.table.setCellWidget(i, j, visible)
        self.table.setColumnWidth(0, 220)
        self.table.setColumnWidth(2, 154)
        self.table.setColumnWidth(3, 45)
        layout.addWidget(self.table)
        note = QLabel("原形のラベルは指定した列の値を公開します。列は書き出すたびに確認してください。集計は表示域の点を使い、格子・時間・高度の全ビンを出力。"
                      "背景画像の文字・正方形の余白、公開名、出典、利用条件と再配布権を確認してください。"
                      "制作設定の保存後はQGISプロジェクトも保存してください。")
        note.setWordWrap(True)
        layout.addWidget(note)
        self.status = QLabel()
        self.status.setWordWrap(True)
        layout.addWidget(self.status)
        actions = QHBoxLayout()
        layout.addLayout(actions)
        for caption, callback in (("制作設定を保存", self.save), ("キャンセル", self.reject),
                                  ("出力先を選んで書き出す…", self.publish)):
            button = QPushButton(caption)
            button.clicked.connect(callback)
            actions.addWidget(button)

    def profile_csv(self):
        button = self.sender()
        if self.profile:
            self.profile = []
            button.setText("断面CSVの座標を追加…")
            return
        path, _ = QFileDialog.getOpenFileName(self, "Amenonu 断面CSV", "", "CSV (*.csv)")
        if path:
            try:
                self.profile = profile_line(path, bounds(self.snapshot[0]))
                button.setText(f"断面線（{len(self.profile)} 点）を除外")
            except (OSError, ValueError) as error:
                self.status.setText(str(error))

    def options(self, include_labels=False):
        options = {}
        for key, widget in self.fields.items():
            if isinstance(widget, QComboBox):
                value = widget.currentData()
            elif isinstance(widget, QLineEdit):
                value = widget.text().strip()
            elif isinstance(widget, QCheckBox):
                value = widget.isChecked()
            else:
                value = widget.value()
            options[key] = value
        options["assets"] = []
        for i in range(len(self.keys)):
            name, key, version, credit, license_text = [self.table.item(i, j).text().strip() for j in range(1, 6)]
            if not version.isdecimal() or len(version) > 16:
                raise ValueError("資産の版は正の整数を入力してください。")
            modes = [key for j, key in enumerate(MODES, 8) if self.table.cellWidget(i, j).isChecked()]
            options["assets"].append(dict(modes=modes, name=name, id=key, revision=int(version), credit=credit,
                                          license=license_text, redistributable=self.table.cellWidget(i, 6).isChecked()))
            if include_labels and i in self.label_sources:
                field = self.table.cellWidget(i, 7).currentData()
                if field is not None:
                    if self.wide:
                        options["assets"][-1]["labelColumn"] = field
                    else:
                        options["assets"][-1]["labels"] = public_labels(self.project, self.label_sources[i], field)
        return options

    def save(self):
        try:
            options = self.options()
            if len(set(self.keys)) != len(self.keys):
                raise ValueError("同じ元レイヤー・方式・列が重複しています。設定保存時は対象を一つにしてください。")
            resources = dict(zip(self.keys, options.pop("assets")))
            for entry in resources.values():
                entry.pop("redistributable")
            options["resources"] = resources
            self.project.writeEntry("Amenonu", "/sceneV1", json.dumps(options))
            self.status.setText("制作設定を記録しました。再配布可否は毎回確認します。")
        except ValueError as error:
            self.status.setText(str(error))

    def publish(self):
        folder = QFileDialog.getExistingDirectory(self, "書き出し先の親フォルダー")
        if folder:
            try:
                if self.wide:
                    from .wide import Pyramid
                    self.output = Pyramid(folder, self.snapshot[0], self.options(include_labels=True))
                else:
                    self.output = export_scene(folder, *self.snapshot, dict(self.options(include_labels=True), profile=self.profile))
                self.accept()
            except (ValueError, OSError) as error:
                self.status.setText(str(error))
