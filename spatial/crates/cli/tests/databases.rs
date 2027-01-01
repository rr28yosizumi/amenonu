#![cfg(all(feature = "postgis", feature = "mysql"))]
use serde_json::{Value, json};
use std::{
    fs,
    process::{Command, Output},
};

fn run(grid: &Value, db: &str, config: &Value) -> Output {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("grid.json");
    fs::write(&file, grid.to_string()).unwrap();
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_amenonu-spatial"));
    cmd.current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."))
        .arg("aggregate")
        .arg(file);
    if db == "ndjson" {
        cmd.arg("examples/points.ndjson");
    } else {
        let input = dir.path().join("db.json");
        fs::write(&input, config.to_string()).unwrap();
        cmd.arg(input).args(["--format", db]);
    }
    cmd.args(["--batch-size", "1", "--threads", "2"])
        .output()
        .unwrap()
}
fn good(out: Output) -> Output {
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    out
}
fn grid(name: &str) -> Value {
    serde_json::from_slice(&fs::read(format!("../../examples/{name}.json")).unwrap()).unwrap()
}
#[test]
fn config_and_secrets() {
    for db in ["mysql", "postgis"] {
        let mut config = grid(db);
        config["urlEnv"] = json!("AMENONU_MISSING_TEST_URL");
        let err = run(&grid("h3"), db, &config);
        assert!(!err.status.success() && err.stdout.is_empty());
        assert!(String::from_utf8_lossy(&err.stderr).contains("environment variable"));
        config["password"] = json!("secret-sentinel");
        let err = run(&grid("h3"), db, &config);
        assert!(!err.status.success() && err.stdout.is_empty());
        assert!(!String::from_utf8_lossy(&err.stderr).contains("secret-sentinel"));
    }
}

#[test]
#[ignore = "requires disposable PostGIS and MySQL fixtures from tests/db"]
fn databases_match_files() {
    for db in ["postgis", "mysql"] {
        let mut c = grid(db);
        c["allowInsecureLocal"] = json!(true);
        for name in ["h3", "square", "jis-mesh"] {
            let mut g = grid(name);
            for method in ["count", "sum", "mean", "min", "max"] {
                g["metric"]["aggregation"] = json!(method);
                let expected = good(run(&g, "ndjson", &c));
                let actual = good(run(&g, db, &c));
                assert_eq!(actual.stdout, expected.stdout, "{db} {name} {method}");
                assert_eq!(actual.stderr, expected.stderr);
            }
        }
        let g = grid("h3");
        let expected = good(run(&g, "ndjson", &c));
        let mut bad = c.clone();
        bad["table"] = json!("amenonu_bad");
        let out = run(&g, db, &bad);
        assert!(!out.status.success() && out.stdout.is_empty());
        assert!(
            String::from_utf8_lossy(&out.stderr).contains("DB key 1"),
            "{out:?}"
        );
        c["bbox"] = json!([139.7, 35.6, 139.8, 35.7]);
        c["filterTime"] = json!(true);
        let result = good(run(&g, db, &c));
        assert_eq!(result.stdout, expected.stdout);
        assert!(String::from_utf8_lossy(&result.stderr).contains("out_of_time=0"));
        let mut alt = c.clone();
        if db == "postgis" {
            alt["table"] = json!("amenonu_3857");
            alt["srid"] = json!(3857);
        } else {
            alt["table"] = json!("amenonu_unindexed");
        }
        assert_eq!(good(run(&g, db, &alt)).stdout, expected.stdout);
        c["bbox"] = json!([170, -5, -170, 5]);
        c["table"] = json!("amenonu_dateline");
        let result = good(run(&g, db, &c));
        let data: Value = serde_json::from_slice(&result.stdout).unwrap();
        assert_eq!(data["cells"].as_array().unwrap().len(), 2);
        assert!(String::from_utf8_lossy(&result.stderr).contains("included=2"));
    }
}
