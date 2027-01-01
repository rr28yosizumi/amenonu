//! Amenonu Spatial's versioned, single-metric grid exchange format.
use h3o::CellIndex;
use serde::{Deserialize, Deserializer, Serialize, de::Error as _};
use std::{collections::HashSet, io::Read, str::FromStr};

pub const VERSION: &str = "1.0";
const MAX_SAFE: f64 = 9_007_199_254_740_991.0;
const MAX_LAT: f64 = 85.05112878;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Dataset {
    pub schema_version: String,
    pub crs: String,
    pub grid: Grid,
    #[serde(deserialize_with = "object")]
    pub metric: Metric,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present_time"
    )]
    pub time: Option<Interval>,
    #[serde(deserialize_with = "cells")]
    pub cells: Vec<Cell>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "kebab-case", deny_unknown_fields)]
pub enum Grid {
    Square {
        center: [f64; 2],
        size: f64,
        #[serde(deserialize_with = "integer")]
        rings: u32,
    },
    JisMesh {
        #[serde(deserialize_with = "integer")]
        size: u16,
    },
    H3 {
        #[serde(deserialize_with = "integer")]
        resolution: u8,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Metric {
    pub name: String,
    pub unit: String,
    pub aggregation: Aggregation,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Aggregation {
    Count,
    Sum,
    Mean,
    Min,
    Max,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Interval {
    #[serde(deserialize_with = "integer")]
    pub start_ms: i64,
    #[serde(deserialize_with = "integer")]
    pub end_ms: i64,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Cell {
    pub id: String,
    // A missing field is an error; an explicit null means no observation.
    #[serde(deserialize_with = "Option::deserialize")]
    pub value: Option<f64>,
}

// Serde also accepts positional arrays for named structs by default.
// Restrict the wire format to JSON objects without building a second JSON tree.
struct Object<T>(T);

impl<'de, T: Deserialize<'de>> Deserialize<'de> for Object<T> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct MapVisitor<T>(std::marker::PhantomData<T>);
        impl<'de, T: Deserialize<'de>> serde::de::Visitor<'de> for MapVisitor<T> {
            type Value = Object<T>;
            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("a JSON object")
            }
            fn visit_map<A: serde::de::MapAccess<'de>>(
                self,
                map: A,
            ) -> Result<Self::Value, A::Error> {
                T::deserialize(serde::de::value::MapAccessDeserializer::new(map)).map(Object)
            }
        }
        d.deserialize_map(MapVisitor(std::marker::PhantomData))
    }
}

fn object<'de, D: Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<T, D::Error> {
    Object::deserialize(d).map(|obj| obj.0)
}
fn cells<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<Cell>, D::Error> {
    Vec::<Object<Cell>>::deserialize(d).map(|rows| rows.into_iter().map(|row| row.0).collect())
}

fn present_time<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Interval>, D::Error> {
    object(d).map(Some)
}

// JSON Schema also accepts integral numbers written with a fractional part.
fn integer<'de, D: Deserializer<'de>, T: TryFrom<i64>>(d: D) -> Result<T, D::Error> {
    let n = f64::deserialize(d)?;
    if n.fract() != 0. || n.abs() > MAX_SAFE {
        return Err(D::Error::custom("expected a safe integer"));
    }
    T::try_from(n as i64).map_err(|_| D::Error::custom("integer out of range"))
}

impl Grid {
    fn validate(self) -> Result<(), String> {
        match self {
            Self::Square {
                center: [lon, lat],
                size,
                rings,
            } => {
                if !(-180.0..=180.0).contains(&lon)
                    || !(-MAX_LAT..=MAX_LAT).contains(&lat)
                    || !(1.0..=100_000.0).contains(&size)
                {
                    return Err("grid: invalid center or size".into());
                }
                let step = size / (40_075_016.685_578_49 * lat.to_radians().cos());
                let half = step * (f64::from(rings) + 0.5);
                let north = (std::f64::consts::PI * (1. - 2. * half))
                    .sinh()
                    .atan()
                    .to_degrees();
                if half >= 0.25 || lat.abs() > north {
                    return Err("grid: extent outside Web Mercator profile".into());
                }
            }
            Self::H3 { resolution } if resolution > 15 => {
                return Err("grid.resolution must be 0..15".into());
            }
            Self::JisMesh { size } if !matches!(size, 250 | 500 | 1000) => {
                return Err("grid.size must be 250, 500 or 1000".into());
            }
            _ => {}
        }
        Ok(())
    }

    fn accepts(self, id: &str) -> bool {
        match self {
            Self::Square { rings, .. } => {
                let valid = |v: &str| {
                    v.parse::<i32>()
                        .is_ok_and(|n| n.unsigned_abs() <= rings && n.to_string() == v)
                };
                id.split_once(',')
                    .is_some_and(|(x, y)| valid(x) && valid(y))
            }
            Self::JisMesh { size } => {
                let len = match size {
                    1000 => 8,
                    500 => 9,
                    250 => 10,
                    _ => return false,
                };
                let b = id.as_bytes();
                b.len() == len
                    && b.iter().all(u8::is_ascii_digit)
                    && b[4] <= b'7'
                    && b[5] <= b'7'
                    && b[8..].iter().all(|v| (b'1'..=b'4').contains(v))
            }
            Self::H3 { resolution } => {
                id.len() == 15
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
                    && CellIndex::from_str(id).is_ok_and(|c| u8::from(c.resolution()) == resolution)
            }
        }
    }
}

impl Dataset {
    /// Decode a single JSON document, then check cross-field invariants.
    pub fn read(reader: impl Read) -> Result<Self, String> {
        let Object(data): Object<Self> =
            serde_json::from_reader(reader).map_err(|e| e.to_string())?;
        data.validate()?;
        Ok(data)
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.schema_version != VERSION {
            return Err("unsupported schemaVersion (expected 1.0)".into());
        }
        if self.crs != "OGC:CRS84" {
            return Err("crs must be OGC:CRS84".into());
        }
        self.grid.validate()?;
        if self.metric.name.trim().is_empty() {
            return Err("metric.name is blank".into());
        }
        if let Some(t) = self.time
            && (t.start_ms >= t.end_ms
                || t.start_ms < -8_640_000_000_000_000
                || t.end_ms > 8_640_000_000_000_000)
        {
            return Err("time: invalid UTC interval".into());
        }
        let mut ids = HashSet::with_capacity(self.cells.len());
        for (i, cell) in self.cells.iter().enumerate() {
            if !self.grid.accepts(&cell.id) {
                return Err(format!("cells[{i}].id: invalid for grid"));
            }
            if !ids.insert(&cell.id) {
                return Err(format!("cells[{i}].id: duplicate"));
            }
            if let Some(value) = cell.value
                && (!value.is_finite()
                    || value.abs() > MAX_SAFE
                    || (self.metric.aggregation == Aggregation::Count
                        && (value < 0. || value.fract() != 0.)))
            {
                return Err(format!("cells[{i}].value: invalid for metric"));
            }
        }
        Ok(())
    }

    /// Always validate before serialization, including manually constructed datasets.
    pub fn write(&self, writer: impl std::io::Write) -> Result<(), String> {
        self.validate()?;
        serde_json::to_writer(writer, self).map_err(|e| e.to_string())
    }
}

mod aggregate;
pub use aggregate::{Aggregator, Assignment, CellKey, CellState, Mapper, Point, Stats};

mod outline;
pub use outline::Outline;

mod session;
pub use session::Session;

mod cube;
pub use cube::{
    Bin, CUBE_VERSION, Cube, CubeAggregator, CubeConfig, CubeMapper, Sample, Vertical, Voxel,
};

/// Package release and portable document formats. Independent of native features.
pub fn api_info() -> serde_json::Value {
    serde_json::json!({
        "version": env!("CARGO_PKG_VERSION"),
        "gridSchemaVersion": VERSION,
        "cubeSchemaVersion": CUBE_VERSION,
        "grids": ["square", "jis-mesh", "h3"],
        "aggregations": ["count","sum","mean","min","max"]
    })
}
