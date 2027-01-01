//! Deterministic point stream spanning four time bins and four height bands.
use std::io::{self, Write};
fn main() -> io::Result<()> {
    let mut w = io::BufWriter::new(io::stdout().lock());
    for i in 0..1_000_000u64 {
        let site = i % 1000;
        let lon = 139.70 + (site % 50) as f64 * 0.002;
        let lat = 35.6 + (site / 50) as f64 * 0.002;
        let t = 1735689600000u64 + (i / 1000 % 4) * 900000;
        let z = (i / 4000 % 4) as i32 * 10 - 9;
        writeln!(
            w,
            r#"{{"lon":{lon},"lat":{lat},"timeMs":{t},"altitudeM":{z},"value":1}}"#
        )?;
    }
    w.flush()
}
