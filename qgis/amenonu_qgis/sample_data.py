"""Synthetic first-run sample: fictional buildings for CLI-free 3D display.

The sample is generated in code instead of shipping ``sample.geojson`` in
the plugin ZIP: no archive size increase, no third-party data or licence
questions, and the original-form rendering it demonstrates does not need
the Spatial CLI.  All buildings are fictional; heights are invented for
demonstration and must not be read as real measurements.

This module is pure Python (no Qt/QGIS) so the generated data can be
unit-tested without a QGIS host.  ``plugin.py`` turns it into a memory
layer; adding the sample never overwrites an existing project or layer.
"""

LAYER_NAME = "Amenonuサンプル建物（架空）"
HEIGHT_FIELD = "height_m"
NAME_FIELD = "name"
# Around Tokyo Station, matching the existing sample.geojson area so the
# first-run view lands somewhere recognisable.  Buildings are fictional.
CENTER = (139.767125, 35.681236)


def sample_buildings():
    """Return fictional buildings as dicts with a closed lon/lat ring.

    Deterministic: the same list on every call, so tests and screenshots
    are stable.  Heights vary so the 3D extrusion is visible at a glance.
    """
    lon0, lat0 = CENTER
    buildings = []
    # 6 x 4 blocks; footprint and height follow a fixed pattern.
    for row in range(4):
        for col in range(6):
            index = row * 6 + col
            cx = lon0 + (col - 2.5) * 0.0016
            cy = lat0 + (row - 1.5) * 0.0012
            half_w = 0.00045 + (index % 3) * 0.00012
            half_h = 0.00032 + (index % 2) * 0.00010
            height = 9.0 + ((index * 37) % 52)
            ring = [
                (cx - half_w, cy - half_h),
                (cx + half_w, cy - half_h),
                (cx + half_w, cy + half_h),
                (cx - half_w, cy + half_h),
                (cx - half_w, cy - half_h),
            ]
            buildings.append({
                "name": f"サンプル建物{index + 1}（架空）",
                HEIGHT_FIELD: height,
                "ring": ring,
            })
    return buildings


def sample_extent():
    """(min_lon, min_lat, max_lon, max_lat) covering every sample building."""
    points = [point for building in sample_buildings() for point in building["ring"]]
    return (min(p[0] for p in points), min(p[1] for p in points),
            max(p[0] for p in points), max(p[1] for p in points))
