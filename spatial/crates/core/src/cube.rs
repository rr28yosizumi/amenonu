//! Sparse time and vertical bins over the existing horizontal grids.
use crate::{
    Aggregation, Assignment, Cell, CellKey, CellState, Dataset, Interval, MAX_SAFE, Mapper, Object,
    Point, Stats,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    io::Read,
};

pub const CUBE_VERSION: &str = "atlas-cube/1.0";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CubeConfig {
    #[serde(deserialize_with = "crate::object")]
    pub dataset: Dataset,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[serde(deserialize_with = "step_ms")]
    pub time_step_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[serde(deserialize_with = "vertical")]
    pub vertical: Option<Vertical>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Vertical {
    pub min_m: f64,
    pub max_m: f64,
    pub step_m: f64,
    pub reference: String,
}

#[derive(Clone, Copy, Debug, Default, Hash, Eq, PartialEq, Ord, PartialOrd)]
pub struct Bin {
    pub time: u32,
    pub z: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Voxel {
    pub id: String,
    #[serde(deserialize_with = "crate::integer")]
    pub time_index: u32,
    #[serde(deserialize_with = "crate::integer")]
    pub z_index: u32,
    #[serde(deserialize_with = "Option::deserialize")]
    pub value: Option<f64>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Cube {
    pub schema_version: String,
    #[serde(deserialize_with = "crate::object")]
    pub config: CubeConfig,
    #[serde(deserialize_with = "voxels")]
    pub cells: Vec<Voxel>,
}
#[derive(Clone, Copy, Debug)]
pub struct Sample {
    pub point: Point,
    pub altitude_m: Option<f64>,
}
impl From<Point> for Sample {
    fn from(point: Point) -> Self {
        Self {
            point,
            altitude_m: None,
        }
    }
}
impl Sample {
    pub fn from_json(line: &str) -> Result<Self, String> {
        serde_json::from_str(line).map_err(|e| e.to_string())
    }
}
impl<'de> Deserialize<'de> for Sample {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        struct Input {
            lon: f64,
            lat: f64,
            value: Option<f64>,
            time_ms: Option<i64>,
            altitude_m: Option<f64>,
        }
        let Object(Input {
            lon,
            lat,
            value,
            time_ms,
            altitude_m,
        }) = Object::deserialize(d)?;
        Ok(Self {
            point: Point {
                lon,
                lat,
                value,
                time_ms,
            },
            altitude_m,
        })
    }
}

// Integer millimetres avoid accumulating rounding error at decimal layer boundaries.
#[derive(Clone, Copy)]
struct Layers {
    min: i64,
    max: i64,
    step: i64,
}
fn step_ms<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<i64>, D::Error> {
    crate::integer(d).map(Some)
}
fn vertical<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Vertical>, D::Error> {
    crate::object(d).map(Some)
}
impl Layers {
    fn new(v: &Vertical) -> Result<Self, String> {
        let mm = |m: f64| -> Result<i64, String> {
            let n = (m * 1000.).round();
            if !m.is_finite() || m.abs() > 1e9 || n / 1000. != m {
                return Err("vertical bounds and step must be metres with millimetre precision within +/-1e9".into());
            }
            Ok(n as i64)
        };
        let l = Self {
            min: mm(v.min_m)?,
            max: mm(v.max_m)?,
            step: mm(v.step_m)?,
        };
        if l.max <= l.min || l.step <= 0 || v.reference.trim().is_empty() {
            return Err("invalid vertical range, step or reference".into());
        }
        count(l.max - l.min, l.step)?;
        Ok(l)
    }
    fn index(self, m: f64) -> Option<u32> {
        if m < self.min as f64 / 1000. || m >= self.max as f64 / 1000. {
            return None;
        }
        let mut mm = (m * 1000.).round() as i64;
        if (mm as f64) / 1000. > m {
            mm -= 1
        }
        Some(((mm - self.min) / self.step) as u32)
    }
}
fn count(span: i64, step: i64) -> Result<u32, String> {
    if step <= 0 || step > MAX_SAFE as i64 {
        return Err("step must be a positive safe integer".into());
    }
    u32::try_from(1 + (span - 1) / step).map_err(|_| "too many bins".into())
}
impl CubeConfig {
    pub fn read(reader: impl Read) -> Result<Self, String> {
        let Object(config): Object<Self> =
            serde_json::from_reader(reader).map_err(|e| e.to_string())?;
        config.dimensions()?;
        Ok(config)
    }
    pub fn dimensions(&self) -> Result<(u32, u32), String> {
        Mapper::new(&self.dataset)?;
        if self.time_step_ms.is_none() && self.vertical.is_none() {
            return Err("cube requires timeStepMs or vertical".into());
        }
        let t = if let Some(step) = self.time_step_ms {
            let w = self
                .dataset
                .time
                .ok_or("timeStepMs requires dataset.time")?;
            count(w.end_ms - w.start_ms, step)?
        } else {
            1
        };
        let z = if let Some(v) = &self.vertical {
            let l = Layers::new(v)?;
            count(l.max - l.min, l.step)?
        } else {
            1
        };
        Ok((t, z))
    }
    pub fn bounds(&self, bin: Bin) -> Result<(Option<Interval>, Option<[f64; 2]>), String> {
        let (t, z) = self.dimensions()?;
        if bin.time >= t || bin.z >= z {
            return Err("slice index out of range".into());
        }
        let mut time = self.dataset.time;
        if let (Some(w), Some(step)) = (&mut time, self.time_step_ms) {
            w.start_ms += i64::from(bin.time) * step;
            w.end_ms = w.end_ms.min(w.start_ms + step);
        }
        let bounds = if let Some(v) = &self.vertical {
            let l = Layers::new(v)?;
            let low = l.min + i64::from(bin.z) * l.step;
            Some([low as f64 / 1000., (low + l.step).min(l.max) as f64 / 1000.])
        } else {
            None
        };
        Ok((time, bounds))
    }
}
#[derive(Clone, Copy)]
pub struct CubeMapper {
    base: Mapper,
    time: Option<(i64, i64)>,
    layers: Option<Layers>,
}
impl CubeMapper {
    pub fn new(c: &CubeConfig) -> Result<Self, String> {
        c.dimensions()?;
        Ok(Self {
            base: Mapper::new(&c.dataset)?,
            time: c
                .dataset
                .time
                .zip(c.time_step_ms)
                .map(|(w, s)| (w.start_ms, s)),
            layers: c.vertical.as_ref().map(Layers::new).transpose()?,
        })
    }
    pub fn assign(self, s: Sample) -> Result<(Assignment, Bin), String> {
        let a = self.base.assign(s.point)?;
        let mut bin = Bin::default();
        if let Some(l) = self.layers {
            let m = s
                .altitude_m
                .filter(|m| m.is_finite())
                .ok_or("finite altitudeM required for vertical bins")?;
            if !matches!(a, Assignment::OutOfTime) {
                let Some(z) = l.index(m) else {
                    return Ok((Assignment::Outside, bin));
                };
                bin.z = z;
            }
        }
        if let (Assignment::Included(..), Some((start, step))) = (a, self.time) {
            bin.time = ((s.point.time_ms.ok_or("timeMs required")? - start) / step) as u32;
        }
        Ok((a, bin))
    }
}

pub struct CubeAggregator {
    config: CubeConfig,
    mapper: CubeMapper,
    stats: Stats,
    states: HashMap<(Bin, CellKey), CellState>,
    limit: Option<usize>,
}
impl CubeAggregator {
    pub fn new(config: CubeConfig, limit: Option<usize>) -> Result<Self, String> {
        if limit == Some(0) {
            return Err("invalid cell limit".into());
        }
        Ok(Self {
            mapper: CubeMapper::new(&config)?,
            config,
            stats: Stats::default(),
            states: HashMap::new(),
            limit,
        })
    }
    pub fn stats(&self) -> Stats {
        self.stats
    }
    pub fn push(&mut self, s: Sample) -> Result<(), String> {
        let (a, bin) = self.mapper.assign(s)?;
        if let Assignment::Included(key, value) = a {
            if self.limit == Some(self.states.len()) && !self.states.contains_key(&(bin, key)) {
                return Err("cell limit exceeded".into());
            }
            self.states
                .entry((bin, key))
                .or_default()
                .add(self.config.dataset.metric.aggregation, value);
        }
        self.stats.record(a);
        Ok(())
    }
    pub fn finish(self) -> Result<Cube, String> {
        let mut cells = Vec::with_capacity(self.states.len());
        for ((bin, key), state) in self.states {
            cells.push(Voxel {
                id: key.id(),
                time_index: bin.time,
                z_index: bin.z,
                value: state.checked(self.config.dataset.metric.aggregation)?,
            });
        }
        cells.sort_unstable_by(|a, b| {
            (a.time_index, a.z_index, &a.id).cmp(&(b.time_index, b.z_index, &b.id))
        });
        Ok(Cube {
            schema_version: CUBE_VERSION.into(),
            config: self.config,
            cells,
        })
    }
}
fn voxels<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<Voxel>, D::Error> {
    Vec::<Object<Voxel>>::deserialize(d).map(|v| v.into_iter().map(|o| o.0).collect())
}
impl Cube {
    /// Horizontal footprints and physical extrusion bounds for a single time frame.
    pub fn frame(&self, time: u32) -> Result<serde_json::Value, String> {
        let (interval, _) = self.config.bounds(Bin { time, z: 0 })?;
        let vertical = self
            .config
            .vertical
            .as_ref()
            .ok_or("frame requires vertical bins")?;
        let mut features = Vec::new();
        for c in self.cells.iter().filter(|c| c.time_index == time) {
            let (_, extent) = self.config.bounds(Bin { time, z: c.z_index })?;
            let [base, top] = extent.ok_or("missing height interval")?;
            features.push(serde_json::json!({
            "type":"Feature","id":format!("{}:{}:{}",time,c.z_index,c.id),
            "geometry":self.config.dataset.grid.outline(&c.id)?.geojson(),
            "properties":{"cellId":c.id,"value":c.value,"timeIndex":time,"zIndex":c.z_index,
            "baseM":base,"topM":top,"reference":vertical.reference}
            }));
        }
        Ok(
            serde_json::json!({"type":"FeatureCollection","features":features,"atlas:time":interval,"atlas:metric":self.config.dataset.metric}),
        )
    }
    pub fn frame_json(json: &str, time: u32) -> Result<String, String> {
        let frame = Self::read(json.as_bytes())?.frame(time)?;
        serde_json::to_string(&frame).map_err(|e| e.to_string())
    }
    pub fn read(reader: impl Read) -> Result<Self, String> {
        let Object(c): Object<Self> = serde_json::from_reader(reader).map_err(|e| e.to_string())?;
        c.validate()?;
        Ok(c)
    }
    pub fn validate(&self) -> Result<(), String> {
        if self.schema_version != CUBE_VERSION {
            return Err("invalid cube schemaVersion".into());
        }
        let (t, z) = self.config.dimensions()?;
        let h = &self.config.dataset;
        let mut seen = HashSet::new();
        for c in &self.cells {
            if c.time_index >= t
                || c.z_index >= z
                || !h.grid.accepts(&c.id)
                || !seen.insert((c.time_index, c.z_index, &c.id))
                || c.value.is_some_and(|v| {
                    !v.is_finite()
                        || v.abs() > MAX_SAFE
                        || (h.metric.aggregation == Aggregation::Count
                            && (v < 0. || v.fract() != 0.))
                })
            {
                return Err(format!("invalid or duplicate voxel {}", c.id));
            }
        }
        Ok(())
    }
    /// Project a single time/height layer to a regular Grid 1.0 document.
    pub fn slice(&self, bin: Bin) -> Result<Dataset, String> {
        let mut grid = self.config.dataset.clone();
        grid.time = self.config.bounds(bin)?.0;
        grid.cells = self
            .cells
            .iter()
            .filter(|c| c.time_index == bin.time && c.z_index == bin.z)
            .map(|c| Cell {
                id: c.id.clone(),
                value: c.value,
            })
            .collect();
        grid.validate()?;
        Ok(grid)
    }
    pub fn slice_json(json: &str, time: u32, z: u32) -> Result<String, String> {
        let grid = Self::read(json.as_bytes())?.slice(Bin { time, z })?;
        serde_json::to_string(&grid).map_err(|e| e.to_string())
    }
}
