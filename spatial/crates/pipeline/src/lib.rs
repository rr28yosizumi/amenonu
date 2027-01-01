//! Native, bounded execution. File and database adapters stay outside the core.
mod connector;
mod cube;
use cube::Key;
pub use cube::run_cube;
mod spill;
use amenonu_spatial_core::{Cell, CellState, CubeMapper, Dataset, Mapper, Sample, Stats};
pub use connector::{CellSink, GridJson, Ndjson, PointSource, Rows};
use rayon::prelude::*;
use spill::Spill;
use std::{
    collections::HashMap,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
#[derive(Clone, Debug)]
pub struct Options {
    pub threads: usize,
    pub batch_size: usize,
    pub memory_mib: usize,
    pub max_cells: Option<usize>,
    pub allow_spill: bool,
}
impl Default for Options {
    fn default() -> Self {
        Self {
            threads: std::thread::available_parallelism().map_or(1, |n| n.get().min(8)),
            batch_size: 16384,
            memory_mib: 64,
            max_cells: None,
            allow_spill: true,
        }
    }
}

#[derive(Clone, Default)]
pub struct Cancellation(Arc<AtomicBool>);
impl Cancellation {
    pub fn cancel(&self) {
        self.0.store(true, Ordering::Relaxed)
    }
    pub fn check(&self) -> Result<()> {
        if self.0.load(Ordering::Relaxed) {
            Err("cancelled".into())
        } else {
            Ok(())
        }
    }
}

#[derive(Debug)]
pub struct Report {
    pub stats: Stats,
    pub cells: usize,
    pub peak_cached_cells: usize,
    pub flushes: usize,
    pub batch_size: usize,
    pub cell_limit: usize,
}

impl Options {
    /// Budget for engine data, not a process RSS limit. Reserve for hashing,
    /// growth, temporary IDs and sorting in addition to the payload itself.
    pub fn limits(&self) -> Result<(usize, usize)> {
        if !(1..=128).contains(&self.threads)
            || !(2..=16384).contains(&self.memory_mib)
            || self.batch_size == 0
            || self.max_cells == Some(0)
        {
            return Err(
                "threads: 1..128, memory-mib: 2..16384, batch-size and max-cells must be positive"
                    .into(),
            );
        }
        let budget = (self.memory_mib - 1)
            .checked_mul(1024 * 1024)
            .ok_or("memory budget overflow")?;
        let batch = self.batch_size.min(budget / 4 / 192);
        let cells = ((budget - batch * 192) / 320).min(self.max_cells.unwrap_or(usize::MAX));
        Ok((batch, cells))
    }
}

pub fn run(
    header: Dataset,
    source: &mut dyn PointSource,
    sink: &mut dyn CellSink,
    options: &Options,
    cancel: &Cancellation,
) -> Result<Report> {
    execute(header, source, sink, options, cancel, None)
}
fn execute(
    header: Dataset,
    source: &mut dyn PointSource,
    sink: &mut dyn CellSink,
    options: &Options,
    cancel: &Cancellation,
    cube: Option<CubeMapper>,
) -> Result<Report> {
    sink.preflight()?;
    let (batch_size, cell_limit) = options.limits()?;
    cancel.check()?;
    let mapper = Mapper::new(&header)?;
    let assign = |s: Sample| match cube {
        Some(m) => m.assign(s).map(|(a, b)| (a, Some(b))),
        None => mapper.assign(s.point).map(|a| (a, None)),
    };
    let method = header.metric.aggregation;
    let pool = if options.threads > 1 {
        Some(
            rayon::ThreadPoolBuilder::new()
                .num_threads(options.threads)
                .build()?,
        )
    } else {
        None
    };
    let mut report = Report {
        stats: Stats::default(),
        cells: 0,
        peak_cached_cells: 0,
        flushes: 0,
        batch_size,
        cell_limit,
    };
    let mut cache = HashMap::<Key, CellState>::new();
    let mut spill: Option<Spill> = None;
    let mut batch = Vec::new();
    let mut assigned = Vec::new();
    let mut ordinal = 0;
    let mut eof = false;
    while !eof {
        cancel.check()?;
        batch.clear();
        for _ in 0..batch_size {
            cancel.check()?;
            let sample = if cube.is_some() {
                source.next_sample()?
            } else {
                source.next_point()?.map(Sample::from)
            };
            let Some(point) = sample else {
                eof = true;
                break;
            };
            ordinal += 1;
            batch.push((source.position(ordinal), point));
        }
        if batch.is_empty() {
            break;
        }
        // Indexed parallel iteration preserves source order, even on a skewed grid.
        if let Some(pool) = pool.as_ref().filter(|_| batch.len() >= 512) {
            pool.install(|| {
                batch
                    .par_iter()
                    .with_min_len(512)
                    .map(|(_, p)| assign(*p))
                    .collect_into_vec(&mut assigned)
            });
        } else {
            assigned.extend(batch.iter().map(|(_, p)| assign(*p)));
        }
        for ((row, _), assignment) in batch.drain(..).zip(assigned.drain(..)) {
            cancel.check()?;
            let (assignment, bin) =
                assignment.map_err(|e| format!("{}: {e}", source.location(row)))?;
            let Some((space, value)) = report.stats.record(assignment) else {
                continue;
            };
            let key = Key(space, bin);
            if let Some(state) = cache.get_mut(&key) {
                state.add(method, value);
                continue;
            }
            if cache.len() == cell_limit {
                if !options.allow_spill {
                    return Err(
                        format!("cell limit {cell_limit} reached with spill disabled").into(),
                    );
                }
                if spill.is_none() {
                    spill = Some(Spill::new(method, header.grid, cube.is_some())?)
                }
                if let Some(db) = &mut spill {
                    db.flush(&mut cache)?;
                    report.flushes += 1;
                }
            }
            let mut state = if let Some(db) = &mut spill {
                db.load(key)?
            } else {
                CellState::default()
            };
            state.add(method, value);
            cache.insert(key, state);
            report.peak_cached_cells = report.peak_cached_cells.max(cache.len());
        }
    }
    drop(batch);
    drop(assigned);
    cancel.check()?;
    // Complete validation before publishing the first byte to a non-transactional sink.
    let mut sorted = Vec::new();
    if let Some(db) = &mut spill {
        db.flush(&mut cache)?;
        report.flushes += 1;
        db.scan(method, true, |_| cancel.check())?;
    } else {
        sorted.reserve(cache.len());
        for (key, state) in cache {
            cancel.check()?;
            sorted.push(Cell {
                id: key.id(),
                value: state.checked(method)?,
            });
        }
        if let Some(pool) = pool {
            pool.install(|| sorted.par_sort_unstable_by(|a, b| a.id.cmp(&b.id)))
        } else {
            sorted.sort_unstable_by(|a, b| a.id.cmp(&b.id))
        }
    }
    cancel.check()?;
    let write = || -> Result<()> {
        sink.begin(&header)?;
        let mut emit = |cell: Cell| -> Result<()> {
            cancel.check()?;
            sink.cell(&cell)?;
            report.cells += 1;
            Ok(())
        };
        if let Some(db) = spill {
            db.scan(method, false, &mut emit)?
        } else {
            for cell in sorted {
                emit(cell)?
            }
        }
        cancel.check()?;
        sink.commit()
    };
    if let Err(e) = write() {
        sink.abort();
        return Err(e);
    }
    Ok(report)
}
