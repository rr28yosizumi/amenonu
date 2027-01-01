"""Run the trusted Rust CLI without blocking on pipe writes or reading all points."""
import json
from pathlib import Path
from time import monotonic

from qgis.PyQt.QtCore import QObject, QProcess, QTimer, pyqtSignal

from .core import arguments, compatible_cli

_checked = {}


def probe(owner, exe, ready, failed):
    key = (exe, Path(exe).stat().st_mtime_ns)
    if key in _checked:
        if _checked[key]:
            ready()
        else:
            failed("Amenonu Spatial CLI を更新してください。")
        return
    proc = QProcess(owner)
    owner.probe = proc
    timer = QTimer(proc)
    timer.setSingleShot(True)
    timer.timeout.connect(proc.kill)

    def finish(code, *_):
        if owner.probe is not proc:
            return
        owner.probe = None
        timer.stop()
        proc.deleteLater()
        try:
            ok = code == 0 and compatible_cli(json.loads(bytes(proc.readAllStandardOutput())))
        except ValueError:
            ok = False
        if code == 0:
            _checked[key] = ok
        if ok:
            ready()
        else:
            failed("Amenonu Spatial CLI を更新してください（live protocol 1・4,096セル対応）。")

    proc.finished.connect(finish)
    proc.errorOccurred.connect(lambda *_: finish(-1))
    timer.start(10000)
    proc.start(exe, ["api-info"])


def cancel_probe(owner):
    proc, owner.probe = getattr(owner, "probe", None), None
    if proc:
        proc.kill()
        proc.deleteLater()



class Job(QObject):
    done = pyqtSignal(object, str)
    progress = pyqtSignal(int)

    def __init__(self, parent, directory, rows):
        super().__init__(parent)
        self.rows = rows
        self.count = 0
        self.path = Path(directory) / "config.json"
        self.proc = QProcess(self)
        self.timer = QTimer(self)
        self.timer.setInterval(1)
        self.timer.timeout.connect(self.pump)
        self.proc.started.connect(self.timer.start)
        self.proc.finished.connect(self.finish)
        self.proc.errorOccurred.connect(self.failed)
        self.closed = False
        self.sent = False

    def start(self, exe, config):
        self.path.write_text(json.dumps(config), encoding="utf8")
        self.cube = config if "dataset" in config else None
        probe(self, exe, lambda: self.proc.start(exe, arguments(self.path, bool(self.cube))), self.cancel)

    def pump(self):
        if self.closed or self.proc.bytesToWrite() > 262144:
            return
        batch = bytearray()
        deadline = monotonic() + 0.004
        try:
            for _ in range(1024):
                row = next(self.rows, None)
                if row is None:
                    self.sent = True
                    self.timer.stop()
                    break
                if row:
                    batch.extend(row)
                    self.count += 1
                if monotonic() >= deadline:
                    break
            if batch and self.proc.write(bytes(batch)) != len(batch):
                raise OSError("CLIへのデータ転送に失敗しました。")
            self.progress.emit(self.count)
            if self.sent:
                self.proc.closeWriteChannel()
        except Exception as e:
            self.cancel(str(e))

    def failed(self, *_):
        if not self.closed:
            self.cancel(self.error_text())

    def error_text(self):
        msg = bytes(self.proc.readAllStandardError()).decode("utf8", "replace")
        if "cell limit" in msg:
            if self.cube:
                return "65,536区画を超えました。時間・高度幅を広げてください。"
            return "4,096セルを超えました。範囲を絞るか格子を粗くしてください。"
        return (msg or self.proc.errorString())[:400]

    def finish(self, code, *_):
        if self.closed:
            return
        if code or not self.sent:
            self.cancel(self.error_text())
            return
        try:
            data = json.loads(bytes(self.proc.readAllStandardOutput()))
        except ValueError:
            self.cancel("CLIの出力が不正です。Amenonu Spatial 0.9.0を確認してください。")
            return
        if self.cube:
            from .cube import check_result
            try:
                check_result(data, self.cube)
            except (KeyError, TypeError, ValueError, AttributeError) as e:
                self.cancel(str(e))
                return
        stats = bytes(self.proc.readAllStandardError()).decode("utf8", "replace")
        self.outside = next((int(s[8:]) for s in stats.split()
                             if s.startswith("outside=") and s[8:].isdigit()), 0)
        self.complete(data, "")

    def cancel(self, message="処理を中止しました。"):
        self.complete(None, message)

    def complete(self, data, error):
        if self.closed:
            return
        self.closed = True
        cancel_probe(self)
        self.timer.stop()
        self.rows.close()
        if self.proc.state() != QProcess.ProcessState.NotRunning:
            self.proc.kill()
            self.proc.waitForFinished(1000)
        self.done.emit(data, error)
        self.deleteLater()
