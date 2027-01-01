"""Authenticated same-origin viewer on an ephemeral IPv4 loopback port."""
import json
import secrets

from qgis.PyQt.QtCore import QTimer
from qgis.PyQt.QtNetwork import QHostAddress, QTcpServer

from .core import viewer_html
from .stream import WindowCache, window


class Bridge(QTcpServer):
    def __init__(self, parent):
        super().__init__(parent)
        # The public HTML contains neither the capability nor the data.
        self.page = viewer_html({"live": True}).replace(
            "connect-src blob:", "connect-src 'self' blob:", 1).encode()
        self.key = secrets.token_urlsafe(32)
        self.peers = set()
        self.revision = self.scene = 0
        self.ground = None
        self.ground_id = 0
        self.windows = WindowCache()
        self.jobs = {}
        self.layers = {}
        self.history = {}
        self.state = {}
        self.newConnection.connect(self.accept)
        if not self.listen(QHostAddress("127.0.0.1"), 0):
            raise OSError(self.errorString())
        self.host = "127.0.0.1:" + str(self.serverPort())
        self.url = "http://" + self.host + "/#" + self.key

    def publish(self, state, layers=None):
        if layers is not None:
            self.history[str(self.scene)] = self.layers
            if len(self.history) > 6:
                del self.history[next(iter(self.history))]
            self.layers = {layer["key"]:layer for layer in layers}
            self.scene += 1
        self.state = state
        self.revision += 1

    def changes(self, scene):
        # Grid configuration and style are fixed for the session. Only send
        # patches against a retained snapshot with the same ordered layers.
        base = self.history.get(scene)
        if not base or base.keys() != self.layers.keys():
            return {"layers": list(self.layers.values())}
        patches = []
        for i, layer in self.layers.items():
            old = base[i]
            if old is layer:
                continue
            if "config" in layer["dataset"]:
                # The same horizontal ID can occur at many times and levels.
                return {"layers": list(self.layers.values())}
            before = {c["id"]: c for c in old["dataset"]["cells"]}
            after = {c["id"]: c for c in layer["dataset"]["cells"]}
            patches.append(dict(key=i, version=layer["version"], rows=layer["rows"],
                                outside=layer["outside"], removed=sorted(before.keys()-after.keys()),
                                changed=[v for k,v in after.items() if v != before.get(k)]))
        return {"patches": patches}

    def accept(self):
        while self.hasPendingConnections():
            sock = self.nextPendingConnection()
            if len(self.peers) >= 12:
                sock.abort()
                sock.deleteLater()
                continue
            self.peers.add(sock)
            sock.setReadBufferSize(16384)
            sock.disconnected.connect(lambda s=sock: self.drop(s))
            timer = QTimer(sock)
            timer.setSingleShot(True)
            timer.timeout.connect(sock.abort)
            timer.start(5000)
            sock.readyRead.connect(lambda s=sock: self.read(s))
            if sock.bytesAvailable():
                self.read(sock)

    def invalidate_windows(self):
        self.windows = WindowCache()
        for sock, job in list(self.jobs.items()):
            self.jobs.pop(sock, None)
            job.cancel()
            if sock in self.peers:
                self.reply(sock, "409 Conflict")

    def terrain(self, sock, address):
        from .ground import Ground
        live = self.parent()
        if live.closed or live.ground_job or live.ground_timer.isActive():
            self.reply(sock, "409 Conflict")
            return
        view = window(self.ground["view"], address)
        cached = self.windows.get(address)
        if cached:
            self.reply(sock, "200 OK", cached[0])
            return
        if len(self.jobs) >= 2:
            self.reply(sock, "429 Too Many Requests")
            return
        generation = self.ground_id
        job = self.jobs[sock] = Ground(self, live.canvas, view, live.options)

        def ready(payload, error):
            if self.jobs.pop(sock, None) is not job or sock not in self.peers:
                return
            if generation != self.ground_id or error or not payload:
                self.reply(sock, "409 Conflict" if not error else "422 Unprocessable Content")
                return
            try:
                parts = self.windows.add(address, payload)
                self.reply(sock, "200 OK", parts[0])
            except (KeyError, ValueError):
                self.reply(sock, "422 Unprocessable Content")

        job.done.connect(ready)
        job.start()

    def drop(self, sock):
        self.peers.discard(sock)
        job = self.jobs.pop(sock, None)
        if job:
            job.cancel()
        sock.deleteLater()

    def read(self, sock):
        if sock not in self.peers or sock.property("answered"):
            return
        data = bytes(sock.peek(16384))
        if b"\r\n\r\n" not in data:
            if len(data) >= 16384:
                sock.abort()
            return
        sock.setProperty("answered", True)
        sock.readAll()
        try:
            first, *lines = data.split(b"\r\n\r\n", 1)[0].decode("ascii").split("\r\n")
            method, route, version = first.split()
            headers = {}
            for line in lines:
                name, value = line.split(":", 1)
                name = name.lower()
                if name in headers:
                    raise ValueError()
                headers[name] = value.strip()
            if (method not in ("GET", "POST") or version != "HTTP/1.1" or headers.get("host") != self.host
                    or headers.get("origin", "http://" + self.host) != "http://" + self.host):
                raise ValueError()
            authorized = secrets.compare_digest(headers.get("authorization", ""), "Bearer " + self.key)
            if method == "POST":
                if (route != "/selection" or not authorized or "x-cell" not in headers or
                        headers.get("origin") != "http://" + self.host or
                        headers.get("content-length") != "0" or "transfer-encoding" in headers):
                    raise ValueError()
                accepted = self.parent().pick(int(headers.get("x-layer", "")),
                                              int(headers.get("x-version", "")),
                                              headers.get("x-cell", ""))
                self.reply(sock, "204 No Content" if accepted else "409 Conflict")
                return
            if route == "/":
                self.reply(sock, "200 OK", self.page, "text/html")
                return
            if route == "/favicon.ico":
                self.reply(sock, "204 No Content")
                return
            if authorized and self.ground and route.startswith(f"/terrain/{self.ground_id}/"):
                self.terrain(sock, route.split("/", 3)[3])
                return
            if authorized and self.ground and route.startswith(f"/tile/{self.ground_id}/"):
                index = route.split("/", 3)[3]
                if "/" in index:
                    address, index = index.rsplit("/", 1)
                    parts = self.windows.get(address)
                    if (not parts or not index.isdecimal() or len(index) > 2 or
                            int(index) + 1 >= len(parts)):
                        raise ValueError()
                    self.reply(sock, "200 OK", parts[int(index)+1])
                    return
                tiles = self.ground.get("tiles", [])
                if not index.isdecimal() or len(index) > 2 or int(index) >= len(tiles):
                    raise ValueError()
                self.reply(sock, "200 OK", json.dumps(tiles[int(index)], allow_nan=False).encode())
                return
            if route != "/state" or not authorized:
                raise ValueError()
            if headers.get("x-revision") == str(self.revision):
                self.reply(sock, "204 No Content")
                return
            packet = dict(self.state, revision=self.revision, scene=self.scene)
            if headers.get("x-ground") != str(self.ground_id):
                preview = self.ground and {k: v for k, v in self.ground.items() if k != "tiles"}
                packet.update(ground=preview, groundId=self.ground_id)
            if headers.get("x-scene") != str(self.scene):
                packet.update(self.changes(headers.get("x-scene")))
            body = json.dumps(packet, allow_nan=False, separators=(",", ":")).encode()
            self.reply(sock, "200 OK", body)
        except ValueError:
            self.reply(sock, "403 Forbidden")

    @staticmethod
    def reply(sock, status, body=b"", kind="application/json"):
        headers = (f"HTTP/1.1 {status}\r\nContent-Type: {kind}; charset=utf-8\r\n"
                   f"Content-Length: {len(body)}\r\nCache-Control: no-store\r\n"
                   "X-Frame-Options: DENY\r\nX-Content-Type-Options: nosniff\r\n"
                   "Referrer-Policy: no-referrer\r\nConnection: close\r\n\r\n")
        sock.write(headers.encode() + body)
        sock.disconnectFromHost()

    def stop(self):
        self.close()
        self.invalidate_windows()
        for sock in list(self.peers):
            sock.abort()
        self.key = self.url = ""
        self.ground = None
        self.history.clear()
        self.layers.clear()
        self.page = b""
        self.deleteLater()
