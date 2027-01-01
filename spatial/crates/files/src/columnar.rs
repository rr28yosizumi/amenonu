use super::{Attributes, Columns, coords, field};
use amenonu_spatial_core::{Point, Sample};
use amenonu_spatial_pipeline::{PointSource, Result};
use arrow_array::{
    Array, BinaryArray, LargeBinaryArray, RecordBatch, StructArray, cast::AsArray, types::*,
};
use arrow_schema::{DataType as D, TimeUnit};
use parquet::arrow::{
    ProjectionMask,
    arrow_reader::{ParquetRecordBatchReader, ParquetRecordBatchReaderBuilder},
};
use serde_json::Value;
use std::fs::File;

enum Location {
    XY(usize, usize),
    Wkb(usize),
    Native(usize),
}
pub struct ParquetSource {
    reader: ParquetRecordBatchReader,
    batch: Option<RecordBatch>,
    index: usize,
    row: u64,
    location: Location,
    attrs: Attributes,
    altitude: Option<usize>,
    vertical: bool,
}
fn geometry(meta: &str, c: &mut Columns) -> Result<bool> {
    let m: Value = serde_json::from_str(meta)?;
    let version = m["version"].as_str().ok_or("missing GeoParquet version")?;
    if !matches!(version, "1.0.0" | "1.1.0") {
        return Err("unsupported GeoParquet version".into());
    }
    let primary = m["primary_column"]
        .as_str()
        .ok_or("missing primary_column")?;
    let name = c.geometry.get_or_insert_with(|| primary.into());
    let geom = &m["columns"][name.as_str()];
    if let Some(crs) = geom.get("crs") {
        let id = &crs["id"];
        if !(id["authority"] == "OGC" && id["code"] == "CRS84"
            || id["authority"] == "EPSG" && (id["code"] == 4326 || id["code"] == "4326"))
        {
            return Err("unsupported or unknown GeoParquet CRS".into());
        }
    }
    if !geom["geometry_types"]
        .as_array()
        .is_some_and(|a| a.iter().all(|t| t == "Point" || t == "Point Z"))
    {
        return Err("expected Point geometry_types".into());
    }
    match geom["encoding"].as_str() {
        Some("WKB") => Ok(false),
        Some("point") if version == "1.1.0" => Ok(true),
        _ => Err("unsupported GeoParquet encoding".into()),
    }
}
impl ParquetSource {
    pub fn new(file: File, c: Columns, batch_size: usize, require_geo: bool) -> Result<Self> {
        Self::with_vertical(file, c, batch_size, require_geo, false)
    }
    pub(super) fn with_vertical(
        file: File,
        mut c: Columns,
        batch_size: usize,
        require_geo: bool,
        vertical: bool,
    ) -> Result<Self> {
        let builder = ParquetRecordBatchReaderBuilder::try_new(file)?;
        let meta = builder
            .metadata()
            .file_metadata()
            .key_value_metadata()
            .into_iter()
            .flatten()
            .find(|kv| kv.key == "geo");
        let schema = builder.schema();
        let names: Vec<_> = schema.fields().iter().map(|f| f.name().as_str()).collect();
        let mut attrs = Attributes::resolve(&names, &c)?;
        let mut projection: Vec<_> = attrs.value.into_iter().chain(attrs.time).collect();
        let mut location = if let Some(kv) = meta {
            let native = geometry(kv.value.as_deref().ok_or("empty geo metadata")?, &mut c)?;
            c.validate(true)?;
            let i = field(
                &names,
                c.geometry.as_deref().ok_or("missing geometry")?,
                true,
            )?
            .ok_or("missing geometry")?;
            projection.push(i);
            if native {
                Location::Native(i)
            } else {
                Location::Wkb(i)
            }
        } else {
            if require_geo {
                return Err("missing GeoParquet geo metadata".into());
            }
            c.validate(false)?;
            let (x, y) = coords(&names, &c)?;
            projection.extend([x, y]);
            Location::XY(x, y)
        };
        // ProjectionMask preserves the original schema order.
        let altitude = if vertical {
            field(&names, "altitudeM", meta.is_none())?
        } else {
            None
        };
        projection.extend(altitude);
        projection.sort_unstable();
        projection.dedup();
        let projected = |i| projection.partition_point(|&p| p < i);
        attrs.value = attrs.value.map(projected);
        attrs.time = attrs.time.map(projected);
        let altitude = altitude.map(projected);
        match &mut location {
            Location::XY(x, y) => {
                *x = projected(*x);
                *y = projected(*y);
            }
            Location::Native(i) | Location::Wkb(i) => *i = projected(*i),
        }
        let mask = ProjectionMask::roots(builder.parquet_schema(), projection);
        let reader = builder
            .with_projection(mask)
            .with_batch_size(batch_size.clamp(1, 8192))
            .build()?;
        Ok(Self {
            reader,
            batch: None,
            index: 0,
            row: 0,
            location,
            attrs,
            altitude,
            vertical,
        })
    }
    fn point(&self, b: &RecordBatch, r: usize) -> Result<Sample> {
        let col = |i| b.column(i).as_ref();
        let (lon, lat, z) = match self.location {
            Location::XY(x, y) => (number(col(x), r)?, number(col(y), r)?, None),
            Location::Wkb(i) => {
                let a = col(i);
                if a.is_null(r) {
                    return Err("null geometry".into());
                }
                let bytes = match a.data_type() {
                    D::Binary => a
                        .as_any()
                        .downcast_ref::<BinaryArray>()
                        .ok_or("expected binary")?
                        .value(r),
                    D::LargeBinary => a
                        .as_any()
                        .downcast_ref::<LargeBinaryArray>()
                        .ok_or("expected large binary")?
                        .value(r),
                    _ => return Err("expected binary WKB".into()),
                };
                wkb(bytes)?
            }
            Location::Native(i) => {
                let s = col(i)
                    .as_any()
                    .downcast_ref::<StructArray>()
                    .ok_or("expected point struct")?;
                if s.is_null(r) {
                    return Err("null geometry".into());
                }
                let axis = |name| {
                    number(
                        s.column_by_name(name).ok_or("missing point axis")?.as_ref(),
                        r,
                    )
                };
                let z = if self.vertical && s.column_by_name("z").is_some() {
                    Some(axis("z")?)
                } else {
                    None
                };
                (axis("x")?, axis("y")?, z)
            }
        };
        let optional = |i: Option<usize>| i.map(col).filter(|a| !a.is_null(r));
        let point = Point {
            lon,
            lat,
            value: optional(self.attrs.value)
                .map(|a| number(a, r))
                .transpose()?,
            time_ms: optional(self.attrs.time)
                .map(|a| millis(a, r))
                .transpose()?,
        };
        let altitude_m = match z {
            Some(v) => Some(v),
            None => optional(self.altitude).map(|a| number(a, r)).transpose()?,
        };
        Ok(Sample { point, altitude_m })
    }
}
impl PointSource for ParquetSource {
    fn next_point(&mut self) -> Result<Option<Point>> {
        Ok(self.next_sample()?.map(|s| s.point))
    }
    fn next_sample(&mut self) -> Result<Option<Sample>> {
        while self
            .batch
            .as_ref()
            .is_none_or(|b| self.index >= b.num_rows())
        {
            self.batch = self.reader.next().transpose()?;
            self.index = 0;
            if self.batch.is_none() {
                return Ok(None);
            }
        }
        self.row += 1;
        let r = self.index;
        self.index += 1;
        self.point(self.batch.as_ref().ok_or("missing batch")?, r)
            .map(Some)
            .map_err(|e| format!("Parquet row {}: {e}", self.row).into())
    }
    fn location(&self, n: u64) -> String {
        format!("Parquet row {n}")
    }
}
fn integer(a: &dyn Array, r: usize) -> Result<i64> {
    Ok(match a.data_type() {
        D::Int8 => a.as_primitive::<Int8Type>().value(r).into(),
        D::Int16 => a.as_primitive::<Int16Type>().value(r).into(),
        D::Int32 => a.as_primitive::<Int32Type>().value(r).into(),
        D::Int64 => a.as_primitive::<Int64Type>().value(r),
        D::UInt8 => a.as_primitive::<UInt8Type>().value(r).into(),
        D::UInt16 => a.as_primitive::<UInt16Type>().value(r).into(),
        D::UInt32 => a.as_primitive::<UInt32Type>().value(r).into(),
        D::UInt64 => a.as_primitive::<UInt64Type>().value(r).try_into()?,
        _ => return Err(format!("expected integer, got {}", a.data_type()).into()),
    })
}
fn number(a: &dyn Array, r: usize) -> Result<f64> {
    if a.is_null(r) {
        return Err("null coordinate".into());
    }
    Ok(match a.data_type() {
        D::Float64 => a.as_primitive::<Float64Type>().value(r),
        D::Float32 => a.as_primitive::<Float32Type>().value(r).into(),
        _ => {
            let n = integer(a, r)?;
            if n.unsigned_abs() > 1 << 53 {
                return Err("integer exceeds exact f64 range".into());
            }
            n as f64
        }
    })
}
fn millis(a: &dyn Array, r: usize) -> Result<i64> {
    let D::Timestamp(unit, _) = a.data_type() else {
        return integer(a, r);
    };
    Ok(match unit {
        TimeUnit::Second => a
            .as_primitive::<TimestampSecondType>()
            .value(r)
            .checked_mul(1000)
            .ok_or("timestamp overflow")?,
        TimeUnit::Millisecond => a.as_primitive::<TimestampMillisecondType>().value(r),
        TimeUnit::Microsecond => a
            .as_primitive::<TimestampMicrosecondType>()
            .value(r)
            .div_euclid(1000),
        TimeUnit::Nanosecond => a
            .as_primitive::<TimestampNanosecondType>()
            .value(r)
            .div_euclid(1000000),
    })
}
fn wkb(b: &[u8]) -> Result<(f64, f64, Option<f64>)> {
    if !matches!(b.len(), 21 | 29) {
        return Err("invalid WKB Point length".into());
    }
    let little = match b[0] {
        0 => false,
        1 => true,
        _ => return Err("invalid WKB byte order".into()),
    };
    let kind = b[1..5].try_into()?;
    let kind = if little {
        u32::from_le_bytes(kind)
    } else {
        u32::from_be_bytes(kind)
    };
    if !matches!((kind, b.len()), (1, 21) | (1001, 29)) {
        return Err("expected WKB Point or Point Z".into());
    }
    let axis = |bytes: &[u8]| -> Result<f64> {
        let v = bytes.try_into()?;
        Ok(if little {
            f64::from_le_bytes(v)
        } else {
            f64::from_be_bytes(v)
        })
    };
    Ok((
        axis(&b[5..13])?,
        axis(&b[13..21])?,
        if kind == 1001 {
            Some(axis(&b[21..29])?)
        } else {
            None
        },
    ))
}

#[test]
fn big_endian_point_z_and_bad_wkb() {
    let mut bytes = vec![0];
    bytes.extend(1001u32.to_be_bytes());
    for n in [139.0f64, 35., 5.] {
        bytes.extend(n.to_be_bytes());
    }
    assert_eq!(wkb(&bytes).unwrap(), (139., 35., Some(5.)));
    assert!(wkb(&bytes[..21]).is_err());
    bytes[0] = 3;
    assert!(wkb(&bytes).is_err());
}
