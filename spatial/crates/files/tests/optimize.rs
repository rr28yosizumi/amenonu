use amenonu_spatial_files::optimize::{Sort, rewrite};
use amenonu_spatial_pipeline::Result;
use arrow_array::{ArrayRef, BinaryArray, Float64Array, Int32Array, RecordBatch, StructArray};
use parquet::{
    arrow::{ArrowWriter, arrow_reader::ParquetRecordBatchReaderBuilder},
    file::{metadata::KeyValue, properties::WriterProperties},
};
use std::{fs::File, sync::Arc};

#[test]
fn order_groups_and_metadata() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let src = dir.path().join("input.parquet");
    let xy: [(f64, f64); 5] = [(1., 0.), (0., 1.), (1., 1.), (0., 0.), (0., 1.)];
    let points = xy.iter().map(|&(x, y)| {
        let mut bytes = vec![1, 1, 0, 0, 0];
        bytes.extend(x.to_le_bytes());
        bytes.extend(y.to_le_bytes());
        bytes
    });
    let wkb = Arc::new(BinaryArray::from_iter_values(points)) as ArrayRef;
    let x = Arc::new(Float64Array::from_iter_values(xy.map(|v| v.0))) as ArrayRef;
    let y = Arc::new(Float64Array::from_iter_values(xy.map(|v| v.1))) as ArrayRef;
    for covering in [true, false] {
        let mut geo = serde_json::json!({"version":"1.1.0","primary_column":"shape","columns":{"shape":{"encoding":"WKB","geometry_types":["Point"]}}});
        let mut fields = vec![
            ("shape", wkb.clone()),
            (
                "id",
                Arc::new(Int32Array::from_iter_values(0..5)) as ArrayRef,
            ),
        ];
        if covering {
            geo["columns"]["shape"]["covering"] = serde_json::json!({"bbox":{"xmin":["box","w"],"ymin":["box","s"],"xmax":["box","e"],"ymax":["box","n"]}});
            let coords = RecordBatch::try_from_iter([
                ("w", x.clone()),
                ("e", x.clone()),
                ("s", y.clone()),
                ("n", y.clone()),
            ])?;
            fields.push(("box", Arc::new(StructArray::from(coords))));
        }
        let batch = RecordBatch::try_from_iter(fields)?;
        let props = WriterProperties::builder()
            .set_key_value_metadata(Some(vec![
                KeyValue::new("geo".into(), Some(geo.to_string())),
                KeyValue::new("extra".into(), Some("abc".into())),
            ]))
            .build();
        let mut w = ArrowWriter::try_new(File::create(&src)?, batch.schema(), Some(props))?;
        w.write(&batch)?;
        w.close()?;
        for (sort, expected) in [
            (Sort::Hilbert, [3, 1, 4, 2, 0]),
            (Sort::None, [0, 1, 2, 3, 4]),
        ] {
            let dst = dir.path().join(format!("out-{covering}-{sort:?}"));
            let report = rewrite(&src, &dst, sort, 2)?;
            assert_eq!((report.rows, report.groups), (5, 3));
            let builder = ParquetRecordBatchReaderBuilder::try_new(File::open(dst)?)?;
            assert_eq!(
                builder
                    .metadata()
                    .row_groups()
                    .iter()
                    .map(|g| g.num_rows())
                    .collect::<Vec<_>>(),
                [2, 2, 1]
            );
            let kv = builder
                .metadata()
                .file_metadata()
                .key_value_metadata()
                .unwrap();
            assert!(
                kv.iter()
                    .any(|v| v.key == "geo" && v.value.as_deref() == Some(&geo.to_string()))
            );
            assert!(
                kv.iter()
                    .any(|v| v.key == "extra" && v.value.as_deref() == Some("abc"))
            );
            let out = builder.build()?.next().unwrap()?;
            let ids = out.column(1).as_any().downcast_ref::<Int32Array>().unwrap();
            assert_eq!(ids.values().as_ref(), expected);
            for (i, id) in expected.into_iter().enumerate() {
                assert_eq!(
                    out.column(0).slice(i, 1).to_data(),
                    wkb.slice(id as usize, 1).to_data()
                );
            }
        }
    }
    Ok(())
}
