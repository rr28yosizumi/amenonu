use std::{fs, process::Command};

fn cli() -> Command {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_amenonu-spatial"));
    cmd.arg("optimize-geoparquet");
    cmd
}

#[test]
fn options_and_safe_directory_output() {
    let tmp = tempfile::tempdir().unwrap();
    let src = tmp.path().join("入力 files");
    let dst = tmp.path().join("出力");
    fs::create_dir(&src).unwrap();
    let bytes = include_bytes!("../../../examples/points.geoparquet");
    fs::write(src.join("a.parquet"), bytes).unwrap();
    fs::write(src.join("b.geoparquet"), bytes).unwrap();
    fs::write(src.join("ignored.qml"), "style").unwrap();
    for bad in [
        ["--sort", "other"],
        ["--row-group-size", "0"],
        ["--row-group-size", "-1"],
    ] {
        let result = cli()
            .arg(&src)
            .arg("--output")
            .arg(&dst)
            .args(bad)
            .output()
            .unwrap();
        assert_eq!(result.status.code(), Some(2));
        assert!(!dst.exists());
    }
    let result = cli()
        .arg(&src)
        .arg("--output")
        .arg(&dst)
        .args(["--row-group-size", "2", "--sort", "none"])
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    assert_eq!(fs::read_dir(&dst).unwrap().count(), 2);
    fs::remove_file(dst.join("a.parquet")).unwrap();
    let result = cli().arg(&src).arg("--output").arg(&dst).output().unwrap();
    assert_eq!(result.status.code(), Some(1));
    assert!(!dst.join("a.parquet").exists());
    let input = src.join("a.parquet");
    assert!(
        !cli()
            .arg(&input)
            .arg("--output")
            .arg(&input)
            .output()
            .unwrap()
            .status
            .success()
    );
    assert_eq!(fs::read(input).unwrap(), bytes);
}
