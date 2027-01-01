use std::{
    io::Write,
    process::{Command, Output, Stdio},
};
fn aggregate(grid: &str, input: &str) -> Command {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_amenonu-spatial"));
    cmd.current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."))
        .args([
            "aggregate",
            &format!("examples/{grid}.json"),
            input,
            "--batch-size",
            "1",
            "--threads",
            "2",
        ]);
    cmd
}
fn stdin(args: &[&str], text: &str) -> Output {
    let mut child = aggregate("h3", "-")
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(text.as_bytes())
        .unwrap();
    child.wait_with_output().unwrap()
}
#[test]
fn all_grids_match_ndjson() {
    for grid in ["square", "jis-mesh", "h3"] {
        let expected = aggregate(grid, "examples/points.ndjson").output().unwrap();
        assert!(expected.status.success());
        for ext in ["csv", "geojson", "parquet", "geoparquet"] {
            let out = aggregate(grid, &format!("examples/points.{ext}"))
                .output()
                .unwrap();
            assert!(
                out.status.success(),
                "{grid} {ext}: {}",
                String::from_utf8_lossy(&out.stderr)
            );
            assert_eq!(expected.stdout, out.stdout);
            assert_eq!(expected.stderr, out.stderr);
        }
    }
}
#[test]
fn stdin_custom_fields() {
    let csv = stdin(
        &[
            "--format", "csv", "--lon", "x", "--lat", "y", "--time", "t", "--value", "v",
        ],
        "y,x,v,t,note\n35,139,0,1735689600000,\"a,b\"\n",
    );
    let geo = stdin(
        &["--format", "geojson", "--time", "t", "--value", "v"],
        r#"{"features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[139,35,8]},"properties":{"v":0,"t":1735689600000}}],"type":"FeatureCollection"}"#,
    );
    assert!(csv.status.success() && geo.status.success());
    assert_eq!(csv.stdout, geo.stdout);
    assert!(String::from_utf8_lossy(&csv.stdout).contains("\"value\":0"));
}
#[test]
fn bad_data_fails_before_output() {
    for (format, data, msg) in [
        ("csv", "lon,lat,value\n0,0,abc", "CSV line 2"),
        ("csv", "lon,lat,lon\n0,0,1", "ambiguous"),
        ("geojson", r#"{"type":"Feature","geometry":null}"#, "Point"),
        (
            "geojson",
            r#"{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Polygon"}}]}"#,
            "feature 1",
        ),
        (
            "geojson",
            r#"{"type":"FeatureCollection","features":[]} trailing"#,
            "trailing",
        ),
        ("parquet", "", "seekable"),
    ] {
        let out = stdin(&["--format", format], data);
        assert!(!out.status.success() && out.stdout.is_empty());
        assert!(
            String::from_utf8_lossy(&out.stderr).contains(msg),
            "{out:?}"
        );
    }
}
#[test]
fn geo_metadata_detection() {
    let out = aggregate("h3", "examples/points.geoparquet")
        .args(["--format", "parquet"])
        .output()
        .unwrap();
    assert!(out.status.success());
    let bad = aggregate("h3", "examples/points.parquet")
        .args(["--format", "geoparquet"])
        .output()
        .unwrap();
    assert!(!bad.status.success() && String::from_utf8_lossy(&bad.stderr).contains("metadata"));
}
