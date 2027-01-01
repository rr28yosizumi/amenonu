//! Local, single-grid NDJSON session. An error terminates the session:
//! clients must discard its index and start with a fresh snapshot.
use amenonu_spatial_core::{Aggregation, Assignment, CellKey, CellState, Dataset, Mapper, Point};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs::File,
    io::{self, BufRead, Read, Write},
    path::Path,
    rc::Rc,
};

struct Bucket {
    key: Rc<CellKey>,
    points: BTreeMap<i64, Option<f64>>,
}

struct Index {
    mapper: Mapper,
    method: Aggregation,
    // Intern the grid keys. One shared pointer per point, even for a JIS key.
    by_id: HashMap<i64, Option<Rc<CellKey>>>,
    members: HashMap<CellKey, Bucket>,
    dirty: HashSet<CellKey>,
    outside: usize,
}
pub(crate) const MAX_CELLS: usize = 4096;
impl Index {
    fn new(dataset: &Dataset) -> Result<Self, String> {
        Ok(Self {
            mapper: Mapper::new(dataset)?,
            method: dataset.metric.aggregation,
            by_id: HashMap::new(),
            members: HashMap::new(),
            dirty: HashSet::new(),
            outside: 0,
        })
    }
    fn edit(&mut self, id: i64, point: Option<Point>) -> Result<(), String> {
        let assignment = point.map(|p| self.mapper.assign(p)).transpose()?;
        if let Some(old) = self.by_id.remove(&id) {
            if let Some(key) = old {
                let bucket = &mut self.members.get_mut(&key).unwrap().points;
                bucket.remove(&id);
                if bucket.is_empty() {
                    self.members.remove(&key);
                }
                self.dirty.insert(*key);
            } else {
                self.outside -= 1;
            }
        }
        match assignment {
            Some(Assignment::Included(key, value)) => {
                let bucket = self.members.entry(key).or_insert_with(|| Bucket {
                    key: Rc::new(key),
                    points: BTreeMap::new(),
                });
                bucket.points.insert(id, value);
                self.by_id.insert(id, Some(Rc::clone(&bucket.key)));
                self.dirty.insert(key);
            }
            Some(Assignment::Outside) => {
                self.by_id.insert(id, None);
                self.outside += 1;
            }
            _ => {}
        }
        if self.members.len() > MAX_CELLS {
            return Err("cell limit exceeded".into());
        }
        Ok(())
    }
    fn flush(&mut self) -> Result<Value, String> {
        let mut changed = Vec::new();
        let mut removed = Vec::new();
        let mut scanned = 0;
        for key in self.dirty.drain() {
            let Some(bucket) = self.members.get(&key) else {
                removed.push(key.id());
                continue;
            };
            let mut state = CellState::default();
            // Stable feature order also makes min/max deletion and null-only means exact.
            for value in bucket.points.values() {
                state.add(self.method, *value);
            }
            scanned += bucket.points.len();
            changed.push(json!({"id":key.id(),"value":state.checked(self.method)?}));
        }
        Ok(
            json!({"changed":changed,"removed":removed,"rows":self.by_id.len()-self.outside,"outside":self.outside,"scanned":scanned}),
        )
    }
    fn command(&mut self, line: &str) -> Result<Option<Value>, String> {
        if line.starts_with('[') {
            let (id, point): (i64, Option<Point>) =
                serde_json::from_str(line).map_err(|e| e.to_string())?;
            self.edit(id, point)?;
            return Ok(None);
        }
        if line == "flush" {
            return self.flush().map(Some);
        }
        if let Some(ids) = line.strip_prefix("selected ") {
            let ids: Vec<i64> = serde_json::from_str(ids).map_err(|e| e.to_string())?;
            let cells: HashSet<_> = ids
                .iter()
                .filter_map(|id| self.by_id.get(id)?.as_deref().copied())
                .collect();
            return Ok(Some(
                json!({"selected":cells.into_iter().map(CellKey::id).collect::<Vec<_>>() }),
            ));
        }
        if let Some(cell) = line.strip_prefix("pick ") {
            let (_, bucket) = self
                .members
                .iter()
                .find(|(key, _)| key.id() == cell)
                .ok_or("unknown cell")?;
            return Ok(Some(
                json!({"ids":bucket.points.keys().collect::<Vec<_>>() }),
            ));
        }
        Err("invalid live command".into())
    }
}
pub fn run(path: &Path) -> Result<(), String> {
    let dataset = Dataset::read(File::open(path).map_err(|e| e.to_string())?)?;
    let mut index = Index::new(&dataset)?;
    let mut input = io::stdin().lock();
    let mut out = io::stdout().lock();
    let mut line = String::new();
    loop {
        line.clear();
        if input
            .by_ref()
            .take(1024 * 1024)
            .read_line(&mut line)
            .map_err(|e| e.to_string())?
            == 0
        {
            return Ok(());
        }
        if !line.ends_with('\n') {
            return Err("incomplete or oversized line".into());
        }
        if let Some(reply) = index.command(line.trim())? {
            writeln!(out, "{reply}")
                .and_then(|_| out.flush())
                .map_err(|e| e.to_string())?;
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use amenonu_spatial_core::Aggregator;
    #[test]
    fn selection_preserves_signed_ids_and_excludes_outside() -> Result<(), String> {
        let mut index = Index::new(&Dataset::read(
            br#"{
          "schemaVersion":"1.0","crs":"OGC:CRS84",
          "grid":{"type":"square","center":[139.76,35.68],"size":100,"rings":1},
          "metric":{"name":"sum","unit":"","aggregation":"sum"},"cells":[]
        }"#
            .as_slice(),
        )?)?;
        index.command(r#"[-5,{"lon":139.76,"lat":35.68,"value":null}]"#)?;
        index.command(r#"[9223372036854775807,{"lon":139.76,"lat":35.68,"value":42}]"#)?;
        index.command(r#"[1,{"lon":130,"lat":35,"value":10}]"#)?;
        let first = index.command("flush")?.unwrap();
        assert_eq!(first["rows"], 2);
        assert_eq!(first["outside"], 1);
        assert_eq!(
            index.command("selected [-5,1,999]")?,
            Some(json!({"selected":["0,0"]}))
        );
        assert_eq!(
            index.command("pick 0,0")?,
            Some(json!({"ids":[-5,i64::MAX]}))
        );
        index.command("[-5,null]")?;
        assert_eq!(index.command("flush")?.unwrap()["scanned"], 1);
        assert_eq!(
            index.command("selected [-5]")?,
            Some(json!({"selected":[]}))
        );
        assert!(index.command("pick 5,5").is_err());
        Ok(())
    }

    #[test]
    fn edits_match_full_scan() -> Result<(), String> {
        for grid in [
            json!({"type":"h3","resolution":10}),
            json!({"type":"jis-mesh","size":500}),
            json!({"type":"square","size":100,"rings":5,"center":[139.76,35.68]}),
        ] {
            for method in ["count", "mean", "sum", "min", "max"] {
                let d=Dataset::read(json!({"schemaVersion":"1.0","crs":"OGC:CRS84","metric":{"name":"n","aggregation":method,"unit":""},"cells":[],"grid":grid}).to_string().as_bytes())?;
                let mut live = Index::new(&d)?;
                let mut points = BTreeMap::new();
                let mut view = BTreeMap::new();
                for (id, lon, value) in [
                    (1, 139.76, Some(3.)),
                    (-1, 139.76, None),
                    (2, 139.76, Some(-2.)),
                    (1, 139.768, Some(4.)),
                    (2, 139.76, Some(7.)),
                    (2, 0., None),
                    (-1, 0., None),
                    (1, 0., None),
                ] {
                    let p = (lon != 0.).then_some(Point {
                        lon,
                        lat: 35.68,
                        value,
                        time_ms: None,
                    });
                    live.edit(id, p)?;
                    if let Some(p) = p {
                        points.insert(id, p);
                    } else {
                        points.remove(&id);
                    }
                    let delta = live.flush()?;
                    for k in delta["removed"].as_array().unwrap() {
                        view.remove(k.as_str().unwrap());
                    }
                    for c in delta["changed"].as_array().unwrap() {
                        view.insert(c["id"].as_str().unwrap().to_owned(), c["value"].clone());
                    }
                    let mut full = Aggregator::new(d.clone())?;
                    for p in points.values() {
                        full.push(*p)?;
                    }
                    assert_eq!(
                        view,
                        full.finish()?
                            .cells
                            .into_iter()
                            .map(|c| (c.id, json!(c.value)))
                            .collect()
                    );
                }
            }
        }
        Ok(())
    }
}
