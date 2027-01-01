use amenonu_spatial_core::{Dataset, Grid};
use serde_json::{Value, json};

const SQUARE: &str = include_str!("../../../../spec/grid/examples/square.json");
const JIS: &str = include_str!("../../../../spec/grid/examples/jis-mesh.json");
const H3: &str = include_str!("../../../../spec/grid/examples/h3.json");

fn parse(input: &Value) -> Result<Dataset, String> {
    Dataset::read(input.to_string().as_bytes())
}
fn sample(text: &str) -> Value {
    serde_json::from_str(text).unwrap()
}

#[test]
fn schema_and_round_trip() {
    let schema = sample(include_str!("../../../../spec/grid-v1.schema.json"));
    let validator = jsonschema::validator_for(&schema).unwrap();
    for example in [SQUARE, JIS, H3] {
        let d = Dataset::read(example.as_bytes()).unwrap();
        assert!(validator.is_valid(&sample(example)));
        assert_eq!(d.cells[1].value, Some(0.0));
        let mut bytes = vec![];
        d.write(&mut bytes).unwrap();
        let decoded = Dataset::read(bytes.as_slice()).unwrap();
        assert_eq!(d, decoded);
        assert!(validator.is_valid(&serde_json::from_slice(&bytes).unwrap()));
    }
    let mut missing = sample(JIS);
    missing["cells"][0].as_object_mut().unwrap().remove("value");
    assert!(!validator.is_valid(&missing));
    assert!(parse(&missing).is_err());
    assert_eq!(parse(&sample(JIS)).unwrap().cells[2].value, None);
}

#[test]
fn reject_invalid_metadata() {
    let mut d = sample(H3);
    for (key, value) in [
        ("schemaVersion", json!("2.0")),
        ("crs", json!("EPSG:3857")),
        ("time", Value::Null),
        ("time", json!({"startMs":2,"endMs":2})),
        ("time", json!({"startMs":-1.5,"endMs":1})),
        ("unknown", json!(0)),
    ] {
        let mut bad = d.clone();
        bad[key] = value;
        assert!(parse(&bad).is_err(), "{bad}");
    }
    d["metric"]["name"] = json!(" ");
    assert!(parse(&d).is_err());
    d = sample(JIS);
    d["grid"]["extra"] = json!(true);
    assert!(parse(&d).is_err());
    d = sample(H3);
    d.as_object_mut().unwrap().remove("time");
    assert_eq!(parse(&d).unwrap().time, None);
}

#[test]
fn count_and_sum() {
    let mut d = sample(SQUARE);
    for n in [
        json!(-1),
        json!(0.5),
        json!("1"),
        json!(9007199254740992_u64),
    ] {
        d["cells"][0]["value"] = n;
        assert!(parse(&d).is_err());
    }
    d["metric"]["aggregation"] = json!("sum");
    d["cells"][0]["value"] = json!(-1.25);
    let mut doc = parse(&d).unwrap();
    doc.cells[0].value = Some(f64::NAN);
    assert!(doc.write(vec![]).is_err());
    d["cells"][1]["id"] = d["cells"][0]["id"].clone();
    assert!(parse(&d).unwrap_err().contains("duplicate"));
}

#[test]
fn spatial_ids() {
    for (example, bad) in [
        (SQUARE, "0,-0"),
        (SQUARE, "+1,0"),
        (SQUARE, "0,2"),
        (SQUARE, "1.0,0"),
        (JIS, "53394611"),
        (JIS, "5339861131"),
        (JIS, "5339461130"),
        (H3, "8A2F5A32D95FFFF"),
        (H3, "000000000000000"),
    ] {
        let mut d = sample(example);
        d["cells"][0]["id"] = json!(bad);
        assert!(parse(&d).is_err(), "{bad}");
    }
    let mut d = sample(H3);
    d["grid"]["resolution"] = json!(9);
    assert!(parse(&d).is_err());
    let mut d = sample(SQUARE);
    d["grid"]["center"] = json!([0, 85.05112878]);
    assert!(parse(&d).is_err());
    d = sample(SQUARE);
    d["grid"]["rings"] = json!(1.0);
    assert!(matches!(
        parse(&d).unwrap().grid,
        Grid::Square { rings: 1, .. }
    ));
}

#[test]
fn objects_cannot_be_encoded_as_arrays() {
    for (key, value) in [
        ("metric", json!(["a", "b", "count"])),
        ("time", json!([0, 1])),
        ("cells", json!([["8a2f5a32d95ffff", 3]])),
    ] {
        let mut d = sample(H3);
        d[key] = value;
        assert!(parse(&d).is_err(), "{d}");
    }
}
