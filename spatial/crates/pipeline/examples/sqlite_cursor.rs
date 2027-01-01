//! Use an existing DB cursor as a point source. No files or external servers.
use amenonu_spatial_core::{Dataset, Point};
use amenonu_spatial_pipeline::{Cancellation, GridJson, Options, Result, Rows, run};
use rusqlite::Connection;
fn main() -> Result<()> {
    let db = Connection::open_in_memory()?;
    db.execute_batch(
        "CREATE TABLE observations (
   id INTEGER PRIMARY KEY, lon REAL, lat REAL, value REAL, time_ms INTEGER);
 INSERT INTO observations VALUES
 (1,139.767125,35.681236,12,1735689600000),
 (2,139.767125,35.681236,30,1735689601000),
 (3,139.767125,35.681236,NULL,1735689602000),
 (4,139.767125,35.681236,70,1735693200000);",
    )?;
    let mut query = db.prepare("SELECT lon,lat,value,time_ms FROM observations ORDER BY id")?;
    let cursor = query.query_map([], |r| {
        Ok(Point {
            lon: r.get(0)?,
            lat: r.get(1)?,
            value: r.get(2)?,
            time_ms: r.get(3)?,
        })
    })?;
    let mut source = Rows(cursor.map(|row| row.map_err(Into::into)));
    let mut sink = GridJson::new(std::io::stdout().lock());
    let header = Dataset::read(include_bytes!("../../../examples/h3.json").as_slice())?;
    run(
        header,
        &mut source,
        &mut sink,
        &Options::default(),
        &Cancellation::default(),
    )?;
    Ok(())
}
