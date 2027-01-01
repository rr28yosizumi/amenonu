use amenonu_spatial_core::{Cell, Dataset};
use amenonu_spatial_files::{FileSink, OutputFormat};
use amenonu_spatial_pipeline::{CellSink, Result};
use arrow_array::{Array, BinaryArray, Float64Array, StringArray};
use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;
use serde_json::Value;
use std::fs::{File, read};
fn header() -> Dataset {
    Dataset::read(include_bytes!("../../../examples/square.json").as_slice()).unwrap()
}

#[test]
fn all_files_preserve_null_zero_and_grid() -> Result<()> {
    let h = header();
    let dir = tempfile::tempdir()?;
    for ext in ["csv", "geojson", "parquet", "geoparquet"] {
        let path = dir.path().join(ext);
        let mut w = FileSink::new(&path, ext.parse()?);
        w.begin(&h)?;
        w.cell(&Cell {
            id: "-1,0".into(),
            value: None,
        })?;
        w.cell(&Cell {
            id: "0,0".into(),
            value: Some(0.),
        })?;
        assert!(!path.exists());
        w.commit()?;
        match ext {
            "csv" => {
                let mut csv = csv::Reader::from_path(path)?;
                let rows = csv.records().collect::<csv::Result<Vec<_>>>()?;
                assert_eq!(&rows[0][0], "-1,0");
                assert_eq!(&rows[0][1], "");
                assert_eq!(&rows[1][1], "0");
                assert_eq!(Dataset::read(rows[1][2].as_bytes())?, h);
            }
            "geojson" => {
                let data: Value = serde_json::from_slice(&read(path)?)?;
                assert_eq!(data["atlas:grid"], serde_json::to_value(&h)?);
                let f = &data["features"];
                assert_eq!(f[0]["id"], "-1,0");
                assert!(f[0]["properties"]["value"].is_null());
                assert_eq!(f[1]["properties"]["value"], 0.);
                let ring = f[0]["geometry"]["coordinates"][0].as_array().unwrap();
                assert_eq!(ring.len(), 5);
                assert_eq!(ring.first(), ring.last());
            }
            _ => {
                let builder = ParquetRecordBatchReaderBuilder::try_new(File::open(path)?)?;
                let fields = builder
                    .metadata()
                    .file_metadata()
                    .key_value_metadata()
                    .unwrap();
                let meta = |key: &str| {
                    fields
                        .iter()
                        .find(|p| p.key == key)
                        .and_then(|p| p.value.as_deref())
                };
                assert_eq!(Dataset::read(meta("atlas:grid").unwrap().as_bytes())?, h);
                assert_eq!(meta("geo").is_some(), ext == "geoparquet");
                let batch = builder.build()?.next().unwrap()?;
                assert_eq!(
                    batch
                        .column(0)
                        .as_any()
                        .downcast_ref::<StringArray>()
                        .unwrap()
                        .value(0),
                    "-1,0"
                );
                let v = batch
                    .column(1)
                    .as_any()
                    .downcast_ref::<Float64Array>()
                    .unwrap();
                assert!(v.is_null(0));
                assert_eq!(v.value(1), 0.);
                if ext == "geoparquet" {
                    let g = batch
                        .column(2)
                        .as_any()
                        .downcast_ref::<BinaryArray>()
                        .unwrap();
                    assert_eq!(g.value(1), h.grid.outline("0,0")?.wkb());
                }
            }
        }
    }
    Ok(())
}
#[test]
fn abort_and_concurrent_create_leave_no_staging_files() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("out");
    let mut w = FileSink::new(&path, OutputFormat::GeoJson);
    w.begin(&header())?;
    assert!(
        w.cell(&Cell {
            id: "bogus".into(),
            value: None
        })
        .is_err()
    );
    w.abort();
    assert_eq!(dir.path().read_dir()?.count(), 0);
    w.begin(&header())?;
    std::fs::write(&path, "keep")?;
    assert!(w.commit().is_err());
    assert_eq!(read(&path)?, b"keep");
    assert_eq!(dir.path().read_dir()?.count(), 1);
    Ok(())
}
#[test]
fn empty_and_multiple_row_groups() -> Result<()> {
    let dir = tempfile::tempdir()?;
    for n in [0, 4097] {
        let path = dir.path().join(n.to_string());
        let mut w = FileSink::new(&path, OutputFormat::Parquet);
        let mut grid = header();
        if let amenonu_spatial_core::Grid::Square { ref mut rings, .. } = grid.grid {
            *rings = 4096
        }
        w.begin(&grid)?;
        for i in 0..n {
            w.cell(&Cell {
                id: format!("{i},0"),
                value: None,
            })?
        }
        w.commit()?;
        let b = ParquetRecordBatchReaderBuilder::try_new(File::open(path)?)?;
        assert_eq!(b.metadata().file_metadata().num_rows(), n);
        assert_eq!(b.metadata().num_row_groups(), if n == 0 { 0 } else { 2 });
    }
    Ok(())
}
