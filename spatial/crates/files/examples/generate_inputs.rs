//! Generate equivalent point files in an output directory. Repeat in bounded chunks.
use amenonu_spatial_pipeline::Result;
use arrow_array::{ArrayRef, BinaryArray, Float64Array, Int64Array, RecordBatch};
use parquet::{
    arrow::ArrowWriter,
    basic::Compression,
    file::{metadata::KeyValue, properties::WriterProperties},
};
use serde_json::json;
use std::{
    env,
    fs::File,
    io::{BufWriter, Write},
    path::PathBuf,
    sync::Arc,
};
fn main() -> Result<()> {
    let dir = PathBuf::from(env::args_os().nth(1).ok_or("expected output directory")?);
    let repeats: usize = env::args().nth(2).unwrap_or_else(|| "1".into()).parse()?;
    let rows: Vec<amenonu_spatial_core::Point> = include_str!("../../../examples/points.ndjson")
        .lines()
        .map(serde_json::from_str)
        .collect::<serde_json::Result<_>>()?;
    let mut csv = BufWriter::new(File::create(dir.join("points.csv"))?);
    let mut geo = BufWriter::new(File::create(dir.join("points.geojson"))?);
    writeln!(csv, "lon,lat,value,timeMs")?;
    writeln!(geo, r#"{{"type":"FeatureCollection","features":["#)?;
    let mut writers: [Option<ArrowWriter<File>>; 2] = [None, None];
    for start in (0..repeats).step_by(2048) {
        let mut x = vec![];
        let mut y = vec![];
        let mut values = vec![];
        let mut times = vec![];
        let mut wkb = vec![];
        for i in start..repeats.min(start + 2048) {
            for p in &rows {
                let lon = p.lon + (i % 500) as f64 * 0.0001;
                let lat = p.lat + ((i / 500) % 500) as f64 * 0.0001;
                let t = p.time_ms.ok_or("missing time")?;
                writeln!(
                    csv,
                    "{lon},{lat},{},{t}",
                    p.value.map(|v| v.to_string()).unwrap_or_default()
                )?;
                if start != 0 || !x.is_empty() {
                    writeln!(geo, ",")?
                }
                write!(
                    geo,
                    "{}",
                    json!({"type":"Feature","properties":{"value":p.value,"timeMs":t},"geometry":{"type":"Point","coordinates":[lon,lat]}})
                )?;
                let mut bytes = vec![1, 1, 0, 0, 0];
                bytes.extend(lon.to_le_bytes());
                bytes.extend(lat.to_le_bytes());
                wkb.push(bytes);
                x.push(lon);
                y.push(lat);
                values.push(p.value);
                times.push(t);
            }
        }
        let v: ArrayRef = Arc::new(Float64Array::from(values));
        let t: ArrayRef = Arc::new(Int64Array::from(times));
        let batches = [
            RecordBatch::try_from_iter([
                ("lon", Arc::new(Float64Array::from(x)) as ArrayRef),
                ("lat", Arc::new(Float64Array::from(y))),
                ("value", v.clone()),
                ("timeMs", t.clone()),
            ])?,
            RecordBatch::try_from_iter([
                (
                    "geometry",
                    Arc::new(BinaryArray::from_iter_values(wkb)) as ArrayRef,
                ),
                ("value", v),
                ("timeMs", t),
            ])?,
        ];
        for (i, b) in batches.into_iter().enumerate() {
            if writers[i].is_none() {
                let meta = json!({"version":"1.1.0","primary_column":"geometry","columns":{"geometry":{"encoding":"WKB","geometry_types":["Point"]}}});
                let props = WriterProperties::builder()
                    .set_compression(Compression::SNAPPY)
                    .set_key_value_metadata(
                        (i == 1).then(|| vec![KeyValue::new("geo".into(), Some(meta.to_string()))]),
                    )
                    .build();
                let file = File::create(dir.join(["points.parquet", "points.geoparquet"][i]))?;
                writers[i] = Some(ArrowWriter::try_new(file, b.schema(), Some(props))?);
            }
            let writer = writers[i].as_mut().unwrap();
            writer.write(&b)?;
            writer.flush()?;
        }
    }
    for w in writers.into_iter().flatten() {
        w.close()?;
    }
    writeln!(geo, "\n]}}")?;
    csv.flush()?;
    geo.flush()?;
    Ok(())
}
