"""Time and vertical axes shared by the Qt dock, CLI and viewer."""
from datetime import datetime, timezone, timedelta
import math

from .core import config

MAX_BINS = 65536


def instant(value):
    """UTC epoch milliseconds, including native QDateTime and ISO 8601."""
    if hasattr(value, "toMSecsSinceEpoch"):
        if not value.isValid():
            raise ValueError("日時が無効です。")
        return value.toMSecsSinceEpoch()
    if isinstance(value, str):
        value = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
        if value.tzinfo is None:
            value = value.replace(tzinfo=timezone.utc)
        delta = value.astimezone(timezone.utc) - datetime(1970, 1, 1, tzinfo=timezone.utc)
        return delta // timedelta(milliseconds=1)
    if type(value) in (int, float) and int(value) == value and abs(value) <= 8640000000000000:
        return int(value)
    raise ValueError("日時、ISO 8601またはUnixミリ秒を指定してください。")


def cube_config(plan):
    axes = plan["axes"]
    if (not isinstance(axes, dict) or not axes or set(axes) - {"time", "z"}
            or plan["method"] == "original"):
        raise ValueError("時空間集計にはポイントの格子集計を指定してください。")
    dataset = config(10, plan["method"], plan["grid"])
    result = dict(dataset=dataset)
    for axis, spec in axes.items():
        if (not isinstance(spec, dict) or set(spec) != {"field", "start", "end", "step"}
                or not isinstance(spec["field"], str) or not spec["field"]
                or any(type(spec[k]) is not int for k in ("start","end","step"))):
            raise ValueError("時刻列・高度列と範囲を確認してください。")
        lo, hi, step = spec["start"], spec["end"], spec["step"]
        if (lo >= hi or step <= 0 or (hi-lo-1)//step >= MAX_BINS):
            raise ValueError("開始は終了未満、間隔は正数、各軸は65,536区間以内にしてください。")
        if axis == "time":
            if not 1000 <= step <= 86400000 or step % 1000 or not -62135596800000 <= lo < hi <= 253402300799999:
                raise ValueError("日時と時間幅（1〜86,400秒）を確認してください。")
            dataset["time"] = dict(startMs=lo, endMs=hi)
            result["timeStepMs"] = step
        else:
            if not -100000 <= lo < hi <= 100000 or step > 100000:
                raise ValueError("高度範囲は±100,000 m以内にしてください。")
            result["vertical"] = dict(minM=lo, maxM=hi, stepM=step, reference="ground")
    return result


def validate_axes(plans):
    shared = {}
    for p in plans:
        if "axes" not in p:
            continue
        cube_config(p)
        for axis, spec in p["axes"].items():
            bounds = (spec["start"], spec["end"], spec["step"])
            if shared.setdefault(axis, bounds) != bounds:
                raise ValueError("複数分析の時間軸・高度軸はそれぞれ範囲と間隔を揃えてください。")


def dimensions(feature, axes):
    values = {}
    if "time" in axes:
        values["timeMs"] = instant(feature[axes["time"]["field"]])
    if "z" in axes:
        name = axes["z"]["field"]
        altitude = float(feature.geometry().constGet().z() if name == "@geometryZ" else feature[name])
        if not math.isfinite(altitude):
            raise ValueError("高度または深度が無効です。")
        values["altitudeM"] = altitude
    return values


def check_result(data, expected):
    if (data.get("schemaVersion") != "atlas-cube/1.0" or data.get("config") != expected
            or len(data["cells"]) > MAX_BINS):
        raise ValueError("SpatialのCube出力を確認してください。")
    if len({c["id"] for c in data["cells"]}) > 4096:
        raise ValueError("平面の区画が4,096を超えました。格子を粗くしてください。")
