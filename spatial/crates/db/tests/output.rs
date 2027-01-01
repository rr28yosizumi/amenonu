#![cfg(all(feature = "postgis", feature = "mysql"))]
use amenonu_spatial_core::{Cell, Dataset};
use amenonu_spatial_db::{DatabaseSink, Driver};
use amenonu_spatial_pipeline::{CellSink, Result};
use serde_json::json;
use sqlx::Connection;

#[test]
#[ignore = "requires both disposable DBs with sql/postgis.sql and sql/mysql.sql"]
fn commit_and_rollback() -> Result<()> {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    let mut h = Dataset::read(include_bytes!("../../../examples/square.json").as_slice())?;
    if let amenonu_spatial_core::Grid::Square { ref mut rings, .. } = h.grid {
        *rings = 600
    }
    for (driver, var) in [
        (Driver::Postgis, "AMENONU_POSTGIS_URL"),
        (Driver::Mysql, "AMENONU_MYSQL_URL"),
    ] {
        let id = format!(
            "test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)?
                .as_nanos()
        );
        let make = |suffix: &str| -> Result<DatabaseSink> {
            let cfg = json!({"urlEnv":var,"datasetId":format!("{id}-{suffix}"),"allowInsecureLocal":true,"sourceRevision":"v1"});
            DatabaseSink::new(driver, cfg.to_string().as_bytes())
        };
        let cell = |x: i32| Cell {
            id: format!("{x},0"),
            value: (x != 0).then_some(0.),
        };
        let mut w = make("ok")?;
        w.begin(&h)?;
        w.cell(&cell(0))?;
        w.cell(&cell(1))?;
        w.commit()?;
        let mut duplicate = make("ok")?;
        duplicate.begin(&h)?;
        assert!(duplicate.commit().is_err());
        for suffix in ["abort", "invalid"] {
            let mut w = make(suffix)?;
            w.begin(&h)?;
            for i in 0..512 {
                w.cell(&cell(i))?
            }
            if suffix == "abort" {
                w.abort()
            } else {
                w.cell(&cell(1))?;
                assert!(w.commit().is_err())
            }
        }
        let url = std::env::var(var)?;
        let sql = format!(
            "SELECT d.dataset_id,c.cell_id,c.cell_value FROM atlas_datasets d LEFT JOIN atlas_cells c ON c.dataset_id=d.dataset_id WHERE d.dataset_id LIKE '{id}-%' ORDER BY c.cell_id"
        );
        type Record = (String, String, Option<f64>);
        let rows = rt.block_on(async {
            match driver {
                Driver::Postgis => {
                    sqlx::query_as::<_, Record>(&sql)
                        .fetch_all(&mut sqlx::PgConnection::connect(&url).await?)
                        .await
                }
                Driver::Mysql => {
                    sqlx::query_as::<_, Record>(&sql)
                        .fetch_all(&mut sqlx::MySqlConnection::connect(&url).await?)
                        .await
                }
            }
        })?;
        assert_eq!(
            rows,
            vec![
                (format!("{id}-ok"), "0,0".into(), None),
                (format!("{id}-ok"), "1,0".into(), Some(0.))
            ]
        );
    }
    Ok(())
}
