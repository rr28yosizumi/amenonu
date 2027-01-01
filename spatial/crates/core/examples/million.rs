//! Reproducible single-thread smoke benchmark including point generation and finalization.
use amenonu_spatial_core::{Aggregation, Aggregator, Dataset, Grid, Point};
use std::time::Instant;
fn main() {
    let name = std::env::args().nth(1).expect("square | jis-mesh | h3");
    let grid = match name.as_str() {
        "square" => Grid::Square {
            center: [139.767125, 35.681236],
            size: 100.,
            rings: 160,
        },
        "jis-mesh" => Grid::JisMesh { size: 250 },
        "h3" => Grid::H3 { resolution: 10 },
        _ => panic!("square | jis-mesh | h3"),
    };
    let mut config =
        Dataset::read(include_bytes!("../../../examples/square.json").as_slice()).unwrap();
    config.grid = grid;
    config.time = None;
    config.metric.aggregation = Aggregation::Count;
    let start = Instant::now();
    let mut a = Aggregator::new(config).unwrap();
    let mut seed = 42u64;
    let mut uniform = || {
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
        (seed >> 32) as f64 / 4294967296.0
    };
    for _ in 0..1_000_000 {
        a.push(Point {
            lon: 139.767125 + (uniform() - 0.5) * 0.3,
            lat: 35.681236 + (uniform() - 0.5) * 0.24,
            value: None,
            time_ms: None,
        })
        .unwrap();
    }
    let data = a.finish().unwrap();
    let duration = start.elapsed();
    assert_eq!(
        data.cells
            .iter()
            .map(|c| c.value.unwrap() as u64)
            .sum::<u64>(),
        1_000_000
    );
    println!(
        "{name}: {} cells, {:.2} ms",
        data.cells.len(),
        duration.as_secs_f64() * 1000.
    );
}
