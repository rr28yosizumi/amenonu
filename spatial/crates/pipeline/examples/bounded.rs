use amenonu_spatial_core::{Aggregation, Dataset, Grid, Point};
use amenonu_spatial_pipeline::{Cancellation, GridJson, Options, Rows, run};
use std::{io, time::Instant};
fn main() {
    let args: Vec<_> = std::env::args().collect();
    let mut h = Dataset::read(include_bytes!("../../../examples/square.json").as_slice()).unwrap();
    h.time = None;
    h.metric.aggregation = Aggregation::Count;
    h.grid = match args[1].as_str() {
        "square" => Grid::Square {
            center: [139.767125, 35.681236],
            size: 100.,
            rings: 160,
        },
        "jis-mesh" => Grid::JisMesh { size: 250 },
        "h3" => Grid::H3 { resolution: 10 },
        _ => panic!("square | jis-mesh | h3"),
    };
    let opts = Options {
        threads: args[2].parse().unwrap(),
        memory_mib: args[3].parse().unwrap(),
        ..Options::default()
    };
    let mut seed = 42u64;
    let mut uniform = || {
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
        (seed >> 32) as f64 / 4294967296.0
    };
    let mut source = Rows((0..1_000_000).map(|_| {
        Ok(Point {
            lon: 139.767125 + (uniform() - 0.5) * 0.3,
            lat: 35.681236 + (uniform() - 0.5) * 0.24,
            value: None,
            time_ms: None,
        })
    }));
    let start = Instant::now();
    let mut out = GridJson::new(io::BufWriter::new(io::stdout().lock()));
    let report = run(h, &mut source, &mut out, &opts, &Cancellation::default()).unwrap();
    assert_eq!(report.stats.included, 1_000_000);
    eprintln!(
        "{} {} threads {} MiB, {} cells, {} flushes, {:.2} ms",
        args[1],
        opts.threads,
        opts.memory_mib,
        report.cells,
        report.flushes,
        start.elapsed().as_secs_f64() * 1000.
    );
}
