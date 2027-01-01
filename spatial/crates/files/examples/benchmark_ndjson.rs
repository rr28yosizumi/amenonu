//! Convert generated CSV input to equivalent NDJSON for browser benchmarks.
use amenonu_spatial_files::{Columns, CsvSource};
use amenonu_spatial_pipeline::{PointSource, Result};
use std::io::{self, BufWriter, Write};

fn main() -> Result<()> {
    let mut input = CsvSource::new(io::stdin().lock(), Columns::default())?;
    let mut output = BufWriter::new(io::stdout().lock());
    while let Some(p) = input.next_point()? {
        let row = serde_json::json!({
            "lon": p.lon, "lat": p.lat, "value": p.value, "timeMs": p.time_ms
        });
        writeln!(output, "{row}")?;
    }
    output.flush()?;
    Ok(())
}
