use std::{
    io::Write,
    process::{Command, Output, Stdio},
};
fn run(args: &[&str], input: &[u8]) -> Output {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_amenonu-spatial"))
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    cmd.stdin.take().unwrap().write_all(input).unwrap();
    cmd.wait_with_output().unwrap()
}
#[test]
fn cli() {
    let out = run(
        &["normalize", "-"],
        include_bytes!("../../../../spec/grid/examples/square.json"),
    );
    assert!(out.status.success());
    assert!(run(&["validate", "-"], &out.stdout).status.success());
    assert!(
        run(&["validate", "../../../spec/grid/examples/h3.json"], &[])
            .status
            .success()
    );
    let err = run(&["validate", "-"], b"{}");
    assert_eq!(err.status.code(), Some(1));
    assert!(err.stdout.is_empty() && !err.stderr.is_empty());
    assert_eq!(run(&[], &[]).status.code(), Some(2));
}
#[test]
fn aggregate_ndjson() {
    for (name, id) in [
        ("square", "0,0"),
        ("jis-mesh", "5339461132"),
        ("h3", "8a2f5a32d95ffff"),
    ] {
        let cfg = format!("../../examples/{name}.json");
        let out = run(
            &["aggregate", &cfg, "-"],
            include_bytes!("../../../examples/points.ndjson"),
        );
        assert!(out.status.success());
        let data = amenonu_spatial_core::Dataset::read(out.stdout.as_slice()).unwrap();
        assert_eq!(data.cells[0].id, id);
        assert_eq!(data.cells[0].value, Some(42.));
        assert!(
            String::from_utf8(out.stderr)
                .unwrap()
                .contains("out_of_time=1")
        );
    }
    let err = run(&["aggregate", "../../examples/h3.json", "-"], b"\n[]\n");
    assert_eq!(err.status.code(), Some(1));
    assert!(err.stdout.is_empty() && String::from_utf8(err.stderr).unwrap().contains("line 2"));
}

#[test]
fn aggregate_limits_and_cli_compatibility() {
    let base = ["aggregate", "../../examples/h3.json", "-"];
    let data = include_bytes!("../../../examples/points.ndjson");
    let serial = run(&base, data);
    let mut parallel = base.to_vec();
    parallel.extend([
        "--threads",
        "4",
        "--batch-size",
        "1",
        "--memory-mib",
        "2",
        "--max-cells",
        "1",
    ]);
    let other = run(&parallel, data);
    assert!(serial.status.success() && other.status.success());
    assert_eq!(serial.stdout, other.stdout);
    assert!(
        String::from_utf8(other.stderr)
            .unwrap()
            .contains("cell_limit=1")
    );
    for flags in [
        ["--threads", "0"],
        ["--memory-mib", "1"],
        ["--batch-size", "0"],
        ["--max-cells", "x"],
        ["--max-line-bytes", "0"],
    ] {
        let mut args = base.to_vec();
        args.extend(flags);
        let err = run(&args, &[]);
        assert_eq!(err.status.code(), Some(2));
        assert!(err.stdout.is_empty());
    }
    let err = run(
        &[
            "aggregate",
            "../../examples/h3.json",
            "../../examples/points.ndjson",
            "--max-line-bytes",
            "8",
        ],
        &[],
    );
    assert_eq!(err.status.code(), Some(1));
    assert!(err.stdout.is_empty());
}
