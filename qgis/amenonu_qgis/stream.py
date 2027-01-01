"""Bounded Web Mercator windows for the live terrain viewer."""
from collections import OrderedDict
import json
import math
import re


def window(view, address):
    """Quarter-board centres relative to the original QGIS footprint."""
    if not re.fullmatch(r"[0-4]/-?(?:0|[1-9]\d{0,2})/-?(?:0|[1-9]\d{0,2})", address):
        raise ValueError("terrain address")
    level, i, j = map(int, address.split("/"))
    zoom = view["zoom"] + level
    if not 2 <= zoom <= 22 or max(abs(i), abs(j)) > 32 * 2**level:
        raise ValueError("terrain range")
    lon, lat = view["center"]
    step = 2**(-zoom-1)
    x = lon/360 + step*i
    y = math.asinh(math.tan(math.radians(lat)))/(2*math.pi) - step*j
    if max(abs(x), abs(y)) + step*2.25 > 0.5:
        raise ValueError("Mercator limit")
    return dict(center=[x*360, math.degrees(math.atan(math.sinh(2*math.pi*y)))], zoom=zoom)


def encode(data):
    return json.dumps(data, allow_nan=False, separators=(",", ":")).encode()


class WindowCache:
    """One generation, measured in encoded bytes including full-resolution tiles."""
    def __init__(self, limit=32*1024*1024, count=6):
        self.limit, self.count = limit, count
        self.entries = OrderedDict()
        self.size = 0

    def get(self, key):
        if key in self.entries:
            self.entries.move_to_end(key)
            return self.entries[key][0]

    def add(self, key, payload):
        preview = {k:v for k,v in payload.items() if k != "tiles"}
        preview["address"] = key
        parts = [encode(preview)] + [encode(tile) for tile in payload["tiles"]]
        cost = sum(map(len, parts))
        if cost > self.limit:
            raise ValueError("terrain budget")
        if key in self.entries:
            self.size -= self.entries.pop(key)[1]
        while self.size + cost > self.limit or len(self.entries) >= self.count:
            self.size -= self.entries.popitem(last=False)[1][1]
        self.entries[key] = (parts, cost)
        self.size += cost
        return parts
