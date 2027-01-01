"""Verify camera footprint, limits, LRU and independent previews without QGIS."""
import json
import sys
import unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from amenonu_qgis.stream import window, WindowCache


class StreamTest(unittest.TestCase):
    def test_pan_and_zoom(self):
        view = dict(center=[0,0], zoom=12)
        west = window(view, "0/-2/0")
        self.assertEqual(west["center"][0], -360/4096)
        self.assertEqual(window(view, "1/-4/0")["center"], west["center"])
        self.assertGreater(window(view, "1/0/-4")["center"][1], 0)
        self.assertEqual(window(view, "4/0/0")["zoom"], 16)

    def test_limits(self):
        for address in ("0/1/2/3","-1/1/0","0/33/0","4/513/0","1/0/1.2","5/1/2","0/0/2?"):
            with self.assertRaises(ValueError):
                window(dict(center=[139,35],zoom=13), address)
        for view in (dict(center=[139,35],zoom=22),dict(center=[180,85],zoom=6)):
            with self.assertRaises(ValueError):
                window(view,"1/1/1")

    def test_budget(self):
        cache = WindowCache(125,2)
        p = dict(tiles=[dict(one=1)])
        for key in ("a","b"):
            cache.add(key,p)
        self.assertEqual(json.loads(cache.get("a")[0]),dict(address="a"))
        self.assertEqual(json.loads(cache.get("a")[1]),dict(one=1))
        cache.add("c",p)
        self.assertIsNone(cache.get("b"))
        cache.add("d",dict(tiles=[dict(data="0"*80)]))
        self.assertEqual(list(cache.entries),["d"])
        self.assertLessEqual(cache.size,125)
        with self.assertRaises(ValueError):
            cache.add("e",dict(tiles=[dict(data="0"*150)]))


if __name__ == "__main__":
    unittest.main()
