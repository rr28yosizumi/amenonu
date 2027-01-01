use amenonu_spatial_core::{
    Aggregation::*, Aggregator, Dataset, Grid, Interval, Metric, Point, Stats, VERSION,
};
fn config(grid: Grid, aggregation: amenonu_spatial_core::Aggregation) -> Dataset {
    Dataset {
        schema_version: VERSION.into(),
        crs: "OGC:CRS84".into(),
        grid,
        metric: Metric {
            name: "x".into(),
            unit: String::new(),
            aggregation,
        },
        time: None,
        cells: vec![],
    }
}
fn point(value: Option<f64>) -> Point {
    Point {
        lon: 139.767125,
        lat: 35.681236,
        value,
        time_ms: None,
    }
}
const SQUARE: Grid = Grid::Square {
    center: [139.767125, 35.681236],
    size: 100.,
    rings: 1,
};
const H3: Grid = Grid::H3 { resolution: 10 };
const JIS: Grid = Grid::JisMesh { size: 250 };
#[test]
fn tokyo_station() {
    for (grid, id) in [
        (SQUARE, "0,0"),
        (Grid::JisMesh { size: 1000 }, "53394611"),
        (Grid::JisMesh { size: 500 }, "533946113"),
        (JIS, "5339461132"),
        (H3, "8a2f5a32d95ffff"),
    ] {
        assert_eq!(
            grid.cell_id(139.767125, 35.681236).unwrap().as_deref(),
            Some(id)
        );
    }
    for resolution in 0..=15 {
        let g = Grid::H3 { resolution };
        assert_eq!(g.cell_id(180., 0.), g.cell_id(-180., 0.));
        assert!(g.cell_id(0., 90.).unwrap().is_some())
    }
}
#[test]
fn jis_boundaries() {
    assert_eq!(JIS.cell_id(140., 36.).unwrap().unwrap(), "5440000011");
    assert_eq!(JIS.cell_id(100., 0.).unwrap().unwrap(), "0000000011");
    assert_eq!(
        JIS.cell_id(140. - 1e-7, 36. - 1e-7).unwrap().unwrap(),
        "5339779944"
    );
    for (x, y) in [(99., 35.), (180., 35.), (140., -1.), (140., 200. / 3.)] {
        assert_eq!(JIS.cell_id(x, y).unwrap(), None)
    }
}
#[test]
fn square_half_open_and_dateline() {
    let grid = Grid::Square {
        center: [0., 0.],
        size: 100.,
        rings: 1,
    };
    let step = 100. / 40_075_016.685_578_49;
    let at = |x: f64, y: f64| {
        grid.cell_id(
            x * 360. * step,
            (y * std::f64::consts::TAU * step)
                .sinh()
                .atan()
                .to_degrees(),
        )
        .unwrap()
    };
    assert_eq!(at(-1.5, -1.5).unwrap(), "-1,-1");
    assert_eq!(at(0.5, 0.5).unwrap(), "1,1");
    assert_eq!(at(0.499999, 0.499999).unwrap(), "0,0");
    assert_eq!(at(1.5, 0.), None);
    assert_eq!(at(0., 1.5), None);
    assert_eq!(
        Grid::Square {
            center: [179.99999, 0.],
            size: 100.,
            rings: 1
        }
        .cell_id(-179.99999, 0.)
        .unwrap()
        .unwrap(),
        "0,0"
    );
}
#[test]
fn methods_and_nulls() {
    for grid in [SQUARE, JIS, H3] {
        for (method, expected) in [(Count, 4.), (Sum, 6.), (Mean, 2.), (Min, -2.), (Max, 8.)] {
            let mut a = Aggregator::new(config(grid, method)).unwrap();
            for v in [None, Some(-2.), Some(0.), Some(8.)] {
                a.push(point(v)).unwrap()
            }
            assert_eq!(a.stats().missing, 1);
            let d = a.finish().unwrap();
            assert_eq!(d.cells.len(), 1);
            assert_eq!(d.cells[0].value, Some(expected));
            let mut a = Aggregator::new(config(grid, method)).unwrap();
            a.push(point(None)).unwrap();
            assert_eq!(
                a.finish().unwrap().cells[0].value,
                if method == Count { Some(1.) } else { None }
            );
        }
    }
}
#[test]
fn time_space_and_rejections() {
    let mut cfg = config(SQUARE, Count);
    cfg.time = Some(Interval {
        start_ms: 0,
        end_ms: 10,
    });
    let mut a = Aggregator::new(cfg).unwrap();
    assert!(a.push(point(None)).is_err());
    for (lon, ms) in [(140., 5), (139.767125, 0), (139.767125, 10), (140., -1)] {
        a.push(Point {
            lon,
            time_ms: Some(ms),
            ..point(Some(2.))
        })
        .unwrap();
    }
    assert_eq!(
        a.stats(),
        Stats {
            included: 1,
            outside: 1,
            out_of_time: 2,
            missing: 0
        }
    );
    assert_eq!(a.finish().unwrap().cells[0].value, Some(1.));
}
#[test]
fn invalid_config_and_input() {
    for grid in [
        Grid::H3 { resolution: 16 },
        Grid::JisMesh { size: 200 },
        Grid::Square {
            center: [0., 0.],
            size: 0.,
            rings: 1,
        },
    ] {
        assert!(Aggregator::new(config(grid, Sum)).is_err());
    }
    let mut a = Aggregator::new(config(H3, Mean)).unwrap();
    for p in [
        Point {
            lat: 91.,
            ..point(None)
        },
        Point {
            lon: f64::NAN,
            ..point(None)
        },
        point(Some(f64::INFINITY)),
    ] {
        assert!(a.push(p).is_err())
    }
    assert_eq!(a.stats(), Stats::default());
    assert!(a.finish().unwrap().cells.is_empty());
}
#[test]
fn cancellation_and_unsafe_sum() {
    let mut a = Aggregator::new(config(SQUARE, Sum)).unwrap();
    for v in [9e15, 0.25, -9e15] {
        a.push(point(Some(v))).unwrap()
    }
    assert_eq!(a.finish().unwrap().cells[0].value, Some(0.25));
    let mut a = Aggregator::new(config(JIS, Sum)).unwrap();
    for v in [9e15, 9e15] {
        a.push(point(Some(v))).unwrap()
    }
    assert!(a.finish().is_err());
}
#[test]
fn sparse_deterministic_multiple_cells() {
    let mut a = Aggregator::new(config(SQUARE, Sum)).unwrap();
    for lon in [139.7682, 139.7661, 139.7682] {
        a.push(Point {
            lon,
            ..point(Some(1.))
        })
        .unwrap()
    }
    let d = a.finish().unwrap();
    assert_eq!(
        d.cells
            .iter()
            .map(|c| (c.id.as_str(), c.value))
            .collect::<Vec<_>>(),
        [("-1,0", Some(1.)), ("1,0", Some(2.))]
    );
    assert!(Aggregator::new(d).is_err());
}
