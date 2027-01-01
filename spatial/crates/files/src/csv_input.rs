use super::{Attributes, Columns, coords};
use amenonu_spatial_core::{Point, Sample};
use amenonu_spatial_pipeline::{PointSource, Result};
use csv::{Reader, ReaderBuilder, StringRecord, Trim};
use std::io::Read;

pub struct CsvSource<R> {
    reader: Reader<R>,
    row: StringRecord,
    xy: (usize, usize),
    attrs: Attributes,
    line: u64,
    altitude: Option<usize>,
}
impl<R: Read> CsvSource<R> {
    pub fn new(reader: R, columns: Columns) -> Result<Self> {
        Self::with_vertical(reader, columns, false)
    }
    pub(super) fn with_vertical(reader: R, columns: Columns, vertical: bool) -> Result<Self> {
        columns.validate(false)?;
        let mut reader = ReaderBuilder::new().trim(Trim::All).from_reader(reader);
        let names: Vec<_> = reader.headers()?.iter().collect();
        let xy = coords(&names, &columns)?;
        let attrs = Attributes::resolve(&names, &columns)?;
        let altitude = if vertical {
            super::field(&names, "altitudeM", true)?
        } else {
            None
        };
        Ok(Self {
            altitude,
            reader,
            xy,
            attrs,
            row: StringRecord::new(),
            line: 1,
        })
    }
    fn point(&self) -> Result<Point> {
        let optional = |i: Option<usize>| {
            i.and_then(|i| self.row.get(i))
                .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("null"))
        };
        Ok(Point {
            lon: self.row[self.xy.0]
                .parse()
                .map_err(|_| "invalid longitude")?,
            lat: self.row[self.xy.1]
                .parse()
                .map_err(|_| "invalid latitude")?,
            value: optional(self.attrs.value)
                .map(str::parse)
                .transpose()
                .map_err(|_| "invalid value")?,
            time_ms: optional(self.attrs.time)
                .map(str::parse)
                .transpose()
                .map_err(|_| "expected integer timeMs")?,
        })
    }
}
impl<R: Read> PointSource for CsvSource<R> {
    fn next_point(&mut self) -> Result<Option<Point>> {
        if !self.reader.read_record(&mut self.row)? {
            return Ok(None);
        }
        self.line = self.row.position().ok_or("missing CSV position")?.line();
        self.point()
            .map(Some)
            .map_err(|e| format!("CSV line {}: {e}", self.line).into())
    }
    fn next_sample(&mut self) -> Result<Option<Sample>> {
        let Some(point) = self.next_point()? else {
            return Ok(None);
        };
        let altitude_m = self
            .altitude
            .map(|i| self.row[i].parse::<f64>())
            .transpose()
            .map_err(|_| format!("CSV line {}: invalid altitudeM", self.line))?;
        Ok(Some(Sample { point, altitude_m }))
    }
    fn position(&self, _: u64) -> u64 {
        self.line
    }
    fn location(&self, line: u64) -> String {
        format!("CSV line {line}")
    }
}
