//! Job-private SQLite store. COUNT deltas can be combined exactly in SQL.
//! Other metrics restore the exact state before the next addition.
use crate::{Key, Result};
use amenonu_spatial_core::{Aggregation, Cell, CellKey, CellState, Grid};
use rusqlite::{Connection, OptionalExtension, params};
use std::{collections::HashMap, io::Write};

pub(crate) struct Spill {
    db: Connection,
    count: bool,
    cube: bool,
    h3: bool,
    key: Vec<u8>,
}

// SQLite orders blobs lexicographically. Time and height are big-endian;
// H3 IDs are fixed-width hex. Square IDs must retain their lexical order.
fn encode(out: &mut Vec<u8>, key: Key) -> Result<()> {
    out.clear();
    if let Some(bin) = key.1 {
        out.extend_from_slice(&bin.time.to_be_bytes());
        out.extend_from_slice(&bin.z.to_be_bytes());
    }
    match key.0 {
        CellKey::H3(index) => out.extend_from_slice(&u64::from(index).to_be_bytes()),
        other => write!(out, "{other}")?,
    }
    Ok(())
}

impl Spill {
    pub fn new(method: Aggregation, grid: Grid, cube: bool) -> Result<Self> {
        let db = Connection::open("")?;
        db.execute_batch(
            "PRAGMA temp_store=FILE; PRAGMA cache_size=-512; PRAGMA mmap_size=0;
 PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF;
 CREATE TABLE states (id BLOB PRIMARY KEY, payload NOT NULL) WITHOUT ROWID;
 BEGIN;",
        )?;
        Ok(Self {
            db,
            count: method == Aggregation::Count,
            cube,
            h3: matches!(grid, Grid::H3 { .. }),
            key: Vec::with_capacity(32),
        })
    }
    fn decode(&self, bytes: &[u8]) -> Result<String> {
        let mut id = String::with_capacity(bytes.len() + 20);
        let suffix = if self.cube {
            let (prefix, rest) = bytes.split_at_checked(8).ok_or("invalid spill key")?;
            let t = u32::from_be_bytes(prefix[..4].try_into()?);
            let z = u32::from_be_bytes(prefix[4..].try_into()?);
            id = crate::cube::bin_prefix(amenonu_spatial_core::Bin { time: t, z });
            rest
        } else {
            bytes
        };
        if self.h3 {
            use std::fmt::Write;
            write!(id, "{:x}", u64::from_be_bytes(suffix.try_into()?))?;
        } else {
            id.push_str(std::str::from_utf8(suffix)?)
        }
        Ok(id)
    }
    pub fn load(&mut self, key: Key) -> Result<CellState> {
        if self.count {
            return Ok(CellState::default());
        }
        encode(&mut self.key, key)?;
        let mut stmt = self
            .db
            .prepare_cached("SELECT payload FROM states WHERE id=?1")?;
        let bytes: Option<[u8; 24]> = stmt.query_row([&self.key], |row| row.get(0)).optional()?;
        Ok(bytes.map(CellState::from_checkpoint).unwrap_or_default())
    }
    pub fn flush(&mut self, map: &mut HashMap<Key, CellState>) -> Result<()> {
        let sql = if self.count {
            "INSERT INTO states VALUES(?1,?2) ON CONFLICT(id) DO UPDATE SET payload=payload+excluded.payload"
        } else {
            "INSERT OR REPLACE INTO states VALUES(?1,?2)"
        };
        let mut stmt = self.db.prepare_cached(sql)?;
        // Borrow the states in place until SQLite has consumed the whole batch.
        let mut write = |key: &[u8], state: &CellState| -> Result<()> {
            if self.count {
                stmt.execute(params![key, state.observations()])?;
            } else {
                stmt.execute(params![key, state.checkpoint()])?;
            }
            Ok(())
        };
        if self.h3 && !self.cube {
            // Unsigned order is the byte order of the big-endian SQLite key.
            let mut rows = Vec::with_capacity(map.len());
            for (key, state) in map.iter() {
                let Key(CellKey::H3(index), None) = *key else {
                    return Err("invalid H3 spill key".into());
                };
                rows.push((u64::from(index), state));
            }
            rows.sort_unstable_by_key(|row| row.0);
            for (id, state) in rows {
                write(&id.to_be_bytes(), state)?;
            }
        } else {
            // Variable-width IDs must sort lexically. Pack all bytes together
            // and sort ranges, avoiding a heap allocation for every cell.
            let mut keys = Vec::with_capacity(map.len() * if self.cube { 24 } else { 16 });
            let mut rows = Vec::with_capacity(map.len());
            for (key, state) in map.iter() {
                let start = keys.len();
                encode(&mut self.key, *key)?;
                keys.extend_from_slice(&self.key);
                rows.push((start..keys.len(), state));
            }
            rows.sort_unstable_by(|a, b| keys[a.0.clone()].cmp(&keys[b.0.clone()]));
            for (range, state) in rows {
                write(&keys[range], state)?;
            }
        }
        map.clear();
        Ok(())
    }
    pub fn scan(
        &self,
        method: Aggregation,
        validate_only: bool,
        mut emit: impl FnMut(Cell) -> Result<()>,
    ) -> Result<()> {
        let mut stmt = self
            .db
            .prepare_cached("SELECT id,payload FROM states ORDER BY id")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let value = if self.count {
                let n: u64 = row.get(1)?;
                if n > 9_007_199_254_740_991 {
                    return Err("aggregate outside Grid 1.0 numeric range".into());
                }
                Some(n as f64)
            } else {
                CellState::from_checkpoint(row.get(1)?).checked(method)?
            };
            let id = if validate_only {
                String::new()
            } else {
                self.decode(row.get_ref(0)?.as_blob()?)?
            };
            emit(Cell { id, value })?;
        }
        Ok(())
    }
}
