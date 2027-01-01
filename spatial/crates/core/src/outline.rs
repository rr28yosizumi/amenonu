//! Grid 1.0 cell outlines in longitude, latitude order.
use crate::Grid;
use std::f64::consts::TAU;
type Ring = Vec<[f64; 2]>;
pub struct Outline(Vec<Ring>);

fn rectangle(w: f64, s: f64, e: f64, n: f64) -> Ring {
    vec![[w, s], [e, s], [e, n], [w, n]]
}

fn mesh(id: &str) -> Ring {
    let b = id.as_bytes();
    let d = |i: usize| f64::from(b[i] - b'0');
    let mut col = (10. * d(2) + d(3)) * 80. + 10. * d(5) + d(7);
    let mut row = (10. * d(0) + d(1)) * 80. + 10. * d(4) + d(6);
    let mut unit = 1.;
    for &q in &b[8..] {
        unit *= 0.5;
        col += unit * f64::from((q - b'1') % 2);
        row += unit * f64::from((q - b'1') / 2);
    }
    rectangle(
        100. + col / 80.,
        row / 120.,
        100. + (col + unit) / 80.,
        (row + unit) / 120.,
    )
}

// Clip an unwrapped ring against one meridian.
fn clip(r: &Ring, edge: f64, west: bool) -> Ring {
    let mut out = vec![];
    let inside = |x: f64| if west { x >= edge } else { x <= edge };
    let Some(mut prev) = r.last().copied() else {
        return out;
    };
    for &p in r {
        if inside(prev[0]) != inside(p[0]) {
            let t = (edge - prev[0]) / (p[0] - prev[0]);
            out.push([edge, prev[1] + t * (p[1] - prev[1])]);
        }
        if inside(p[0]) {
            out.push(p)
        }
        prev = p;
    }
    out.dedup();
    out
}
impl Grid {
    pub fn outline(self, id: &str) -> Result<Outline, String> {
        self.validate()?;
        if !self.accepts(id) {
            return Err(format!("invalid cell id {id}"));
        }
        let ring = match self {
            Self::Square {
                center: [lon, lat],
                size,
                ..
            } => {
                let (x, y) = id.split_once(',').ok_or("invalid square")?;
                let x = x.parse::<f64>().map_err(|_| "invalid column")?;
                let y = y.parse::<f64>().map_err(|_| "invalid row")?;
                let step = size / (40_075_016.685_578_49 * lat.to_radians().cos());
                let north = |row: f64| {
                    (lat.to_radians().tan().asinh() + row * step * TAU)
                        .sinh()
                        .atan()
                        .to_degrees()
                };
                rectangle(
                    lon + (x - 0.5) * 360. * step,
                    north(y - 0.5),
                    lon + (x + 0.5) * 360. * step,
                    north(y + 0.5),
                )
            }
            Self::JisMesh { .. } => mesh(id),
            Self::H3 { .. } => {
                let index = id
                    .parse::<h3o::CellIndex>()
                    .map_err(|_| "invalid H3 cell")?;
                let mut ring = Ring::new();
                for v in index.boundary().iter() {
                    let mut lon = v.lng();
                    if let Some(p) = ring.last() {
                        lon += ((p[0] - lon) / 360.).round() * 360.;
                    }
                    ring.push([lon, v.lat()]);
                }
                // Close a polar ring along the pole instead of crossing the map.
                let [first, lat] = ring[0];
                let delta = ring[ring.len() - 1][0] - first;
                if delta.abs() > 180. {
                    let pole = 90. * lat.signum();
                    // Rotate at the antimeridian so the two halves do not
                    // share a spurious interior edge along the first vertex.
                    let turn = 360. * delta.signum();
                    let edge = 180. * delta.signum();
                    ring.push([first + turn, lat]);
                    let i = ring
                        .windows(2)
                        .position(|pair| (pair[0][0] - edge) * (pair[1][0] - edge) <= 0.)
                        .ok_or("missing polar seam")?;
                    let a = ring[i];
                    let b = ring[i + 1];
                    let t = (edge - a[0]) / (b[0] - a[0]);
                    let y = a[1] + t * (b[1] - a[1]);
                    let mut cap = vec![[-edge, y]];
                    cap.extend(
                        ring[i + 1..ring.len() - 1]
                            .iter()
                            .map(|p| [p[0] - turn, p[1]]),
                    );
                    cap.extend_from_slice(&ring[..=i]);
                    cap.extend([[edge, y], [edge, pole], [0., pole], [-edge, pole]]);
                    ring = cap;
                }
                ring
            }
        };
        let mut parts = vec![];
        for shift in [-360., 0., 360.] {
            if ring.iter().all(|p| p[0] + shift <= -180.)
                || ring.iter().all(|p| p[0] + shift >= 180.)
            {
                continue;
            }
            let shifted = ring.iter().map(|p| [p[0] + shift, p[1]]).collect();
            let mut part = clip(&clip(&shifted, -180., true), 180., false);
            if part.len() < 3 {
                continue;
            }
            if part.first() != part.last() {
                part.push(part[0]);
            }
            let area: f64 = part
                .windows(2)
                .map(|p| (p[0][0] - p[1][0]) * (p[0][1] + p[1][1]))
                .sum();
            if area < 0. {
                part.reverse()
            }
            if area != 0. {
                parts.push(part)
            }
        }
        if parts.is_empty() {
            return Err("empty cell outline".into());
        }
        Ok(Outline(parts))
    }
}
impl Outline {
    pub fn geojson(&self) -> serde_json::Value {
        if self.0.len() == 1 {
            serde_json::json!({"type":"Polygon","coordinates":self.0})
        } else {
            serde_json::json!({"type":"MultiPolygon","coordinates":self.0.iter().map(std::slice::from_ref).collect::<Vec<_>>()})
        }
    }
    pub fn wkb(&self) -> Vec<u8> {
        let mut bytes = Vec::new();
        if self.0.len() > 1 {
            bytes.extend([1, 6, 0, 0, 0]);
            bytes.extend((self.0.len() as u32).to_le_bytes());
        }
        for ring in &self.0 {
            bytes.extend([1, 3, 0, 0, 0, 1, 0, 0, 0]);
            bytes.extend((ring.len() as u32).to_le_bytes());
            for axis in ring.iter().flatten() {
                bytes.extend(axis.to_le_bytes())
            }
        }
        bytes
    }
}
#[test]
fn outlines() {
    for size in [250, 500, 1000] {
        let g = Grid::JisMesh { size };
        let id = g.cell_id(139.767125, 35.681236).unwrap().unwrap();
        let ring = &g.outline(&id).unwrap().0[0];
        assert!(
            ring[0][0] <= 139.767125
                && 139.767125 < ring[2][0]
                && ring[0][1] <= 35.681236
                && 35.681236 < ring[2][1]
        );
    }
    for g in [
        Grid::Square {
            center: [180., 0.],
            size: 100.,
            rings: 1,
        },
        Grid::H3 { resolution: 7 },
    ] {
        let id = g.cell_id(180., 0.).unwrap().unwrap();
        let geom = g.outline(&id).unwrap();
        assert_eq!(geom.0.len(), 2);
        assert_eq!(geom.wkb()[1], 6);
        for p in geom.0 {
            assert_eq!(p.first(), p.last());
            assert!(p.iter().all(|v| v[0].abs() <= 180.));
        }
    }
}

#[test]
fn polar_caps() {
    for resolution in 0..=15 {
        for lat in [-90., 90.] {
            let grid = Grid::H3 { resolution };
            let id = grid.cell_id(0., lat).unwrap().unwrap();
            let outline = grid.outline(&id).unwrap();
            assert_eq!(outline.0.len(), 1);
            assert!(
                outline.0[0]
                    .iter()
                    .all(|p| p[0].abs() <= 180. && p[1].abs() <= 90.)
            );
        }
    }
}
