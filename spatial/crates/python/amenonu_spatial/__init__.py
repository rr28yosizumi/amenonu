"""Amenonu Spatial Grid 1.0 and Cube 1.0 API. Coordinates are longitude, latitude in degrees."""
import json
from . import _native

__version__ = _native.__version__
__all__ = ["api_info", "Aggregator", "aggregate", "aggregate_file", "cell_id", "validate_grid", "slice_cube", "validate_cube", "cube_frame"]


def api_info():
    """Return the release and supported portable schema versions."""
    return json.loads(_native.api_info())


def _encode(obj):
    return json.dumps(obj, allow_nan=False, separators=(",", ":"))


class Aggregator:
    """Streaming aggregator. Supply complete NDJSON records per batch."""

    def __init__(self, config, *, max_cells=None):
        self._engine = _native.Engine(_encode(config), max_cells)

    def _active(self):
        if self._engine is None:
            raise ValueError("aggregation already finished or failed")
        return self._engine

    def push(self, point):
        try:
            self._active().push_ndjson(_encode(point))
        except Exception:
            self._engine = None
            raise

    def push_batch(self, points):
        """Append a list or tuple in bounded blocks, preserving input order."""
        engine = self._active()
        try:
            if not isinstance(points, (list, tuple)):
                raise TypeError("expected a list or tuple of points")
            for start in range(0, len(points), 1024):
                engine.push_batch(_encode(points[start:start + 1024]))
        except Exception:
            self._engine = None
            raise

    def push_ndjson(self, text):
        try:
            self._active().push_ndjson(text)
        except Exception:
            self._engine = None
            raise

    def stats(self):
        return json.loads(self._active().stats())

    def finish(self):
        engine = self._active()
        self._engine = None
        return json.loads(engine.finish())


def aggregate(config, points, *, max_cells=None):
    """Accept an iterable of point dictionaries or an NDJSON string."""
    engine = Aggregator(config, max_cells=max_cells)
    if isinstance(points, str):
        engine.push_ndjson(points)
    elif isinstance(points, (list, tuple)):
        engine.push_batch(points)
    else:
        for point in points:
            engine.push(point)
    return engine.finish()


def aggregate_file(config, path, *, format=None, columns=None, threads=None, memory_mib=64):
    """Run the native parallel file pipeline and return a Grid or Cube dictionary."""
    return json.loads(_native.aggregate_file(
        _encode(config), path, format, {} if columns is None else columns,
        threads, memory_mib
    ))


def cell_id(config, lon, lat):
    """Return the containing cell ID or None outside the configured grid."""
    return _native.cell_id(_encode(config), lon, lat)


def validate_grid(grid):
    """Raise ValueError for invalid Grid 1.0 documents."""
    _native.validate_grid(_encode(grid))


def slice_cube(cube, time_index, z_index):
    """Extract one Grid 1.0 dataset using zero-based time and altitude indices."""
    return json.loads(_native.slice_cube(_encode(cube), time_index, z_index))


def validate_cube(cube):
    """Raise ValueError for invalid Amenonu Cube documents."""
    _native.validate_cube(_encode(cube))


def cube_frame(cube, time_index):
    """Return a GeoJSON frame with physical baseM and topM for each footprint."""
    return json.loads(_native.cube_frame(_encode(cube), time_index))
