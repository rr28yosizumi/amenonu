//! Repack entire GeoParquet records without going through the point adapter.
use amenonu_spatial_pipeline::Result;
use arrow_array::{Array, Float32Array, Float64Array, RecordBatch, StructArray};
use arrow_select::interleave::interleave_record_batch;
use parquet::{
    arrow::{ArrowWriter, arrow_reader::ParquetRecordBatchReaderBuilder},
    basic::{Compression, ZstdLevel},
    file::properties::WriterProperties,
};
use serde_json::Value;
use std::{fs::File, path::Path};
use tempfile::NamedTempFile;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Sort {
    Hilbert,
    None,
}

#[derive(Debug)]
pub struct Report {
    pub rows: i64,
    pub groups: usize,
}

// Rotate/reflect the unprocessed bits after each quadrant, high bits first.
fn hilbert(mut x: u32, mut y: u32) -> u32 {
    let mut key = 0;
    for bit in (0..16).rev() {
        let a = (x >> bit) & 1;
        let b = (y >> bit) & 1;
        key = (key << 2) | ((3 * a) ^ b);
        if b == 0 {
            if a == 1 {
                x = 65535 - x;
                y = 65535 - y;
            }
            std::mem::swap(&mut x, &mut y);
        }
    }
    key
}

fn quantize(value: f64, min: f64, max: f64) -> u32 {
    ((value - min) * 65535.0 / (max - min).max(1e-12)).round_ties_even() as u32
}

fn coordinate(batch: &RecordBatch, path: &Value) -> Result<Float64Array> {
    let names = path.as_array().ok_or("invalid covering.bbox path")?;
    let (first, rest) = names.split_first().ok_or("empty covering.bbox path")?;
    let mut col = batch
        .column_by_name(first.as_str().ok_or("invalid bbox column")?)
        .ok_or_else(|| format!("missing bbox column: {path}"))?;
    for field in rest {
        let array = col
            .as_any()
            .downcast_ref::<StructArray>()
            .ok_or("expected bbox struct")?;
        col = array
            .column_by_name(field.as_str().ok_or("invalid bbox field")?)
            .ok_or_else(|| format!("missing bbox field: {path}"))?;
    }
    if let Some(arr) = col.as_any().downcast_ref::<Float64Array>() {
        return Ok(arr.clone());
    }
    if let Some(arr) = col.as_any().downcast_ref::<Float32Array>() {
        return Ok(arr.iter().map(|v| v.map(f64::from)).collect());
    }
    Err(format!("expected float bbox coordinate: {path}").into())
}

fn centers(batch: &RecordBatch, primary: &str, geo: &Value) -> Result<Vec<Option<[f64; 2]>>> {
    let geometry = batch
        .column_by_name(primary)
        .ok_or("missing primary column")?;
    let info = &geo["columns"][primary];
    let bbox = &info["covering"]["bbox"];
    if bbox.is_null() {
        return wkb::centers(geometry.as_ref(), info);
    }
    let xmin = coordinate(batch, &bbox["xmin"])?;
    let xmax = coordinate(batch, &bbox["xmax"])?;
    let ymin = coordinate(batch, &bbox["ymin"])?;
    let ymax = coordinate(batch, &bbox["ymax"])?;
    (0..batch.num_rows())
        .map(|i| {
            if geometry.is_null(i) || [&xmin, &xmax, &ymin, &ymax].iter().any(|a| a.is_null(i)) {
                return Ok(None);
            }
            let x = xmin.value(i).midpoint(xmax.value(i));
            let y = ymin.value(i).midpoint(ymax.value(i));
            if !x.is_finite() || !y.is_finite() {
                return Err("non-finite bbox coordinate".into());
            }
            Ok(Some([x, y]))
        })
        .collect()
}

fn permutation(
    batches: &[&RecordBatch],
    primary: &str,
    geo: &Value,
) -> Result<Vec<(usize, usize)>> {
    let mut lo = [f64::INFINITY; 2];
    let mut hi = [f64::NEG_INFINITY; 2];
    let mut points = Vec::new();
    for (i, batch) in batches.iter().enumerate() {
        for (j, point) in centers(batch, primary, geo)?.into_iter().enumerate() {
            if let Some(p) = point {
                for k in 0..2 {
                    lo[k] = lo[k].min(p[k]);
                    hi[k] = hi[k].max(p[k]);
                }
            }
            points.push((point, (i, j)));
        }
    }
    let mut keys: Vec<_> = points
        .into_iter()
        .map(|(p, index)| {
            let key = p.map_or(u64::MAX, |[x, y]| {
                hilbert(quantize(x, lo[0], hi[0]), quantize(y, lo[1], hi[1])) as u64
            });
            (key, index)
        })
        .collect();
    // The original batch and row break ties, including empty geometries.
    keys.sort_unstable();
    Ok(keys.into_iter().map(|(_, index)| index).collect())
}

/// Write a new file atomically, never replacing the input or an existing destination.
pub fn rewrite(input: &Path, output: &Path, sort: Sort, group_size: usize) -> Result<Report> {
    if group_size == 0 {
        return Err("row group size must be positive".into());
    }
    if output.try_exists()? {
        return Err(format!("output already exists: {}", output.display()).into());
    }
    let builder = ParquetRecordBatchReaderBuilder::try_new(File::open(input)?)?;
    let meta = builder.metadata().file_metadata();
    let rows = meta.num_rows();
    let kv: Vec<_> = meta
        .key_value_metadata()
        .into_iter()
        .flatten()
        .filter(|pair| pair.key != "ARROW:schema")
        .cloned()
        .collect();
    let json = kv
        .iter()
        .find(|pair| pair.key == "geo")
        .and_then(|pair| pair.value.as_deref())
        .ok_or("missing GeoParquet geo metadata")?;
    let geo: Value = serde_json::from_str(json)?;
    let primary = geo["primary_column"]
        .as_str()
        .ok_or("missing primary_column")?;
    if !geo["columns"][primary].is_object() || builder.schema().index_of(primary).is_err() {
        return Err("invalid GeoParquet primary column".into());
    }
    let props = WriterProperties::builder()
        .set_compression(Compression::ZSTD(ZstdLevel::try_new(3)?))
        .set_max_row_group_row_count(Some(group_size))
        .set_key_value_metadata(Some(kv))
        .build();
    let mut temp = NamedTempFile::new_in(output.parent().unwrap_or(Path::new(".")))?;
    let mut writer =
        ArrowWriter::try_new(temp.as_file_mut(), builder.schema().clone(), Some(props))?;
    let reader = builder.with_batch_size(8192).build()?;
    match sort {
        Sort::None => {
            for batch in reader {
                writer.write(&batch?)?;
            }
        }
        Sort::Hilbert => {
            let data = reader.collect::<std::result::Result<Vec<_>, _>>()?;
            let batches: Vec<_> = data.iter().collect();
            let indices = permutation(&batches, primary, &geo)?;
            for chunk in indices.chunks(8192) {
                writer.write(&interleave_record_batch(&batches, chunk)?)?;
            }
        }
    }
    let result = writer.close()?;
    if result.file_metadata().num_rows() != rows {
        return Err("unexpected output row count".into());
    }
    temp.persist_noclobber(output)?;
    Ok(Report {
        rows,
        groups: result.num_row_groups(),
    })
}

mod wkb;
