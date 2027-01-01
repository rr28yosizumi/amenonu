use std::{fs, process::Command};
#[test]
fn aggregate_files() {
    let dir = tempfile::tempdir().unwrap();
    for grid in ["square", "jis-mesh", "h3"] {
        for fmt in ["csv", "geojson", "parquet", "geoparquet"] {
            let output = dir.path().join(format!("{grid}.{fmt}"));
            let run = || {
                Command::new(env!("CARGO_BIN_EXE_amenonu-spatial"))
                    .current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."))
                    .args([
                        "aggregate",
                        &format!("examples/{grid}.json"),
                        "examples/points.csv",
                        "--output",
                    ])
                    .arg(&output)
                    .output()
                    .unwrap()
            };
            let result = run();
            assert!(
                result.status.success() && result.stdout.is_empty(),
                "{result:?}"
            );
            let bytes = fs::read(&output).unwrap();
            assert!(!bytes.is_empty());
            assert!(!run().status.success());
            assert_eq!(bytes, fs::read(&output).unwrap());
        }
    }
}

#[test]
fn destination_errors_precede_invalid_records() {
    let dir = tempfile::tempdir().unwrap();
    let input = dir.path().join("bad.ndjson");
    fs::write(&input, "not JSON").unwrap();
    for (cmd, config, name) in [
        ("aggregate", "square", "grid.csv"),
        ("cube", "time", "cube.json"),
    ] {
        let out = dir.path().join(name);
        fs::write(&out, "keep").unwrap();
        for path in [&out, &dir.path().join("missing").join(name)] {
            let result = Command::new(env!("CARGO_BIN_EXE_amenonu-spatial"))
                .current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."))
                .args([cmd, &format!("examples/{config}.json")])
                .arg(&input)
                .arg("--output")
                .arg(path)
                .output()
                .unwrap();
            assert!(!result.status.success());
            let msg = String::from_utf8_lossy(&result.stderr);
            assert!(
                msg.contains(if path == &out {
                    "output already exists"
                } else {
                    "output directory"
                }),
                "{msg}"
            );
            assert_eq!(fs::read(&out).unwrap(), b"keep");
        }
    }
}
