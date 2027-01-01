//! Read-only spatial database streams for the common PointSource pipeline.
mod query;
use amenonu_spatial_core::{Interval, Point};
use amenonu_spatial_pipeline::{PointSource, Result};
use futures_util::TryStreamExt;
use query::{Param, Query};
use serde::Deserialize;
use sqlx::{ConnectOptions, Connection};
use std::{
    io::Read,
    sync::mpsc::{Receiver, SyncSender, sync_channel},
    thread,
    time::Duration,
};
use tokio::time::timeout;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Driver {
    Postgis,
    Mysql,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Config {
    pub url_env: String,
    pub table: String,
    pub key: String,
    pub geometry: String,
    pub srid: u32,
    pub value: Option<String>,
    pub time: Option<String>,
    pub bbox: Option<[f64; 4]>,
    #[serde(default)]
    pub filter_time: bool,
    #[serde(default)]
    pub allow_insecure_local: bool,
    #[serde(default = "default_timeout")]
    pub timeout_seconds: u64,
}
fn default_timeout() -> u64 {
    30
}
type Row = (
    String,
    Option<f64>,
    Option<f64>,
    Option<String>,
    Option<String>,
);
type Message = Result<(u64, Point)>;

fn decimal(raw: &str) -> Option<(bool, String, i64)> {
    let (mantissa, exp) = raw.split_once(['e', 'E']).unwrap_or((raw, "0"));
    let exp = exp.parse::<i64>().ok()?;
    let digits = mantissa.trim_start_matches(['-', '+']);
    let (whole, frac) = digits.split_once('.').unwrap_or((digits, ""));
    let all = format!("{whole}{frac}");
    let trimmed = all.trim_end_matches('0');
    let scale = exp
        .checked_sub(frac.len() as i64)?
        .checked_add((all.len() - trimmed.len()) as i64)?;
    Some((
        mantissa.starts_with('-'),
        trimmed.trim_start_matches('0').to_string(),
        scale,
    ))
}
// Distinct shortest decimals may round to the same binary64. Parsing already
// established that value, so accept ties at the shortest decimal precision.
fn roundtrips(raw: &str, v: f64) -> bool {
    match (decimal(raw), decimal(&format!("{v:e}"))) {
        (Some((a, x, i)), Some((b, y, j))) => a == b && i == j && x.len() == y.len(),
        _ => false,
    }
}
fn numeric(raw: &str) -> Result<f64> {
    let v: f64 = raw.parse().map_err(|_| "invalid metric")?;
    let significant = raw
        .split(['e', 'E'])
        .next()
        .unwrap_or("")
        .trim_start_matches(['-', '+'])
        .replace('.', "");
    if !v.is_finite()
        || v.abs() > 9007199254740991.0
        || (v == 0. && !significant.trim_matches('0').is_empty())
        || (significant.trim_matches('0').len() > 15
            && !roundtrips(raw, v)
            && raw.parse::<i64>().is_err())
    {
        return Err("unsafe metric precision or range".into());
    }
    Ok(v)
}
fn point(row: Row, bbox: Option<[f64; 4]>) -> Result<Option<(u64, Point)>> {
    let (id, x, y, value, time) = row;
    let key = id
        .parse::<u64>()
        .map_err(|_| "expected non-negative integer primary key")?;
    let build = || -> Result<Option<Point>> {
        let lon = x.ok_or("invalid POINT, dimension or SRID")?;
        let lat = y.ok_or("invalid POINT, dimension or SRID")?;
        if !(-180.0..=180.).contains(&lon) || !(-90.0..=90.).contains(&lat) {
            return Err("invalid coordinates".into());
        }
        if let Some([w, s, e, n]) = bbox {
            let in_lon = if w <= e {
                lon >= w && lon <= e
            } else {
                lon >= w || lon <= e
            };
            if !in_lon || lat < s || lat > n {
                return Ok(None);
            }
        }
        Ok(Some(Point {
            lon,
            lat,
            value: value.as_deref().map(numeric).transpose()?,
            time_ms: time
                .map(|s| s.parse().map_err(|_| "expected integer Unix milliseconds"))
                .transpose()?,
        }))
    };
    build()
        .map(|p| p.map(|p| (key, p)))
        .map_err(|e| format!("DB key {key}: {e}").into())
}

// Keep server messages, connection URLs and credentials out of diagnostics.
fn db_error(e: sqlx::Error) -> String {
    match e {
        sqlx::Error::Database(db) => format!(
            "database rejected statement or login (code {})",
            db.code().as_deref().unwrap_or("unknown")
        ),
        sqlx::Error::Tls(_) => "database TLS verification failed".into(),
        sqlx::Error::ColumnDecode { .. } => "database column type mismatch".into(),
        _ => "database connection or read failed".into(),
    }
}

// One read-only transaction and one ordered streaming SELECT per connection.
// No worker can fetch the next row while the bounded channel is full.
macro_rules! stream_rows {
    ($conn:expr,$begin:expr,$query:expr,$cfg:expr,$tx:expr,$limit:expr) => {{
        let mut conn = $conn;
        timeout($limit, sqlx::raw_sql($begin).execute(&mut conn))
            .await
            .map_err(|_| "transaction timeout")?
            .map_err(db_error)?;
        let Query { sql, params } = $query;
        let mut statement = sqlx::query_as::<_, Row>(&sql);
        for param in params {
            statement = match param {
                Param::Number(v) => statement.bind(v),
                Param::Time(t) => statement.bind(t),
                Param::Text(s) => statement.bind(s),
            };
        }
        let mut rows = statement.fetch(&mut conn);
        let mut last = None;
        while let Some(row) = timeout($limit, rows.try_next())
            .await
            .map_err(|_| "database read timeout")?
            .map_err(db_error)?
        {
            if let Some((key, p)) = point(row, $cfg.bbox)? {
                if last.is_some_and(|k| k >= key) {
                    return Err("primary key must be unique and increasing".into());
                }
                last = Some(key);
                if $tx.send(Ok((key, p))).is_err() {
                    return Ok(());
                }
            }
        }
        drop(rows);
        timeout($limit, sqlx::raw_sql("ROLLBACK").execute(&mut conn))
            .await
            .map_err(|_| "transaction close timeout")?
            .map_err(db_error)?;
        Ok(())
    }};
}
fn local(host: &str) -> Result<()> {
    if matches!(host, "127.0.0.1" | "::1" | "localhost") {
        Ok(())
    } else {
        Err("insecure connections require loopback".into())
    }
}
#[cfg(feature = "postgis")]
async fn connect_postgres(
    url: &str,
    allow_insecure_local: bool,
    limit: Duration,
) -> Result<sqlx::postgres::PgConnection> {
    use sqlx::postgres::{PgConnectOptions, PgConnection, PgSslMode};
    if !url.starts_with("postgres://") && !url.starts_with("postgresql://") {
        return Err("expected PostgreSQL URL".into());
    }
    let opts = url
        .parse::<PgConnectOptions>()
        .map_err(|_| "invalid PostgreSQL URL")?
        .disable_statement_logging();
    let mode = if allow_insecure_local {
        local(opts.get_host())?;
        PgSslMode::Disable
    } else {
        PgSslMode::VerifyFull
    };
    let conn = timeout(limit, PgConnection::connect_with(&opts.ssl_mode(mode)))
        .await
        .map_err(|_| "connection timeout")?
        .map_err(db_error)?;

    Ok(conn)
}
#[cfg(feature = "mysql")]
async fn connect_mysql(
    url: &str,
    allow_insecure_local: bool,
    limit: Duration,
) -> Result<sqlx::mysql::MySqlConnection> {
    use sqlx::mysql::{MySqlConnectOptions, MySqlConnection, MySqlSslMode};
    if !url.starts_with("mysql://") {
        return Err("expected MySQL URL".into());
    }
    let opts = url
        .parse::<MySqlConnectOptions>()
        .map_err(|_| "invalid MySQL URL")?
        .disable_statement_logging();
    let mode = if allow_insecure_local {
        local(opts.get_host())?;
        MySqlSslMode::Disabled
    } else {
        MySqlSslMode::VerifyIdentity
    };
    let conn = timeout(limit, MySqlConnection::connect_with(&opts.ssl_mode(mode)))
        .await
        .map_err(|_| "connection timeout")?
        .map_err(db_error)?;

    Ok(conn)
}
async fn read(driver: Driver, c: Config, q: Query, tx: &SyncSender<Message>) -> Result<()> {
    let url = std::env::var(&c.url_env).map_err(|_| "database URL environment variable missing")?;
    let limit = Duration::from_secs(c.timeout_seconds);
    match driver {
        #[cfg(feature = "postgis")]
        Driver::Postgis => {
            let conn = connect_postgres(&url, c.allow_insecure_local, limit).await?;
            stream_rows!(
                conn,
                "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
                q,
                c,
                tx,
                limit
            )
        }
        #[cfg(feature = "mysql")]
        Driver::Mysql => {
            let conn = connect_mysql(&url, c.allow_insecure_local, limit).await?;
            stream_rows!(conn, "START TRANSACTION READ ONLY", q, c, tx, limit)
        }
        #[cfg(not(all(feature = "postgis", feature = "mysql")))]
        _ => Err("database driver disabled at build time".into()),
    }
}

pub struct DatabaseSource {
    rx: Receiver<Message>,
    worker: Option<thread::JoinHandle<()>>,
    key: u64,
}
impl DatabaseSource {
    pub fn open(
        driver: Driver,
        reader: impl Read,
        time: Option<Interval>,
        batch: usize,
    ) -> Result<Self> {
        let mut bytes = Vec::new();
        reader.take(65537).read_to_end(&mut bytes)?;
        if bytes.len() > 65536 {
            return Err("database config exceeds 64 KiB".into());
        }
        let c: Config = serde_json::from_slice(&bytes).map_err(|e| {
            format!(
                "invalid database config at line {}, column {}",
                e.line(),
                e.column()
            )
        })?;
        let q = c.query(driver, time)?;
        let (tx, rx) = sync_channel(batch.clamp(1, 10000));
        let worker = thread::Builder::new()
            .name("amenonu-db".into())
            .spawn(move || {
                let run = || -> Result<()> {
                    tokio::runtime::Builder::new_current_thread()
                        .enable_all()
                        .build()?
                        .block_on(read(driver, c, q, &tx))
                };
                if let Err(e) = run() {
                    let _ = tx.send(Err(e));
                }
            })?;
        Ok(Self {
            rx,
            worker: Some(worker),
            key: 0,
        })
    }
}
impl PointSource for DatabaseSource {
    fn next_point(&mut self) -> Result<Option<Point>> {
        match self.rx.recv() {
            Ok(item) => {
                let (key, p) = item?;
                self.key = key;
                Ok(Some(p))
            }
            Err(_) => {
                if let Some(w) = self.worker.take() {
                    w.join().map_err(|_| "database worker failed")?;
                }
                Ok(None)
            }
        }
    }
    fn position(&self, _: u64) -> u64 {
        self.key
    }
    fn location(&self, key: u64) -> String {
        format!("DB key {key}")
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn config() -> Config {
        serde_json::from_str(include_str!("../../../examples/postgis.json")).unwrap()
    }
    #[test]
    fn invalid_identifier_or_mapping() {
        let mut c = config();
        for bad in ["bad;DELETE", "a.b.c", "a.1", "a--b", "a b", ""] {
            c.table = bad.into();
            assert!(c.query(Driver::Postgis, None).is_err());
        }
        let mut c = config();
        c.srid = 3857;
        assert!(c.query(Driver::Mysql, None).is_err());
        c.time = None;
        assert!(
            c.query(
                Driver::Postgis,
                Some(Interval {
                    start_ms: 0,
                    end_ms: 1
                })
            )
            .is_err()
        );
        assert!(local("db.example.com").is_err());
    }
    #[test]
    fn bound_filters() {
        let mut c = config();
        c.bbox = Some([170., -10., -170., 10.]);
        c.filter_time = true;
        for driver in [Driver::Postgis, Driver::Mysql] {
            let q = c
                .query(
                    driver,
                    Some(Interval {
                        start_ms: 1234,
                        end_ms: 4567,
                    }),
                )
                .unwrap();
            assert!(!q.sql.contains("1234") && !q.sql.contains("170"));
            assert!(q.sql.contains("ORDER BY") && q.sql.contains(" OR "));
            assert_eq!(
                q.params.len(),
                if driver == Driver::Postgis { 10 } else { 7 }
            );
        }
    }
    #[test]
    fn numeric_limits() {
        for bad in ["NaN", "1e-500", "9007199254740992", "0.123456789123456789"] {
            assert!(numeric(bad).is_err())
        }
        for good in [
            "0",
            "12.5000",
            "-0.1",
            "9007199254740991",
            "1.2345678901234567e-05",
            "1.2345678901234568e+15",
            "-1.2345678901234567E-5",
            "1234567890123456.8",
        ] {
            assert!(
                numeric(good).is_ok(),
                "{good} {:e}",
                good.parse::<f64>().unwrap()
            )
        }
    }
    #[test]
    fn validates_points_and_refines_bounds() {
        let row = |x| ("42".into(), x, Some(0.), None, Some("1000".into()));
        assert!(point(row(None), None).is_err());
        assert!(point(row(Some(181.)), None).is_err());
        assert!(
            point(row(Some(0.)), Some([170., -10., -170., 10.]))
                .unwrap()
                .is_none()
        );
        let (id, p) = point(row(Some(-180.)), None).unwrap().unwrap();
        assert_eq!((id, p.value, p.time_ms), (42, None, Some(1000)));
    }
}

mod output;
pub use output::DatabaseSink;
