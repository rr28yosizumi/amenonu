"""One persistent Spatial process per visible analysis. No QGIS objects cross threads."""
from collections import deque
import json
from pathlib import Path
from time import monotonic

from qgis.PyQt.QtCore import QObject, QProcess, QTimer


class Index(QObject):
    def __init__(self, live, key, header):
        super().__init__(live)
        self.live = live
        self.key = key
        self.header = header
        self.cells = {}
        self.callbacks = deque()
        self.closed = False
        self.rows = None
        self.proc = QProcess(self)
        self.timer = QTimer(self)
        self.timer.setInterval(1)
        self.timer.timeout.connect(self.pump)
        self.proc.readyReadStandardOutput.connect(self.receive)
        self.proc.finished.connect(self.failed)
        self.proc.errorOccurred.connect(self.failed)
        path = Path(live.directory.name) / f"{key}.json"
        path.write_text(json.dumps(header), encoding="utf8")
        self.proc.start(live.exe, ["live", str(path)])

    def update(self, rows, ids):
        self.rows = rows
        self.incremental = ids is not None
        self.read = 0
        if ids:
            # Remove all prior contributions first, including deleted and filtered IDs.
            self.send(b"".join(b"[%d,null]\n" % fid for fid in ids))
        self.timer.start()

    def send(self, data, callback=None):
        if callback:
            self.callbacks.append(callback)
        if self.proc.write(data) != len(data):
            raise OSError("Spatialとの通信に失敗しました。")

    def pump(self):
        if self.closed or self.proc.bytesToWrite() > 262144:
            return
        try:
            deadline = monotonic() + 0.004
            batch = bytearray()
            for _ in range(1024):
                row = next(self.rows, None)
                if row is None:
                    self.timer.stop()
                    self.rows = None
                    break
                self.read += 1
                batch.extend(row)
                if monotonic() >= deadline:
                    break
            if batch:
                self.send(batch)
            if self.rows is None:
                self.send(b"flush\n", self.flushed)
        except Exception as error:
            self.failed(message=str(error))

    def flushed(self, reply):
        for cell in reply["removed"]:
            self.cells.pop(cell, None)
        for cell in reply["changed"]:
            self.cells[cell["id"]] = cell
        self.scanned = reply["scanned"]
        self.live.finish(self, dict(self.header, cells=[self.cells[k] for k in sorted(self.cells)]),
                         reply["rows"], reply["outside"])

    def receive(self):
        try:
            while not self.closed and self.proc.canReadLine():
                reply = json.loads(bytes(self.proc.readLine()))
                self.callbacks.popleft()(reply)
        except Exception as error:
            self.failed(message=str(error))

    def failed(self, *_, message=""):
        if self.closed:
            return
        error = message or bytes(self.proc.readAllStandardError()).decode("utf8", "replace")
        if "cell limit" in error:
            error = "4,096セルを超えました。格子を粗くしてください。"
        elif not message and ("Usage:" in error or not error):
            error = "live 対応の Amenonu Spatial CLI を指定してください。"
        self.live.failed(self, error[:300])

    def cancel(self):
        if self.closed:
            return
        self.closed = True
        self.timer.stop()
        self.callbacks.clear()
        if self.rows is not None:
            self.rows.close()
        if self.proc.state() != QProcess.ProcessState.NotRunning:
            self.proc.kill()
            self.proc.waitForFinished(1000)
        self.deleteLater()
