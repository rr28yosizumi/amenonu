use std::{
    fs,
    process::{Command, Output},
};
fn call(args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_amenonu-spatial"))
        .current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."))
        .args(args)
        .output()
        .unwrap()
}
#[test]
fn sparse_cube_and_slice() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("test.json");
    let file = path.to_str().unwrap();
    let out = call(&[
        "cube",
        "examples/cube.json",
        "examples/observations.ndjson",
        "--threads",
        "1",
    ]);
    assert!(out.status.success(), "{out:?}");
    let args = [
        "cube",
        "examples/cube.json",
        "examples/observations.csv",
        "--threads",
        "2",
        "--max-cells",
        "1",
        "--output",
        file,
    ];
    let saved = call(&args);
    assert!(
        saved.status.success() && saved.stdout.is_empty(),
        "{saved:?}"
    );
    assert!(!call(&args).status.success());
    assert_eq!(fs::read(file).unwrap(), out.stdout);
    assert!(call(&["validate-cube", file]).status.success());
    let grid = call(&["slice", file, "0", "0"]);
    assert_eq!(
        amenonu_spatial_core::Dataset::read(grid.stdout.as_slice())
            .unwrap()
            .cells[0]
            .value,
        Some(5.)
    );
    assert!(!call(&["slice", file, "0", "4"]).status.success());
    let frame = call(&["frame", file, "0"]);
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&frame.stdout).unwrap()["features"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    for input in ["examples/points.ndjson", "examples/observations.ndjson"] {
        let out = call(&[
            "cube",
            "examples/cube.json",
            input,
            "--max-cells",
            "1",
            "--no-spill",
        ]);
        assert!(!out.status.success() && out.stdout.is_empty());
    }
}
#[test]
fn interleaved_spill_and_point_z() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("obs.geojson");
    let mut features = Vec::new();
    for i in 0..600 {
        features.push(serde_json::json!({"type":"Feature","properties":{"timeMs":1735689600000i64,"value":1},"geometry":{"type":"Point","coordinates":[139.767125,35.681236,i%2*10]}}))
    }
    fs::write(
        &path,
        serde_json::json!({"type":"FeatureCollection","features":features}).to_string(),
    )
    .unwrap();
    let out = call(&[
        "cube",
        "examples/cube.json",
        path.to_str().unwrap(),
        "--max-cells",
        "1",
        "--threads",
        "2",
    ]);
    let c = amenonu_spatial_core::Cube::read(out.stdout.as_slice()).unwrap();
    assert_eq!(c.cells.len(), 2);
    assert!(c.cells.iter().all(|v| v.value == Some(300.)));
}

#[test]
fn portable_api_contract() {
    let out = call(&["api-info"]);
    assert!(out.status.success() && out.stderr.is_empty());
    let info: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
    let mut info = info;
    let cli = info.as_object_mut().unwrap().remove("cli").unwrap();
    assert_eq!(
        cli["live"],
        serde_json::json!({"protocol":1,"maxCells":4096})
    );
    for (name, enabled) in [
        ("postgis", cfg!(feature = "postgis")),
        ("mysql", cfg!(feature = "mysql")),
    ] {
        assert_eq!(
            cli["drivers"].as_array().unwrap().iter().any(|v| v == name),
            enabled
        );
    }
    assert_eq!(info, amenonu_spatial_core::api_info());
    assert_eq!(
        info,
        serde_json::json!({
            "version": env!("CARGO_PKG_VERSION"),
            "gridSchemaVersion": "1.0", "cubeSchemaVersion": "atlas-cube/1.0",
            "grids": ["square", "jis-mesh", "h3"],
            "aggregations": ["count", "sum", "mean", "min", "max"]
        })
    );
}

#[test]
fn cube_spill_preserves_numeric_bin_order_and_state() {
    use serde_json::{Value, json};
    use std::fmt::Write;
    let dir = tempfile::tempdir().unwrap();
    let config = dir.path().join("cube.json");
    let input = dir.path().join("rows.ndjson");
    let mut spec: Value =
        serde_json::from_str(include_str!("../../../examples/cube.json")).unwrap();
    spec["timeStepMs"] = json!(300000);
    spec["vertical"]["stepM"] = json!(2);
    for grid in [
        json!({"type":"square","size":100,"center":[139.767125,35.681236],"rings":2}),
        json!({"type":"jis-mesh","size":250}),
        json!({"type":"h3","resolution":10}),
    ] {
        let mut rows = String::new();
        let (lon, lat) = if grid["type"] == "jis-mesh" {
            (101.5, 5.0)
        } else {
            (139.766, 35.681236)
        };
        for value in [9e15, 0.25, -9e15, -0.0, 0.0] {
            for (t, z) in [(11, 2), (2, 11), (2, 2)] {
                writeln!(
                    rows,
                    "{}",
                    json!({"lon":lon,"lat":lat,"value":value,
                    "timeMs":1735689600000_i64+t*300000,"altitudeM":z*2-10})
                )
                .unwrap();
            }
        }
        fs::write(&input, rows).unwrap();
        spec["dataset"]["grid"] = grid;
        for method in ["count", "sum", "mean", "min", "max"] {
            spec["dataset"]["metric"]["aggregation"] = json!(method);
            fs::write(&config, spec.to_string()).unwrap();
            let mut args = vec!["cube", config.to_str().unwrap(), input.to_str().unwrap()];
            let expected = call(&args);
            assert!(expected.status.success(), "{expected:?}");
            let result: Value = serde_json::from_slice(&expected.stdout).unwrap();
            assert_eq!(result["cells"].as_array().unwrap().len(), 3);
            args.extend(["--max-cells", "1"]);
            let actual = call(&args);
            assert!(actual.status.success(), "{actual:?}");
            assert_eq!(actual.stdout, expected.stdout);
        }
    }
}
