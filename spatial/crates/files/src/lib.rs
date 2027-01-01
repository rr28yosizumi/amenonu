//! File adapters for the Amenonu Spatial PointSource interface.
mod columnar;
mod csv_input;
mod geojson;
pub mod optimize;
pub use columnar::ParquetSource;
pub use csv_input::CsvSource;
pub use geojson::GeoJsonSource;

use amenonu_spatial_pipeline::{Ndjson, PointSource, Result};
use std::{
    fs::File,
    io::{self, BufReader, Read},
    path::Path,
    str::FromStr,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format {
    Ndjson,
    Csv,
    GeoJson,
    Parquet,
    GeoParquet,
}
impl FromStr for Format {
    type Err = String;
    fn from_str(s: &str) -> std::result::Result<Self, String> {
        Ok(match s.to_ascii_lowercase().as_str() {
            "ndjson" | "jsonl" => Self::Ndjson,
            "csv" => Self::Csv,
            "geojson" => Self::GeoJson,
            "parquet" => Self::Parquet,
            "geoparquet" => Self::GeoParquet,
            _ => return Err(format!("unknown input format: {s}")),
        })
    }
}
impl Format {
    pub fn infer(path: &Path) -> Self {
        path.extension()
            .and_then(|s| s.to_str())
            .and_then(|s| s.parse().ok())
            .unwrap_or(Self::Ndjson)
    }
}
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Columns {
    pub lon: Option<String>,
    pub lat: Option<String>,
    pub value: Option<String>,
    pub time: Option<String>,
    pub geometry: Option<String>,
}
impl Columns {
    fn validate(&self, geometry: bool) -> Result<()> {
        if geometry && (self.lon.is_some() || self.lat.is_some()) {
            return Err("geometry inputs do not accept lon/lat columns".into());
        }
        if !geometry && self.geometry.is_some() {
            return Err("geometry column requires GeoParquet".into());
        }
        let mut names = vec![
            self.value.as_deref().unwrap_or("value"),
            self.time.as_deref().unwrap_or("timeMs"),
        ];
        if !geometry {
            names.extend([
                self.lon.as_deref().unwrap_or("lon"),
                self.lat.as_deref().unwrap_or("lat"),
            ]);
        }
        if let Some(ref g) = self.geometry {
            names.push(g)
        }
        names.sort_unstable();
        if names.iter().any(|n| n.trim().is_empty()) || names.windows(2).any(|w| w[0] == w[1]) {
            return Err("expected distinct non-empty column names".into());
        }
        Ok(())
    }
}

fn field(names: &[&str], name: &str, required: bool) -> Result<Option<usize>> {
    let mut found = names.iter().enumerate().filter(|(_, s)| **s == name);
    let pos = found.next().map(|(i, _)| i);
    if found.next().is_some() {
        return Err(format!("ambiguous column: {name}").into());
    }
    if required && pos.is_none() {
        return Err(format!("missing column: {name}").into());
    }
    Ok(pos)
}
struct Attributes {
    value: Option<usize>,
    time: Option<usize>,
}
impl Attributes {
    fn resolve(names: &[&str], c: &Columns) -> Result<Self> {
        Ok(Self {
            value: field(
                names,
                c.value.as_deref().unwrap_or("value"),
                c.value.is_some(),
            )?,
            time: field(
                names,
                c.time.as_deref().unwrap_or("timeMs"),
                c.time.is_some(),
            )?,
        })
    }
}
fn coords(names: &[&str], c: &Columns) -> Result<(usize, usize)> {
    Ok((
        field(names, c.lon.as_deref().unwrap_or("lon"), true)?.ok_or("missing longitude")?,
        field(names, c.lat.as_deref().unwrap_or("lat"), true)?.ok_or("missing latitude")?,
    ))
}

/// Open text files or stdin ("-"). Parquet needs random access. A Parquet
/// footer with a geo key always selects geometry mode.
pub fn open(
    path: &Path,
    format: Format,
    columns: Columns,
    batch_size: usize,
    max_line_bytes: usize,
) -> Result<Box<dyn PointSource>> {
    open_with_vertical(path, format, columns, batch_size, max_line_bytes, false)
}
/// Vertical input uses altitudeM in metres, or the third geometry coordinate.
pub fn open_with_vertical(
    path: &Path,
    format: Format,
    columns: Columns,
    batch_size: usize,
    max_line_bytes: usize,
    vertical: bool,
) -> Result<Box<dyn PointSource>> {
    if vertical
        && [
            &columns.value,
            &columns.time,
            &columns.lon,
            &columns.lat,
            &columns.geometry,
        ]
        .iter()
        .any(|name| name.as_deref() == Some("altitudeM"))
    {
        return Err("altitudeM is reserved for vertical input".into());
    }
    let stdin = path == Path::new("-");
    if matches!(format, Format::Parquet | Format::GeoParquet) {
        if stdin {
            return Err("Parquet requires a seekable file".into());
        }
        return Ok(Box::new(ParquetSource::with_vertical(
            File::open(path)?,
            columns,
            batch_size,
            format == Format::GeoParquet,
            vertical,
        )?));
    }
    let stream: Box<dyn Read + Send> = if stdin {
        Box::new(io::stdin())
    } else {
        Box::new(File::open(path)?)
    };
    let reader = BufReader::new(stream);
    match format {
        Format::Ndjson => {
            if columns != Columns::default() {
                return Err("NDJSON uses fixed lon, lat, value, timeMs fields".into());
            }
            Ok(Box::new(Ndjson::new(reader, max_line_bytes)?))
        }
        Format::Csv => Ok(Box::new(CsvSource::with_vertical(
            reader, columns, vertical,
        )?)),
        Format::GeoJson => Ok(Box::new(GeoJsonSource::new(reader, columns)?)),
        _ => unreachable!(),
    }
}

mod output;
pub use output::{FileSink, OutputFormat};
