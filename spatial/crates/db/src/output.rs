use super::{Driver, db_error, default_timeout};
use amenonu_spatial_core::{Cell, Dataset, Grid};
use amenonu_spatial_pipeline::{CellSink, Result};
use serde::Deserialize;
use sqlx::Connection;
use std::{
    io::Read,
    sync::mpsc::{Receiver, SyncSender, sync_channel},
    thread,
    time::Duration,
};
use tokio::time::timeout;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Destination {
    url_env: String,
    dataset_id: String,
    #[serde(default)]
    source_revision: Option<String>,
    #[serde(default)]
    allow_insecure_local: bool,
    #[serde(default = "default_timeout")]
    timeout_seconds: u64,
}
struct Row {
    id: String,
    value: Option<f64>,
    shape: Vec<u8>,
}
enum Message {
    Rows(Vec<Row>),
    Commit,
}

// The two backends share the transaction protocol and bind values through
// their native query builders. Only the spatial constructors differ.
macro_rules! write_dataset {
    ($conn:expr,$db:ty,$header:expr,$start:expr,$end:expr,$dest:expr,$json:expr,$rx:expr,$limit:expr) => {{
        let mut conn = $conn;
        let mut tx = timeout($limit, conn.begin())
            .await
            .map_err(|_| "begin timeout")?
            .map_err(db_error)?;
        let result: Result<()> = async {
            let insert = sqlx::query($header)
                .bind(&$dest.dataset_id)
                .bind($json)
                .bind(&$dest.source_revision);
            timeout($limit, insert.execute(&mut *tx))
                .await
                .map_err(|_| "metadata timeout")?
                .map_err(db_error)?;
            while let Ok(message) = $rx.recv() {
                let Message::Rows(rows) = message else {
                    return Ok(());
                };
                let mut q = sqlx::QueryBuilder::<$db>::new(
                    "INSERT INTO atlas_cells (dataset_id,cell_id,cell_value,geom) ",
                );
                q.push_values(&rows, |mut row, c| {
                    row.push_bind(&$dest.dataset_id)
                        .push_bind(&c.id)
                        .push_bind(c.value)
                        .push($start)
                        .push_bind_unseparated(&c.shape)
                        .push_unseparated($end);
                });
                timeout($limit, q.build().persistent(false).execute(&mut *tx))
                    .await
                    .map_err(|_| "insert timeout")?
                    .map_err(db_error)?;
            }
            Err("output aborted".into())
        }
        .await;
        if let Err(e) = result {
            timeout($limit, tx.rollback())
                .await
                .map_err(|_| "rollback timeout")?
                .map_err(db_error)?;
            return Err(e);
        }
        timeout($limit, tx.commit())
            .await
            .map_err(|_| "commit timeout: verify dataset ID before retry")?
            .map_err(|_| "commit failed: verify dataset ID before retry")?;
        Ok(())
    }};
}
async fn write(driver: Driver, d: Destination, json: String, rx: Receiver<Message>) -> Result<()> {
    let url = std::env::var(&d.url_env).map_err(|_| "missing output database URL")?;
    let limit = Duration::from_secs(d.timeout_seconds);
    match driver {
        #[cfg(feature = "postgis")]
        Driver::Postgis => {
            let conn = super::connect_postgres(&url, d.allow_insecure_local, limit).await?;
            write_dataset!(
                conn,
                sqlx::Postgres,
                "INSERT INTO atlas_datasets (dataset_id,grid_header,source_revision) VALUES ($1,$2::text::jsonb,$3)",
                "ST_GeomFromWKB(",
                ",4326)",
                d,
                json,
                rx,
                limit
            )
        }
        #[cfg(feature = "mysql")]
        Driver::Mysql => {
            let conn = super::connect_mysql(&url, d.allow_insecure_local, limit).await?;
            write_dataset!(
                conn,
                sqlx::MySql,
                "INSERT INTO atlas_datasets (dataset_id,grid_header,source_revision) VALUES (?,?,?)",
                "ST_GeomFromWKB(",
                ",4326,'axis-order=long-lat')",
                d,
                json,
                rx,
                limit
            )
        }
        #[cfg(not(all(feature = "postgis", feature = "mysql")))]
        _ => Err("database driver disabled at build time".into()),
    }
}

/// A single-use output transaction. Dropping the sender without Commit rolls back.
pub struct DatabaseSink {
    driver: Driver,
    dest: Option<Destination>,
    grid: Option<Grid>,
    rows: Vec<Row>,
    tx: Option<SyncSender<Message>>,
    worker: Option<thread::JoinHandle<Result<()>>>,
}
impl DatabaseSink {
    pub fn new(driver: Driver, reader: impl Read) -> Result<Self> {
        let mut bytes = vec![];
        reader.take(65537).read_to_end(&mut bytes)?;
        if bytes.len() > 65536 {
            return Err("output config exceeds 64 KiB".into());
        }
        let d: Destination = serde_json::from_slice(&bytes).map_err(|_| "invalid output config")?;
        if !(1..=128).contains(&d.dataset_id.len())
            || !d
                .dataset_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
            || !(1..=3600).contains(&d.timeout_seconds)
            || d.source_revision
                .as_ref()
                .is_some_and(|s| s.chars().count() > 255)
        {
            return Err("invalid datasetId, sourceRevision or timeoutSeconds".into());
        }
        Ok(Self {
            driver,
            dest: Some(d),
            grid: None,
            rows: vec![],
            tx: None,
            worker: None,
        })
    }
    fn finish(&mut self) -> Result<()> {
        self.tx = None;
        self.grid = None;
        self.worker
            .take()
            .ok_or("sink not started")?
            .join()
            .map_err(|_| "database writer failed")?
    }
    fn send(&mut self, m: Message) -> Result<()> {
        if self.tx.as_ref().ok_or("sink not started")?.send(m).is_err() {
            self.finish()?;
            return Err("writer disconnected".into());
        }
        Ok(())
    }
    fn flush(&mut self) -> Result<()> {
        if !self.rows.is_empty() {
            let rows = std::mem::take(&mut self.rows);
            self.send(Message::Rows(rows))?
        }
        Ok(())
    }
}
impl CellSink for DatabaseSink {
    fn begin(&mut self, h: &Dataset) -> Result<()> {
        let d = self.dest.take().ok_or("sink already used")?;
        let driver = self.driver;
        let json = serde_json::to_string(h)?;
        let (tx, rx) = sync_channel(0);
        self.worker = Some(
            thread::Builder::new()
                .name("amenonu-db-output".into())
                .spawn(move || {
                    tokio::runtime::Builder::new_current_thread()
                        .enable_all()
                        .build()?
                        .block_on(write(driver, d, json, rx))
                })?,
        );
        self.tx = Some(tx);
        self.grid = Some(h.grid);
        Ok(())
    }
    fn cell(&mut self, c: &Cell) -> Result<()> {
        let shape = self.grid.ok_or("sink not started")?.outline(&c.id)?.wkb();
        self.rows.push(Row {
            id: c.id.clone(),
            value: c.value,
            shape,
        });
        if self.rows.len() >= 512 {
            self.flush()?
        }
        Ok(())
    }
    fn commit(&mut self) -> Result<()> {
        self.flush()?;
        self.send(Message::Commit)?;
        self.finish()
    }
    fn abort(&mut self) {
        self.rows.clear();
        let _ = self.finish();
    }
}
