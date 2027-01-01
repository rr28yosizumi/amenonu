use amenonu_spatial_core::{Cell, Dataset, Grid};
use amenonu_spatial_pipeline::{CellSink, Result};
use arrow_array::{ArrayRef, BinaryArray, Float64Array, RecordBatch, StringArray};
use arrow_schema::{DataType, Field, Schema};
use parquet::{
    arrow::ArrowWriter,
    basic::Compression,
    file::{metadata::KeyValue, properties::WriterProperties},
};
use std::{
    fs::File,
    io::{BufWriter, Write},
    path::{Path, PathBuf},
    sync::Arc,
};
use tempfile::NamedTempFile;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum OutputFormat {
    Csv,
    GeoJson,
    Parquet,
    GeoParquet,
}
impl std::str::FromStr for OutputFormat {
    type Err = String;
    fn from_str(s: &str) -> std::result::Result<Self, String> {
        match s.to_ascii_lowercase().as_str() {
            "csv" => Ok(Self::Csv),
            "geojson" => Ok(Self::GeoJson),
            "parquet" => Ok(Self::Parquet),
            "geoparquet" => Ok(Self::GeoParquet),
            _ => Err("expected csv, geojson, parquet or geoparquet output".into()),
        }
    }
}

struct ColumnWriter {
    schema: Arc<Schema>,
    writer: ArrowWriter<File>,
    grid: Option<Grid>,
    ids: Vec<String>,
    values: Vec<Option<f64>>,
    shapes: Vec<Vec<u8>>,
}
impl ColumnWriter {
    fn new(file: File, header: &Dataset, geo: bool) -> Result<Self> {
        let mut fields = vec![
            Field::new("cell_id", DataType::Utf8, false),
            Field::new("value", DataType::Float64, true),
        ];
        let mut metadata = vec![KeyValue::new(
            "atlas:grid".into(),
            Some(serde_json::to_string(header)?),
        )];
        if geo {
            fields.push(Field::new("geometry", DataType::Binary, false));
            let spec = serde_json::json!({"version":"1.1.0","primary_column":"geometry","columns":{"geometry":{"encoding":"WKB","geometry_types":[]}}});
            metadata.push(KeyValue::new("geo".into(), Some(spec.to_string())));
        }
        let props = WriterProperties::builder()
            .set_compression(Compression::SNAPPY)
            .set_key_value_metadata(Some(metadata))
            .build();
        let schema = Arc::new(Schema::new(fields));
        let writer = ArrowWriter::try_new(file, schema.clone(), Some(props))?;
        Ok(Self {
            schema,
            writer,
            grid: geo.then_some(header.grid),
            ids: vec![],
            values: vec![],
            shapes: vec![],
        })
    }
    fn push(&mut self, c: &Cell) -> Result<()> {
        if let Some(grid) = self.grid {
            self.shapes.push(grid.outline(&c.id)?.wkb())
        }
        self.ids.push(c.id.clone());
        self.values.push(c.value);
        if self.ids.len() >= 4096 {
            self.flush()?
        }
        Ok(())
    }
    fn flush(&mut self) -> Result<()> {
        if self.ids.is_empty() {
            return Ok(());
        }
        let mut cols: Vec<ArrayRef> = vec![
            Arc::new(StringArray::from_iter_values(&self.ids)),
            Arc::new(Float64Array::from(std::mem::take(&mut self.values))),
        ];
        if self.grid.is_some() {
            cols.push(Arc::new(BinaryArray::from_iter_values(&self.shapes)))
        }
        self.writer
            .write(&RecordBatch::try_new(self.schema.clone(), cols)?)?;
        self.writer.flush()?;
        self.ids.clear();
        self.shapes.clear();
        Ok(())
    }
}
enum Encoder {
    Csv(Box<csv::Writer<File>>, String),
    GeoJson(BufWriter<File>, Grid, bool),
    Parquet(Box<ColumnWriter>),
}

/// Stages output on the same filesystem. Existing paths are never replaced.
pub struct FileSink {
    path: PathBuf,
    format: OutputFormat,
    encoder: Option<Encoder>,
    temp: Option<NamedTempFile>,
}
impl FileSink {
    pub fn new(path: impl Into<PathBuf>, format: OutputFormat) -> Self {
        Self {
            path: path.into(),
            format,
            temp: None,
            encoder: None,
        }
    }
}
impl CellSink for FileSink {
    fn preflight(&mut self) -> Result<()> {
        if self.path.try_exists()? {
            return Err("output already exists".into());
        }
        if let Some(dir) = self.path.parent().filter(|p| !p.as_os_str().is_empty())
            && !dir.is_dir()
        {
            return Err("invalid output directory".into());
        }
        Ok(())
    }
    fn begin(&mut self, h: &Dataset) -> Result<()> {
        if self.temp.is_some() {
            return Err("sink already started".into());
        }
        if self.path.try_exists()? {
            return Err("output already exists".into());
        }
        let dir = self
            .path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        let temp = NamedTempFile::new_in(dir)?;
        let f = temp.as_file().try_clone()?;
        let encoder = match self.format {
            OutputFormat::Csv => {
                let mut w = csv::Writer::from_writer(f);
                w.write_record(["cell_id", "value", "grid_json"])?;
                Encoder::Csv(Box::new(w), serde_json::to_string(h)?)
            }
            OutputFormat::GeoJson => {
                let mut w = BufWriter::new(f);
                w.write_all(br#"{"type":"FeatureCollection","atlas:grid":"#)?;
                serde_json::to_writer(&mut w, h)?;
                w.write_all(br#","features":["#)?;
                Encoder::GeoJson(w, h.grid, true)
            }
            format => Encoder::Parquet(Box::new(ColumnWriter::new(
                f,
                h,
                format == OutputFormat::GeoParquet,
            )?)),
        };
        self.temp = Some(temp);
        self.encoder = Some(encoder);
        Ok(())
    }
    fn cell(&mut self, c: &Cell) -> Result<()> {
        match self.encoder.as_mut().ok_or("sink not started")? {
            Encoder::Csv(w, h) => w.write_record([
                &c.id,
                &c.value.map(|n| n.to_string()).unwrap_or_default(),
                h,
            ])?,
            Encoder::GeoJson(w, g, first) => {
                if !*first {
                    w.write_all(b",")?
                }
                *first = false;
                let feature = serde_json::json!({"type":"Feature","id":c.id,"properties":{"cell_id":c.id,"value":c.value},"geometry":g.outline(&c.id)?.geojson()});
                serde_json::to_writer(w, &feature)?;
            }
            Encoder::Parquet(w) => w.push(c)?,
        }
        Ok(())
    }
    fn commit(&mut self) -> Result<()> {
        match self.encoder.take().ok_or("sink not started")? {
            Encoder::Csv(mut w, _) => w.flush()?,
            Encoder::GeoJson(mut w, ..) => {
                w.write_all(b"]}\n")?;
                w.flush()?;
            }
            Encoder::Parquet(mut w) => {
                w.flush()?;
                w.writer.close()?;
            }
        }
        let temp = self.temp.take().ok_or("missing staging file")?;
        temp.as_file().sync_all()?;
        temp.persist_noclobber(&self.path).map_err(|e| e.error)?;
        Ok(())
    }
    fn abort(&mut self) {
        self.encoder = None;
        self.temp = None;
    }
}
