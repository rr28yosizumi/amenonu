use super::{Cancellation, CellSink, Options, PointSource, Report, Result};
use amenonu_spatial_core::{
    Bin, CUBE_VERSION, Cell, CellKey, CubeConfig, CubeMapper, Dataset, Voxel,
};
use std::io::Write;

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub(super) struct Key(pub CellKey, pub Option<Bin>);
pub(super) fn bin_prefix(bin: Bin) -> String {
    format!("{:010}{:010}", bin.time, bin.z)
}
fn encode_bin(bin: Bin, id: impl std::fmt::Display) -> String {
    let mut encoded = bin_prefix(bin);
    use std::fmt::Write;
    write!(encoded, "{id}").expect("writing to String cannot fail");
    encoded
}
fn decode_bin(id: &str) -> Result<(Bin, &str)> {
    let (time, rest) = id.split_at_checked(10).ok_or("invalid cube key")?;
    let (z, cell) = rest.split_at_checked(10).ok_or("invalid cube key")?;
    Ok((
        Bin {
            time: time.parse()?,
            z: z.parse()?,
        },
        cell,
    ))
}
impl Key {
    pub(super) fn id(self) -> String {
        match self.1 {
            None => self.0.id(),
            // Fixed-width keys give SQLite and in-memory sort identical numeric order.
            Some(b) => encode_bin(b, self.0),
        }
    }
}
struct CubeJson<'a, W> {
    writer: W,
    config: &'a CubeConfig,
    first: bool,
}
impl<W: Write> CellSink for CubeJson<'_, W> {
    fn begin(&mut self, _: &Dataset) -> Result<()> {
        write!(
            self.writer,
            "{{\"schemaVersion\":\"{CUBE_VERSION}\",\"config\":"
        )?;
        serde_json::to_writer(&mut self.writer, self.config)?;
        self.writer.write_all(b",\"cells\":[")?;
        Ok(())
    }
    fn cell(&mut self, c: &Cell) -> Result<()> {
        if !self.first {
            self.writer.write_all(b",")?
        }
        self.first = false;
        let (bin, id) = decode_bin(&c.id)?;
        let voxel = Voxel {
            time_index: bin.time,
            z_index: bin.z,
            id: id.into(),
            value: c.value,
        };
        serde_json::to_writer(&mut self.writer, &voxel)?;
        Ok(())
    }
    fn commit(&mut self) -> Result<()> {
        self.writer.write_all(b"]}\n")?;
        self.writer.flush()?;
        Ok(())
    }
    fn abort(&mut self) {}
}
pub fn run_cube(
    config: &CubeConfig,
    source: &mut dyn PointSource,
    writer: impl Write,
    options: &Options,
    cancel: &Cancellation,
) -> Result<Report> {
    let mapper = CubeMapper::new(config)?;
    let mut sink = CubeJson {
        writer,
        config,
        first: true,
    };
    super::execute(
        config.dataset.clone(),
        source,
        &mut sink,
        options,
        cancel,
        Some(mapper),
    )
}

#[test]
fn bin_keys_roundtrip() {
    for time in [0, 1, u32::MAX] {
        let bin = Bin {
            time,
            z: u32::MAX - time,
        };
        for id in ["-1,2", "53394611", "8a2f5a32d95ffff"] {
            assert_eq!(decode_bin(&encode_bin(bin, id)).unwrap(), (bin, id));
        }
    }
    assert!(decode_bin("short").is_err());
}
