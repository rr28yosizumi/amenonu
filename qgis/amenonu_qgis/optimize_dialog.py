"""Non-modal front end for the local amenonu-spatial GeoParquet command."""
import os
from pathlib import Path

from qgis.PyQt.QtCore import QProcess, Qt, QUrl, pyqtSignal
from qgis.PyQt.QtGui import QDesktopServices
from qgis.PyQt.QtWidgets import (QComboBox, QDialog, QFileDialog, QFormLayout,
                                 QHBoxLayout, QLabel, QLineEdit, QPlainTextEdit,
                                 QProgressBar, QPushButton, QSpinBox, QVBoxLayout, QWidget)

SUFFIXES = (".parquet", ".geoparquet")
FILTER = "GeoParquet (*.parquet *.geoparquet *.PARQUET *.GEOPARQUET)"


class OptimizeDialog(QDialog):
    cli_ready = pyqtSignal(str)

    def __init__(self, dock):
        super().__init__(dock)
        self.iface = dock.iface
        self.setWindowTitle("GeoParquetを最適化")
        self.resize(560, 460)
        self.process = None
        self.result_path = None
        layout = QVBoxLayout(self)
        self.options = QWidget()
        form = QFormLayout(self.options)
        form.setContentsMargins(0, 0, 0, 0)
        layout.addWidget(self.options)

        def row(*items):
            box = QHBoxLayout()
            for item in items:
                if isinstance(item, tuple):
                    title, slot = item
                    item = QPushButton(title)
                    item.clicked.connect(slot)
                box.addWidget(item)
            return box

        self.cli = QLineEdit()
        self.cli.setPlaceholderText("信頼できる amenonu-spatial の実行ファイル")
        form.addRow("Spatial CLI", row(self.cli, ("参照…", self.choose_cli)))
        self.source = QLineEdit()
        self.source.setPlaceholderText("ローカルのGeoParquetまたはフォルダー")
        form.addRow("入力", self.source)
        form.addRow(row(("選択中のレイヤー", self.use_active), ("ファイル…", self.choose_file),
                        ("フォルダー…", self.choose_directory)))
        self.output = QLineEdit()
        form.addRow("出力先", row(self.output, ("参照…", self.choose_output)))
        self.order = QComboBox()
        self.order.addItem("Hilbert順（空間ソート）", "hilbert")
        self.order.addItem("元の順序を維持", "none")
        form.addRow("並び順", self.order)
        self.size = QSpinBox()
        self.size.setRange(1, 2147483647)
        self.size.setValue(128)
        self.size.setSuffix(" 行")
        form.addRow("Row Group", self.size)
        note = QLabel("入力ファイル全体を処理します。選択地物や表示範囲には限定しません。"
                      "フォルダーは直下のParquetだけが対象です。既存ファイルは上書きしません。"
                      "空間ソートでは行番号に基づく地物IDが変わる場合があります。")
        note.setWordWrap(True)
        form.addRow(note)
        self.run = QPushButton("最適化を実行")
        self.run.clicked.connect(self.start)
        self.stop = QPushButton("中止")
        self.stop.clicked.connect(self.cancel)
        self.stop.setEnabled(False)
        layout.addLayout(row(self.run, self.stop))
        self.progress = QProgressBar()
        self.progress.hide()
        layout.addWidget(self.progress)
        self.status = QLabel("入力と出力先を確認してください。")
        self.status.setTextFormat(Qt.TextFormat.PlainText)
        self.status.setWordWrap(True)
        layout.addWidget(self.status)
        self.log = QPlainTextEdit()
        self.log.setReadOnly(True)
        self.log.setMaximumBlockCount(200)
        layout.addWidget(self.log)
        self.open_folder = QPushButton("出力フォルダーを開く")
        self.open_folder.clicked.connect(self.reveal)
        self.add = QPushButton("地図に追加")
        self.add.clicked.connect(self.add_layer)
        layout.addLayout(row(self.add, self.open_folder, ("閉じる", self.close)))
        self.source.textChanged.connect(self.clear_result)
        self.output.textChanged.connect(self.clear_result)
        self.clear_result()

    def clear_result(self):
        self.result_path = None
        self.open_folder.setEnabled(False)
        self.add.setEnabled(False)
        self.progress.hide()
        self.log.clear()
        self.status.setText("入力と出力先を確認してください。")

    def choose_cli(self):
        path, _ = QFileDialog.getOpenFileName(self, "信頼できる Amenonu Spatial CLI を選択")
        if path:
            self.cli.setText(path)

    def use_active(self, quiet=False):
        layer = self.iface.activeLayer()
        if layer and layer.providerType() == "ogr":
            path = Path(layer.source().split("|", 1)[0])
            if path.suffix.lower() in SUFFIXES and path.is_file():
                self.set_source(path)
                return
        if not quiet:
            self.status.setText("QGISでローカルのGeoParquetレイヤーを選択してください。")

    def set_source(self, path):
        self.source.setText(str(path))
        name = path.name + "-optimized" if path.is_dir() else path.stem + "-optimized" + path.suffix
        self.output.setText(str(path.with_name(name) if path.name else path / "optimized"))

    def choose_file(self):
        path, _ = QFileDialog.getOpenFileName(self, "GeoParquetを選択", "", FILTER)
        if path:
            self.set_source(Path(path))

    def choose_directory(self):
        path = QFileDialog.getExistingDirectory(self, "入力フォルダーを選択")
        if path:
            self.set_source(Path(path))

    def choose_output(self):
        if self.source.text() and Path(self.source.text()).is_dir():
            path = QFileDialog.getExistingDirectory(self, "出力フォルダーを選択", self.output.text())
        else:
            path, _ = QFileDialog.getSaveFileName(self, "新規ファイルを指定", self.output.text(), FILTER)
        if path:
            self.output.setText(path)

    def start(self):
        if self.process:
            return
        self.clear_result()
        try:
            exe, src, dst = (Path(edit.text().strip()).expanduser()
                             for edit in (self.cli, self.source, self.output))
            if not exe.is_absolute() or not exe.is_file() or not os.access(exe, os.X_OK):
                raise ValueError("参照から信頼できる Amenonu Spatial CLI を指定してください。")
            if not src.is_absolute() or not (src.is_file() or src.is_dir()):
                raise ValueError("入力ファイルまたはフォルダーを絶対パスで指定してください。")
            if not dst.is_absolute():
                raise ValueError("出力先を絶対パスで指定してください。")
            self.folder = src.is_dir()
            if self.folder:
                if dst.resolve() == src.resolve() or (dst.exists() and not dst.is_dir()):
                    raise ValueError("入力とは別の出力フォルダーを指定してください。")
            elif dst.exists() or dst.suffix.lower() not in SUFFIXES or not dst.parent.is_dir():
                raise ValueError("既存のフォルダーに新しい .parquet または .geoparquet ファイル名を指定してください。")
        except (OSError, ValueError, RuntimeError) as error:
            self.status.setText(str(error))
            return

        self.cancelled = False
        self.completed = 0
        self.destination = dst
        self.options.setEnabled(False)
        self.run.setEnabled(False)
        self.stop.setEnabled(True)
        self.status.setText("最適化中…")
        self.progress.setRange(0, 0)
        self.progress.show()
        proc = self.process = QProcess(self)
        proc.readyReadStandardOutput.connect(self.read_lines)
        proc.finished.connect(self.finish)
        proc.errorOccurred.connect(self.failed)
        proc.start(str(exe), ["optimize-geoparquet", str(src), "--output", str(dst),
                              "--sort", self.order.currentData(), "--row-group-size", str(self.size.value())])

    def read_lines(self):
        while self.process and self.process.canReadLine():
            line = bytes(self.process.readLine()).decode("utf8", "replace").strip()
            self.log.appendPlainText(line)
            self.completed += 1
            self.status.setText(f"最適化中… {self.completed}ファイル完了")

    def failed(self, error):
        if error == QProcess.ProcessError.FailedToStart:
            self.finish(-1)

    def finish(self, code, *_):
        if not self.process:
            return
        self.read_lines()
        proc, self.process = self.process, None
        self.options.setEnabled(True)
        self.run.setEnabled(True)
        self.stop.setEnabled(False)
        self.progress.hide()
        proc.deleteLater()
        if self.cancelled:
            self.status.setText("中止しました。完了したファイルは出力先に残ります。")
        elif code or not self.completed or not self.destination.exists():
            detail = bytes(proc.readAllStandardError()).decode("utf8", "replace").strip()
            self.log.appendPlainText(detail or proc.errorString())
            self.status.setText("最適化に失敗しました。出力先とエラーを確認してください。" if code != 2 else
                                "optimize-geoparquet 対応のSpatial CLIを指定してください。")
        else:
            self.result_path = self.destination
            self.open_folder.setEnabled(True)
            self.add.setEnabled(not self.folder)
            self.status.setText(f"最適化完了 · {self.completed}ファイル")
            self.cli_ready.emit(proc.program())

    def reveal(self):
        path = self.result_path if self.folder else self.result_path.parent
        if not QDesktopServices.openUrl(QUrl.fromLocalFile(str(path))):
            self.status.setText("出力フォルダーを開けません。")

    def add_layer(self):
        layer = self.iface.addVectorLayer(str(self.result_path), self.result_path.stem, "ogr")
        if layer and layer.isValid():
            self.add.setEnabled(False)
            self.status.setText("最適化したレイヤーを地図に追加しました。")
        else:
            self.status.setText("出力をQGISに読み込めません。")

    def cancel(self):
        if self.process:
            self.cancelled = True
            self.stop.setEnabled(False)
            self.process.kill()

    def done(self, result):
        self.cancel()
        super().done(result)
