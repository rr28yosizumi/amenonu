use amenonu_spatial_files::{Columns, Format, open_with_vertical};
use amenonu_spatial_pipeline::Result;
use arrow_array::{ArrayRef, BinaryArray, Float64Array, RecordBatch};
use parquet::{
    arrow::ArrowWriter,
    file::{metadata::KeyValue, properties::WriterProperties},
};
use std::{fs::File, sync::Arc};

#[test]
fn parquet_height_and_geoparquet_point_z() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let axis = |n| Arc::new(Float64Array::from(vec![n])) as ArrayRef;
    for geo in [false, true] {
        let path = tmp.path().join(if geo {
            "point.geoparquet"
        } else {
            "point.parquet"
        });
        let mut fields = vec![("value", axis(42.))];
        let mut props = WriterProperties::builder();
        if geo {
            let mut bytes = vec![1];
            bytes.extend(1001u32.to_le_bytes());
            for n in [139.0f64, 35., -3.5] {
                bytes.extend(n.to_le_bytes())
            }
            fields.push(("geometry", Arc::new(BinaryArray::from_iter_values([bytes]))));
            let meta = serde_json::json!({"version":"1.1.0","primary_column":"geometry","columns":{"geometry":{"encoding":"WKB","geometry_types":["Point Z"]}}});
            props = props.set_key_value_metadata(Some(vec![KeyValue::new(
                "geo".into(),
                Some(meta.to_string()),
            )]));
        } else {
            fields.extend([
                ("altitudeM", axis(-3.5)),
                ("lat", axis(35.)),
                ("lon", axis(139.)),
            ])
        }
        let batch = RecordBatch::try_from_iter(fields)?;
        let mut writer =
            ArrowWriter::try_new(File::create(&path)?, batch.schema(), Some(props.build()))?;
        writer.write(&batch)?;
        writer.close()?;
        let mut src = open_with_vertical(
            &path,
            Format::infer(&path),
            Columns::default(),
            1,
            1024,
            true,
        )?;
        let s = src.next_sample()?.unwrap();
        assert_eq!(
            (s.point.lon, s.point.lat, s.point.value, s.altitude_m),
            (139., 35., Some(42.), Some(-3.5))
        );
    }
    Ok(())
}
