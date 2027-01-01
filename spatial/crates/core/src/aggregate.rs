//! Incremental point aggregation. Memory grows with occupied cells.
use crate::{Aggregation, Cell, Dataset, Grid, MAX_LAT, MAX_SAFE, Object};
use h3o::{LatLng, Resolution};
use serde::Deserialize;
use std::{collections::HashMap, f64::consts::TAU};

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Point {
    pub lon: f64,
    pub lat: f64,
    pub value: Option<f64>,
    pub time_ms: Option<i64>,
}
impl Point {
    pub fn from_json(line: &str) -> Result<Self, String> {
        serde_json::from_str::<Object<Self>>(line)
            .map(|p| p.0)
            .map_err(|e| e.to_string())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CellKey {
    Square(i32, i32),
    Jis(u64, usize),
    H3(h3o::CellIndex),
}
impl CellKey {
    pub fn id(self) -> String {
        self.to_string()
    }
}
impl std::fmt::Display for CellKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match *self {
            Self::Square(x, y) => write!(f, "{x},{y}"),
            Self::Jis(id, width) => write!(f, "{id:0width$}"),
            Self::H3(id) => id.fmt(f),
        }
    }
}

#[derive(Debug, Clone, Copy)]
enum Projection {
    Square {
        lon: f64,
        north: f64,
        step: f64,
        rings: u32,
    },
    Jis(u32),
    H3(Resolution),
}
fn northing(lat: f64) -> f64 {
    lat.to_radians().tan().asinh() / TAU
}

// Stabilize half-open boundaries after inverse projection at f64 precision.
fn index(v: f64, step: f64) -> i32 {
    let near = v.round();
    if (near - v).abs() <= 1e-15 / step {
        near as i32
    } else {
        v.floor() as i32
    }
}
fn jis(lon: f64, lat: f64, d: u32) -> Option<CellKey> {
    // Roundoff tolerance matches Amenonu. Negative positions must not saturate to zero.
    let x = ((lon - 100.) * 80. * f64::from(d) + 1e-10).floor() as i32;
    let y = (lat * 120. * f64::from(d) + 1e-10).floor() as i32;
    if x < 0 || y < 0 || x as u32 >= 6400 * d || y as u32 >= 8000 * d {
        return None;
    }
    let (x, y) = (x as u32, y as u32);
    let (col, row) = (x / d, y / d);
    let mut id = u64::from(
        (row / 80 * 100 + col / 80) * 10000
            + (row % 80 / 10) * 1000
            + (col % 80 / 10) * 100
            + (row % 10) * 10
            + col % 10,
    );
    let mut step = d / 2;
    while step > 0 {
        id = id * 10 + u64::from(1 + (x / step) % 2 + 2 * ((y / step) % 2));
        step /= 2;
    }
    Some(CellKey::Jis(id, 8 + d.trailing_zeros() as usize))
}
impl Projection {
    fn new(grid: Grid) -> Result<Self, String> {
        grid.validate()?;
        Ok(match grid {
            Grid::Square {
                center: [lon, lat],
                size,
                rings,
            } => Self::Square {
                lon,
                north: northing(lat),
                step: size / (40_075_016.685_578_49 * lat.to_radians().cos()),
                rings,
            },
            Grid::JisMesh { size } => Self::Jis(1000 / u32::from(size)),
            Grid::H3 { resolution } => {
                Self::H3(Resolution::try_from(resolution).map_err(|e| e.to_string())?)
            }
        })
    }
    fn locate(self, lon: f64, lat: f64) -> Result<Option<CellKey>, String> {
        if !(-180.0..=180.0).contains(&lon) || !(-90.0..=90.0).contains(&lat) {
            return Err("expected longitude in [-180,180] and latitude in [-90,90]".into());
        }
        Ok(match self {
            Self::Square {
                lon: origin,
                north,
                step,
                rings,
            } => {
                if lat.abs() > MAX_LAT {
                    return Ok(None);
                }
                let dx = (lon - origin) / 360.;
                let x = index((dx - dx.round()) / step + 0.5, step);
                let y = index((northing(lat) - north) / step + 0.5, step);
                (x.unsigned_abs() <= rings && y.unsigned_abs() <= rings)
                    .then_some(CellKey::Square(x, y))
            }
            Self::Jis(d) => jis(lon, lat, d),
            Self::H3(res) => Some(CellKey::H3(
                LatLng::new(lat, lon)
                    .map_err(|e| e.to_string())?
                    .to_cell(res),
            )),
        })
    }
}

impl Grid {
    /// None means a valid geographic point outside this grid.
    pub fn cell_id(self, lon: f64, lat: f64) -> Result<Option<String>, String> {
        Ok(Projection::new(self)?.locate(lon, lat)?.map(CellKey::id))
    }
}

#[derive(Debug, Default, Clone, Copy, serde::Serialize, Deserialize)]
pub struct CellState {
    n: u64,
    value: f64,
    correction: f64,
}
impl CellState {
    /// Observations recorded by this state, including missing samples for COUNT.
    pub fn observations(self) -> u64 {
        self.n
    }

    // Private spill protocol shared with the native pipeline, not a wire format.
    #[doc(hidden)]
    pub fn checkpoint(self) -> [u8; 24] {
        let mut out = [0; 24];
        out[..8].copy_from_slice(&self.n.to_le_bytes());
        out[8..16].copy_from_slice(&self.value.to_le_bytes());
        out[16..].copy_from_slice(&self.correction.to_le_bytes());
        out
    }
    #[doc(hidden)]
    pub fn from_checkpoint(bytes: [u8; 24]) -> Self {
        let (n, rest) = bytes.split_first_chunk::<8>().unwrap();
        let (value, correction) = rest.split_first_chunk::<8>().unwrap();
        Self {
            n: u64::from_le_bytes(*n),
            value: f64::from_le_bytes(*value),
            correction: f64::from_le_bytes(correction.try_into().unwrap()),
        }
    }
    pub fn add(&mut self, method: Aggregation, sample: Option<f64>) {
        if method == Aggregation::Count {
            self.n += 1;
            return;
        }
        let Some(x) = sample else { return };
        match method {
            Aggregation::Sum | Aggregation::Mean => {
                // Neumaier compensated summation preserves small values across cancellations.
                let total = self.value + x;
                self.correction += if self.value.abs() >= x.abs() {
                    (self.value - total) + x
                } else {
                    (x - total) + self.value
                };
                self.value = total;
            }
            Aggregation::Min if self.n == 0 || x < self.value => self.value = x,
            Aggregation::Max if self.n == 0 || x > self.value => self.value = x,
            _ => {}
        }
        self.n += 1;
    }
    pub fn result(self, method: Aggregation) -> Option<f64> {
        if self.n == 0 {
            return None;
        }
        Some(match method {
            Aggregation::Count => self.n as f64,
            Aggregation::Mean => (self.value + self.correction) / self.n as f64,
            _ => self.value + self.correction,
        })
    }
}

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub struct Stats {
    pub included: u64,
    pub outside: u64,
    pub out_of_time: u64,
    pub missing: u64,
}

pub struct Aggregator {
    dataset: Dataset,
    mapper: Mapper,
    cells: HashMap<CellKey, CellState>,
    stats: Stats,
    limit: Option<usize>,
}
impl Aggregator {
    /// Use Grid 1.0 metadata with an empty cells array.
    pub fn new(dataset: Dataset) -> Result<Self, String> {
        Ok(Self {
            mapper: Mapper::new(&dataset)?,
            dataset,
            cells: HashMap::new(),
            stats: Stats::default(),
            limit: None,
        })
    }
    /// Stop before inserting a new cell above the configured bound.
    pub fn with_cell_limit(mut self, limit: usize) -> Result<Self, String> {
        if limit == 0 || limit < self.cells.len() {
            return Err("invalid cell limit".into());
        }
        self.limit = Some(limit);
        Ok(self)
    }
    pub fn stats(&self) -> Stats {
        self.stats
    }
    /// Invalid inputs have no side effects. Count includes null-valued points.
    pub fn push(&mut self, p: Point) -> Result<(), String> {
        let assignment = self.mapper.assign(p)?;
        if let Assignment::Included(key, _) = assignment
            && self.limit == Some(self.cells.len())
            && !self.cells.contains_key(&key)
        {
            return Err("cell limit exceeded".into());
        }
        if let Some((key, value)) = self.stats.record(assignment) {
            self.cells
                .entry(key)
                .or_default()
                .add(self.dataset.metric.aggregation, value);
        }
        Ok(())
    }
    /// Output only occupied cells, sorted by canonical string ID.
    pub fn finish(mut self) -> Result<Dataset, String> {
        let method = self.dataset.metric.aggregation;
        self.dataset.cells = self
            .cells
            .into_iter()
            .map(|(k, v)| Cell {
                id: k.id(),
                value: v.result(method),
            })
            .collect();
        self.dataset.cells.sort_unstable_by(|a, b| a.id.cmp(&b.id));
        self.dataset.validate()?;
        Ok(self.dataset)
    }
}

#[derive(Debug, Clone, Copy)]
pub enum Assignment {
    Included(CellKey, Option<f64>),
    Outside,
    OutOfTime,
}

/// Immutable per-job projection shared by the serial and native parallel engines.
#[derive(Clone, Copy)]
pub struct Mapper {
    projection: Projection,
    time: Option<crate::Interval>,
}
impl Mapper {
    pub fn new(dataset: &Dataset) -> Result<Self, String> {
        if !dataset.cells.is_empty() {
            return Err("aggregation config requires empty cells".into());
        }
        dataset.validate()?;
        Ok(Self {
            projection: Projection::new(dataset.grid)?,
            time: dataset.time,
        })
    }
    pub fn assign(self, p: Point) -> Result<Assignment, String> {
        if p.value
            .is_some_and(|v| !v.is_finite() || v.abs() > MAX_SAFE)
        {
            return Err("invalid point value".into());
        }
        if p.time_ms
            .is_some_and(|v| v.unsigned_abs() > 8_640_000_000_000_000)
        {
            return Err("invalid timeMs".into());
        }
        let key = self.projection.locate(p.lon, p.lat)?;
        if let Some(t) = self.time {
            let ms = p.time_ms.ok_or("timeMs required for a time window")?;
            if !(t.start_ms..t.end_ms).contains(&ms) {
                return Ok(Assignment::OutOfTime);
            }
        }

        Ok(match key {
            Some(k) => Assignment::Included(k, p.value),
            None => Assignment::Outside,
        })
    }
}
impl Stats {
    pub fn record(&mut self, assignment: Assignment) -> Option<(CellKey, Option<f64>)> {
        match assignment {
            Assignment::Included(k, v) => {
                self.included += 1;
                self.missing += u64::from(v.is_none());
                return Some((k, v));
            }
            Assignment::Outside => self.outside += 1,
            Assignment::OutOfTime => self.out_of_time += 1,
        }
        None
    }
}
impl CellState {
    pub fn checked(self, method: Aggregation) -> Result<Option<f64>, String> {
        let n = self.result(method);
        if n.is_some_and(|x| !x.is_finite() || x.abs() > MAX_SAFE) {
            return Err("aggregate outside Grid 1.0 numeric range".into());
        }
        Ok(n)
    }
}
