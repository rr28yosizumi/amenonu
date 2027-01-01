use amenonu_spatial_core::{
    Aggregation, Bin, Cube, CubeAggregator, CubeConfig, Dataset, Interval, Sample,
};
fn config() -> CubeConfig {
    CubeConfig::read(include_bytes!("../../../examples/cube.json").as_slice()).unwrap()
}
fn points() -> impl Iterator<Item = Sample> {
    include_str!("../../../examples/observations.ndjson")
        .lines()
        .map(|s| Sample::from_json(s).unwrap())
}
fn run(c: CubeConfig) -> Cube {
    let mut a = CubeAggregator::new(c, None).unwrap();
    for p in points() {
        a.push(p).unwrap()
    }
    a.finish().unwrap()
}

#[test]
fn grids_and_methods() {
    for name in ["square", "jis-mesh", "h3"] {
        for (method, expected) in [
            (Aggregation::Count, 2.),
            (Aggregation::Sum, 5.),
            (Aggregation::Mean, 2.5),
            (Aggregation::Min, 2.),
            (Aggregation::Max, 3.),
        ] {
            let mut c = config();
            c.dataset =
                Dataset::read(std::fs::File::open(format!("../../examples/{name}.json")).unwrap())
                    .unwrap();
            c.dataset.metric.aggregation = method;
            let result = run(c);
            result.validate().unwrap();
            assert_eq!(result.cells.len(), 4);
            assert_eq!(result.cells[0].value, Some(expected));
            assert_eq!(
                result.cells[2].value,
                if method == Aggregation::Count {
                    Some(1.)
                } else {
                    None
                }
            );
            let s = result.slice(Bin { time: 1, z: 1 }).unwrap();
            assert_eq!(s.time.unwrap().start_ms, 1735690500000);
            assert_eq!(s.cells.len(), 1);
            assert!(result.slice(Bin { time: 4, z: 0 }).is_err());
            assert!(
                result
                    .slice(Bin { time: 2, z: 1 })
                    .unwrap()
                    .cells
                    .is_empty()
            );
            let f = result.frame(3).unwrap();
            assert_eq!(f["features"][0]["properties"]["baseM"], 20.);
            assert_eq!(f["features"][0]["properties"]["topM"], 25.);
        }
    }
}
#[test]
fn partial_time_and_fractional_z() {
    let mut c = config();
    c.dataset.time = Some(Interval {
        start_ms: -11,
        end_ms: 10,
    });
    c.time_step_ms = Some(10);
    let v = c.vertical.as_mut().unwrap();
    v.min_m = -0.3;
    v.step_m = 0.1;
    v.max_m = 0.35;
    assert_eq!(c.dimensions().unwrap(), (3, 7));
    assert_eq!(
        c.bounds(Bin { time: 2, z: 6 }).unwrap(),
        (
            Some(Interval {
                start_ms: 9,
                end_ms: 10
            }),
            Some([0.3, 0.35])
        )
    );
    let mut a = CubeAggregator::new(c, None).unwrap();
    for (t, z) in [
        (-11, -0.3),
        (-1, -0.2),
        (9, 0.3),
        (10, 0.3),
        (9, 0.35),
        (9, -0.300001),
    ] {
        let mut p = points().next().unwrap();
        p.point.time_ms = Some(t);
        p.altitude_m = Some(z);
        a.push(p).unwrap();
    }
    assert_eq!(
        (a.stats().included, a.stats().outside, a.stats().out_of_time),
        (3, 2, 1)
    );
    assert_eq!(
        a.finish()
            .unwrap()
            .cells
            .iter()
            .map(|v| (v.time_index, v.z_index))
            .collect::<Vec<_>>(),
        [(0, 0), (1, 1), (2, 6)]
    );
}
#[test]
fn independent_axes_and_limits() {
    let mut c = config();
    c.vertical = None;
    let time = run(c.clone());
    assert_eq!(time.cells.len(), 3);
    assert!(time.cells.iter().all(|v| v.z_index == 0));
    c.time_step_ms = None;
    assert!(c.dimensions().is_err());
    let mut c = config();
    c.time_step_ms = None;
    c.dataset.time = None;
    let mut a = CubeAggregator::new(c, Some(1)).unwrap();
    let mut p = points().next().unwrap();
    p.point.time_ms = None;
    a.push(p).unwrap();
    p.altitude_m = None;
    assert!(a.push(p).is_err());
    p.altitude_m = Some(2.);
    assert!(a.push(p).is_err());
    assert_eq!(a.stats().included, 1);
    assert_eq!(a.finish().unwrap().cells[0].time_index, 0);
}
#[test]
fn invalid_config_and_corruption() {
    let mut c = config();
    c.time_step_ms = Some(0);
    assert!(c.dimensions().is_err());
    c.time_step_ms = Some(1);
    c.dataset.time = None;
    assert!(c.dimensions().is_err());
    c.time_step_ms = None;
    c.vertical.as_mut().unwrap().step_m = 0.0001;
    assert!(c.dimensions().is_err());
    let mut out = run(config());
    out.cells.push(out.cells[0].clone());
    assert!(out.validate().is_err());
    out.cells.pop();
    out.cells[0].time_index = 4;
    assert!(out.validate().is_err());
}

#[test]
fn cube_contract() {
    let schema =
        serde_json::from_str(include_str!("../../../../spec/cube-v1.schema.json")).unwrap();
    let grid = serde_json::from_str(include_str!("../../../../spec/grid-v1.schema.json")).unwrap();
    let validator = jsonschema::options()
        .with_resource(
            "https://amenonu-spatial.invalid/spec/grid-v1.schema.json",
            jsonschema::Resource::from_contents(grid).unwrap(),
        )
        .build(&schema)
        .unwrap();
    let mut example = serde_json::to_value(run(config())).unwrap();
    for error in validator.iter_errors(&example) {
        eprintln!("{}: {}", error.instance_path, error)
    }
    assert!(validator.is_valid(&example));
    example["config"]["vertical"] = serde_json::Value::Null;
    assert!(!validator.is_valid(&example));
    assert!(Cube::read(example.to_string().as_bytes()).is_err());
}

#[test]
fn integer_json_numbers() {
    let mut value = serde_json::to_value(run(config())).unwrap();
    for (path, n) in [
        ("/config/timeStepMs", 900000),
        ("/cells/0/timeIndex", 0),
        ("/cells/0/zIndex", 0),
    ] {
        let mut valid = value.clone();
        *valid.pointer_mut(path).unwrap() = serde_json::json!(n as f64);
        let cube = Cube::read(serde_json::to_vec(&valid).unwrap().as_slice()).unwrap();
        assert_eq!(
            serde_json::to_value(cube)
                .unwrap()
                .pointer(path)
                .unwrap()
                .as_i64(),
            Some(n)
        );
        for invalid in ["0.5", "-1", "null", "9007199254740992"] {
            *valid.pointer_mut(path).unwrap() = serde_json::from_str(invalid).unwrap();
            assert!(Cube::read(serde_json::to_vec(&valid).unwrap().as_slice()).is_err());
        }
    }
    value["cells"][0]["timeIndex"] = serde_json::json!(4294967296u64);
    assert!(Cube::read(serde_json::to_vec(&value).unwrap().as_slice()).is_err());
}
