//! Pull-based adapters. A database cursor may stay on the calling thread.
use crate::Result;
use amenonu_spatial_core::{Cell, Dataset, Point, Sample};
use std::io::{BufRead, Read, Write};

pub trait PointSource {
    /// Return None only at EOF. Return an error on transport or decoding failure.
    fn next_point(&mut self) -> Result<Option<Point>>;
    fn next_sample(&mut self) -> Result<Option<Sample>> {
        Ok(self.next_point()?.map(Sample::from))
    }
    fn position(&self, ordinal: u64) -> u64 {
        ordinal
    }
    fn location(&self, ordinal: u64) -> String {
        format!("record {ordinal}")
    }
}

/// Adapter for fallible, lazy row iterators (for example a database cursor).
pub struct Rows<I>(pub I);
impl<I: Iterator<Item = Result<Point>>> PointSource for Rows<I> {
    fn next_point(&mut self) -> Result<Option<Point>> {
        self.0.next().transpose()
    }
}

/// Sink implementations can use a transaction or a staging file.
pub trait CellSink {
    fn preflight(&mut self) -> Result<()> {
        Ok(())
    }
    fn begin(&mut self, header: &Dataset) -> Result<()>;
    fn cell(&mut self, cell: &Cell) -> Result<()>;
    fn commit(&mut self) -> Result<()>;
    fn abort(&mut self);
}

pub struct Ndjson<R> {
    reader: R,
    line: String,
    number: u64,
    limit: usize,
}
impl<R: BufRead> Ndjson<R> {
    pub fn new(reader: R, limit: usize) -> Result<Self> {
        if !(1..=16 * 1024 * 1024).contains(&limit) {
            return Err("line limit must be 1..16777216 bytes".into());
        }
        Ok(Self {
            reader,
            line: String::new(),
            number: 0,
            limit,
        })
    }
}
impl<R: BufRead> Ndjson<R> {
    fn read_record<T>(
        &mut self,
        parse: impl Fn(&str) -> std::result::Result<T, String>,
    ) -> Result<Option<T>> {
        loop {
            self.line.clear();
            let n = self
                .reader
                .by_ref()
                .take(self.limit as u64 + 1)
                .read_line(&mut self.line)?;
            if n == 0 {
                return Ok(None);
            }
            self.number += 1;
            if n > self.limit {
                return Err(format!("line {} exceeds {} bytes", self.number, self.limit).into());
            }
            if self.line.trim().is_empty() {
                continue;
            }
            return parse(&self.line)
                .map(Some)
                .map_err(|e| format!("line {}: {e}", self.number).into());
        }
    }
}
impl<R: BufRead> PointSource for Ndjson<R> {
    fn next_point(&mut self) -> Result<Option<Point>> {
        self.read_record(Point::from_json)
    }
    fn next_sample(&mut self) -> Result<Option<Sample>> {
        self.read_record(Sample::from_json)
    }
    fn position(&self, _: u64) -> u64 {
        self.number
    }
    fn location(&self, row: u64) -> String {
        format!("line {row}")
    }
}

/// Streams Grid 1.0 without constructing a vector of output cells.
/// Bytes already written to a stream cannot be recalled.
pub struct GridJson<W> {
    writer: W,
    first: bool,
}
impl<W: Write> GridJson<W> {
    pub fn new(writer: W) -> Self {
        Self {
            writer,
            first: true,
        }
    }
}
impl<W: Write> CellSink for GridJson<W> {
    fn begin(&mut self, header: &Dataset) -> Result<()> {
        self.first = true;
        let mut fields = serde_json::to_value(header)?;
        let map = fields.as_object_mut().ok_or("invalid Grid header")?;
        map.remove("cells");
        self.writer.write_all(b"{")?;
        for (name, value) in map {
            serde_json::to_writer(&mut self.writer, name)?;
            self.writer.write_all(b":")?;
            serde_json::to_writer(&mut self.writer, value)?;
            self.writer.write_all(b",")?;
        }
        self.writer.write_all(b"\"cells\":[")?;
        Ok(())
    }
    fn cell(&mut self, cell: &Cell) -> Result<()> {
        if !self.first {
            self.writer.write_all(b",")?
        }
        self.first = false;
        serde_json::to_writer(&mut self.writer, cell)?;
        Ok(())
    }
    fn commit(&mut self) -> Result<()> {
        self.writer.write_all(b"]}\n")?;
        self.writer.flush()?;
        Ok(())
    }
    fn abort(&mut self) {}
}
