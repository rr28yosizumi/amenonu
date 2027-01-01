use amenonu_spatial_files::{Columns, ParquetSource};
use amenonu_spatial_pipeline::{PointSource, Result};
use arrow_array::{
    ArrayRef, Float64Array, Int32Array, RecordBatch, StructArray, TimestampMicrosecondArray,
};
use arrow_schema::{DataType, Field};
use parquet::{
    arrow::ArrowWriter,
    file::{metadata::KeyValue, properties::WriterProperties},
};
use serde_json::json;
use std::{fs::File, sync::Arc};

fn input(crs: Option<serde_json::Value>) -> Result<File> {
    let axis = |name: &str, v: f64| {
        (
            Arc::new(Field::new(name, DataType::Float64, false)),
            Arc::new(Float64Array::from(vec![v])) as ArrayRef,
        )
    };
    let point = StructArray::from(vec![axis("x", 139.), axis("y", 35.)]);
    let b = RecordBatch::try_from_iter([
        ("v", Arc::new(Int32Array::from(vec![3])) as ArrayRef),
        ("junk", Arc::new(Int32Array::from(vec![999]))),
        ("p", Arc::new(point)),
        ("t", Arc::new(TimestampMicrosecondArray::from(vec![-1]))),
    ])?;
    let mut meta = json!({"version":"1.1.0","primary_column":"p","columns":{"p":{"encoding":"point","geometry_types":["Point"]}}});
    if let Some(crs) = crs {
        meta["columns"]["p"]["crs"] = crs;
    }
    let props = WriterProperties::builder()
        .set_key_value_metadata(Some(vec![KeyValue::new(
            "geo".into(),
            Some(meta.to_string()),
        )]))
        .build();
    let f = tempfile::tempfile()?;
    let mut writer = ArrowWriter::try_new(f.try_clone()?, b.schema(), Some(props))?;
    writer.write(&b)?;
    writer.close()?;
    Ok(f)
}
#[test]
fn native_point_projected_columns_and_timestamp() -> Result<()> {
    let c = Columns {
        value: Some("v".into()),
        time: Some("t".into()),
        geometry: Some("p".into()),
        ..Default::default()
    };
    let mut s = ParquetSource::new(
        input(Some(json!({"id":{"authority":"EPSG","code":4326}})))?,
        c,
        1,
        false,
    )?;
    let p = s.next_point()?.unwrap();
    assert_eq!(
        (p.lon, p.lat, p.value, p.time_ms),
        (139., 35., Some(3.), Some(-1))
    );
    assert!(s.next_point()?.is_none());
    Ok(())
}
#[test]
fn unknown_and_projected_crs_fail() -> Result<()> {
    for crs in [json!(null), json!({"id":{"authority":"EPSG","code":3857}})] {
        let error = ParquetSource::new(input(Some(crs))?, Columns::default(), 1, true)
            .err()
            .unwrap();
        assert!(error.to_string().contains("CRS"));
    }
    Ok(())
}
