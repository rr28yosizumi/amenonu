//! Bounds for the ISO WKB types supported by GeoParquet 1.x without a covering.
use amenonu_spatial_pipeline::Result;
use arrow_array::{Array, BinaryArray, LargeBinaryArray};
use serde_json::Value;

#[derive(Default)]
struct Bounds(Option<[f64; 4]>);

fn take<const N: usize>(bytes: &mut &[u8], little: bool) -> Result<[u8; N]> {
    let mut part = [0; N];
    std::io::Read::read_exact(bytes, &mut part).map_err(|_| "truncated WKB geometry")?;
    if !little {
        part.reverse();
    }
    Ok(part)
}

fn count(bytes: &mut &[u8], little: bool) -> Result<u32> {
    Ok(u32::from_le_bytes(take(bytes, little)?))
}

impl Bounds {
    fn geometry(&mut self, bytes: &mut &[u8], depth: u8) -> Result<()> {
        if depth > 32 {
            return Err("too many nested WKB geometries".into());
        }
        let little = match take::<1>(bytes, true)?[0] {
            0 => false,
            1 => true,
            _ => return Err("invalid WKB byte order".into()),
        };
        let code = count(bytes, little)?;
        let extra = match code / 1000 {
            0 => 0,
            1 | 2 => 1,
            3 => 2,
            _ => return Err("invalid WKB dimension".into()),
        };
        let kind = code % 1000;
        if (4..=7).contains(&kind) {
            for _ in 0..count(bytes, little)? {
                self.geometry(bytes, depth + 1)?;
            }
            return Ok(());
        }
        let rings = match kind {
            1 | 2 => 1,
            3 => count(bytes, little)?,
            _ => return Err("unsupported WKB geometry".into()),
        };
        for _ in 0..rings {
            let n = if kind == 1 { 1 } else { count(bytes, little)? };
            for _ in 0..n {
                let x = f64::from_le_bytes(take(bytes, little)?);
                let y = f64::from_le_bytes(take(bytes, little)?);
                for _ in 0..extra {
                    take::<8>(bytes, little)?;
                }
                if kind == 1 && x.is_nan() && y.is_nan() {
                    continue;
                }
                if !x.is_finite() || !y.is_finite() {
                    return Err("invalid WKB coordinate".into());
                }
                let b = self.0.get_or_insert([x, y, x, y]);
                b[0] = b[0].min(x);
                b[1] = b[1].min(y);
                b[2] = b[2].max(x);
                b[3] = b[3].max(y);
            }
        }
        Ok(())
    }
}

fn center(mut bytes: &[u8]) -> Result<Option<[f64; 2]>> {
    let mut bounds = Bounds::default();
    bounds.geometry(&mut bytes, 0)?;
    if !bytes.is_empty() {
        return Err("trailing bytes in WKB".into());
    }
    Ok(bounds.0.map(|[a, b, c, d]| [a.midpoint(c), b.midpoint(d)]))
}

pub(super) fn centers(column: &dyn Array, info: &Value) -> Result<Vec<Option<[f64; 2]>>> {
    if info["encoding"] != "WKB" {
        return Err("Hilbert sort requires covering.bbox or WKB".into());
    }
    let parse = |v: Option<&[u8]>| v.map_or(Ok(None), center);
    if let Some(a) = column.as_any().downcast_ref::<BinaryArray>() {
        return a.iter().map(parse).collect();
    }
    if let Some(a) = column.as_any().downcast_ref::<LargeBinaryArray>() {
        return a.iter().map(parse).collect();
    }
    Err("WKB must be binary".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mixed_endian_collection_and_truncated_coordinates() {
        // Little-endian GeometryCollection with one big-endian LineString Z.
        let mut bytes = vec![1, 7, 0, 0, 0, 1, 0, 0, 0, 0];
        bytes.extend(1002u32.to_be_bytes());
        bytes.extend(3u32.to_be_bytes());
        for n in [1.0f64, 10., 45., 9., 4., -8., 6., 7., 100.] {
            bytes.extend(n.to_be_bytes());
        }
        assert_eq!(center(&bytes).unwrap(), Some([5., 7.]));
        bytes.pop();
        assert!(center(&bytes).is_err());
        assert_eq!(center(&[1, 3, 0, 0, 0, 0, 0, 0, 0]).unwrap(), None);
    }
}
