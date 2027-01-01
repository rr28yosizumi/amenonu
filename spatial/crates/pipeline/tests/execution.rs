use amenonu_spatial_core::{Aggregation::*, Aggregator, Cell, Dataset, Grid, Point};
use amenonu_spatial_pipeline::{
    Cancellation, CellSink, GridJson, Ndjson, Options, PointSource, Result, Rows, run,
};

fn header() -> Dataset {
    let mut h = Dataset::read(include_bytes!("../../../examples/square.json").as_slice()).unwrap();
    h.time = None;
    h
}
fn sample(i: usize) -> Point {
    Point {
        lon: 139.767125 + (i % 3) as f64 * 0.0011 - 0.0011,
        lat: 35.681236,
        value: [
            Some(9e15),
            Some(0.25),
            Some(-9e15),
            None,
            Some(-0.125),
            Some(0.0),
        ][(i / 3) % 6],
        time_ms: None,
    }
}
fn options(threads: usize, limit: usize) -> Options {
    Options {
        threads,
        batch_size: 1024,
        max_cells: Some(limit),
        ..Default::default()
    }
}
#[test]
fn parallel_spill_matches_serial_in_source_order() -> Result<()> {
    for grid in [
        header().grid,
        Grid::H3 { resolution: 11 },
        Grid::JisMesh { size: 250 },
    ] {
        for method in [Count, Sum, Mean, Min, Max] {
            let mut h = header();
            h.grid = grid;
            h.metric.aggregation = method;
            let mut serial = Aggregator::new(h.clone())?;
            let points = (0..1080)
                .map(|i| {
                    let mut p = sample(i);
                    if matches!(grid, Grid::JisMesh { .. }) {
                        p.lon += 0.01 * (i % 3) as f64
                    }
                    p
                })
                .collect::<Vec<_>>();
            for p in &points {
                serial.push(*p)?
            }
            let stats = serial.stats();
            let expected = serial.finish()?;
            for (threads, limit) in [(1, 100), (4, 100), (3, 1), (2, 2)] {
                let mut output = vec![];
                let mut source = Rows(points.iter().copied().map(Ok));
                let rpt = run(
                    h.clone(),
                    &mut source,
                    &mut GridJson::new(&mut output),
                    &options(threads, limit),
                    &Cancellation::default(),
                )?;
                assert_eq!(stats, rpt.stats);
                assert_eq!(rpt.cells, expected.cells.len());
                assert!(rpt.peak_cached_cells <= limit);
                assert_eq!(rpt.flushes >= 2, limit < expected.cells.len());
                assert_eq!(Dataset::read(output.as_slice())?, expected);
            }
        }
    }
    Ok(())
}

#[test]
fn budget_rejects_unbounded_lines_and_cell_growth() -> Result<()> {
    let mut source = Ndjson::new(b"\n{\"lon\":0,\"lat\":1}".as_slice(), 8)?;
    assert!(
        source
            .next_point()
            .unwrap_err()
            .to_string()
            .contains("line 2")
    );
    let mut opts = options(1, 1);
    opts.allow_spill = false;
    let mut bytes = vec![];
    let e = run(
        header(),
        &mut Rows((0..3).map(|i| Ok(sample(i)))),
        &mut GridJson::new(&mut bytes),
        &opts,
        &Cancellation::default(),
    )
    .unwrap_err();
    assert!(e.to_string().contains("limit") && bytes.is_empty());
    opts.batch_size = usize::MAX;
    opts.memory_mib = 2;
    assert!(opts.limits()?.0 < 2000);
    opts.threads = 0;
    assert!(opts.limits().is_err());
    Ok(())
}

#[derive(Default)]
struct Transaction {
    began: bool,
    aborted: bool,
    committed: bool,
    fail: bool,
    rows: Vec<Cell>,
}
impl CellSink for Transaction {
    fn begin(&mut self, h: &Dataset) -> Result<()> {
        assert!(h.cells.is_empty());
        self.began = true;
        Ok(())
    }
    fn cell(&mut self, c: &Cell) -> Result<()> {
        self.rows.push(c.clone());
        if self.fail {
            return Err("simulated DB failure".into());
        }
        Ok(())
    }
    fn commit(&mut self) -> Result<()> {
        self.committed = true;
        Ok(())
    }
    fn abort(&mut self) {
        self.aborted = true;
        self.rows.clear()
    }
}
#[test]
fn cursor_input_matches_ndjson_and_failure_rolls_back() -> Result<()> {
    let cfg = Dataset::read(include_bytes!("../../../examples/h3.json").as_slice())?;
    let lines = include_str!("../../../examples/points.ndjson");
    let mut file = Ndjson::new(lines.as_bytes(), 1024)?;
    let mut db = Transaction::default();
    let report = run(
        cfg.clone(),
        &mut file,
        &mut db,
        &options(2, 1),
        &Cancellation::default(),
    )?;
    assert!(db.began && db.committed && !db.aborted);
    assert_eq!(report.stats.out_of_time, 1);
    let cursor = || Rows(lines.lines().map(|s| Ok(Point::from_json(s)?)));
    let mut other = Transaction::default();
    run(
        cfg.clone(),
        &mut cursor(),
        &mut other,
        &options(1, 10),
        &Cancellation::default(),
    )?;
    assert_eq!(db.rows, other.rows);
    let mut bad = Transaction {
        fail: true,
        ..Default::default()
    };
    assert!(
        run(
            cfg,
            &mut cursor(),
            &mut bad,
            &options(1, 1),
            &Cancellation::default()
        )
        .is_err()
    );
    assert!(bad.began && bad.aborted && !bad.committed && bad.rows.is_empty());
    Ok(())
}
#[test]
fn input_failure_cancel_and_overflow_precede_publication() {
    let mut sink = Transaction::default();
    let token = Cancellation::default();
    let opts = options(2, 1);
    let mut broken = Rows([Ok(sample(0)), Err("lost connection".into())].into_iter());
    assert!(run(header(), &mut broken, &mut sink, &opts, &token).is_err());
    let mut overflow = Rows([sample(0), sample(1), sample(0)].into_iter().map(Ok));
    assert!(run(header(), &mut overflow, &mut sink, &opts, &token).is_err());
    let mut interrupted = Rows((0..1000).map(|i| {
        if i == 520 {
            token.cancel()
        }
        Ok(sample(i))
    }));
    assert_eq!(
        run(header(), &mut interrupted, &mut sink, &opts, &token)
            .unwrap_err()
            .to_string(),
        "cancelled"
    );
    assert!(!sink.began);
}
#[test]
fn empty_and_bad_line_metadata() -> Result<()> {
    let mut output = vec![];
    run(
        header(),
        &mut Rows(std::iter::empty()),
        &mut GridJson::new(&mut output),
        &options(1, 1),
        &Cancellation::default(),
    )?;
    assert!(Dataset::read(output.as_slice())?.cells.is_empty());
    let text = "\n{\"lon\":200,\"lat\":0}\n\n{\"lon\":1,\"lat\":3}\n";
    let mut source = Ndjson::new(text.as_bytes(), 128)?;
    let e = run(
        header(),
        &mut source,
        &mut Transaction::default(),
        &options(3, 1),
        &Cancellation::default(),
    )
    .unwrap_err();
    assert!(e.to_string().contains("line 2"));
    Ok(())
}

#[test]
fn repeated_cube_spills_preserve_every_metric() -> Result<()> {
    use amenonu_spatial_core::CubeConfig;
    use amenonu_spatial_pipeline::run_cube;
    let mut config = CubeConfig::read(include_bytes!("../../../examples/time.json").as_slice())?;
    for grid in [
        header().grid,
        Grid::H3 { resolution: 11 },
        Grid::JisMesh { size: 250 },
    ] {
        config.dataset.grid = grid;
        for method in [Count, Sum, Mean, Min, Max] {
            config.dataset.metric.aggregation = method;
            let mut reference = Vec::new();
            for limit in [100, 1, 2] {
                let mut source = Rows((0..1080).map(|i| {
                    let mut p = sample(i);
                    p.time_ms = Some(1735689600000 + (i % 3) as i64 * 900000);
                    Ok(p)
                }));
                let mut output = vec![];
                let report = run_cube(
                    &config,
                    &mut source,
                    &mut output,
                    &options(3, limit),
                    &Cancellation::default(),
                )?;
                if limit < 100 {
                    assert!(report.flushes >= 2);
                    assert_eq!(output, reference);
                } else {
                    assert_eq!(report.flushes, 0);
                    reference = output;
                }
            }
        }
    }
    Ok(())
}
