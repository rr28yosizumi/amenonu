//! Shared, line-oriented API for language bindings.
use crate::{Aggregator, CubeAggregator, CubeConfig, Dataset, Point, Sample};
enum Engine {
    Grid(Aggregator),
    Cube(CubeAggregator),
}
pub struct Session(Option<Engine>);
impl Session {
    pub fn new(config: &str, limit: Option<usize>) -> Result<Self, String> {
        if config.trim_start().starts_with('{')
            && serde_json::from_str::<serde_json::Value>(config)
                .map_err(|e| e.to_string())?
                .get("dataset")
                .is_some()
        {
            return Ok(Self(Some(Engine::Cube(CubeAggregator::new(
                CubeConfig::read(config.as_bytes())?,
                limit,
            )?))));
        }
        let a = Aggregator::new(Dataset::read(config.as_bytes())?)?;
        Ok(Self(Some(Engine::Grid(match limit {
            Some(n) => a.with_cell_limit(n)?,
            None => a,
        }))))
    }
    fn closed() -> String {
        "aggregation already finished or failed".into()
    }
    /// Each input chunk consists of complete records. Invalidate on error to
    /// prevent publishing a partial result or repeating a prefix on retry.
    pub fn push_ndjson(&mut self, text: &str) -> Result<(), String> {
        let mut a = self.0.take().ok_or_else(Self::closed)?;
        for (i, line) in text.lines().enumerate() {
            if line.trim().is_empty() {
                continue;
            }
            match &mut a {
                Engine::Grid(g) => Point::from_json(line).and_then(|p| g.push(p)),
                Engine::Cube(g) => Sample::from_json(line).and_then(|s| g.push(s)),
            }
            .map_err(|e| format!("line {}: {e}", i + 1))?;
        }
        self.0 = Some(a);
        Ok(())
    }
    /// Append a JSON array of complete records. Like NDJSON, a failed batch
    /// invalidates the session. Wrappers cap individual calls at 1024 rows.
    pub fn push_batch_json(&mut self, json: &str) -> Result<(), String> {
        let mut engine = self.0.take().ok_or_else(Self::closed)?;
        match &mut engine {
            Engine::Grid(a) => {
                let rows: Vec<crate::Object<Point>> =
                    serde_json::from_str(json).map_err(|e| e.to_string())?;
                for (i, p) in rows.into_iter().enumerate() {
                    a.push(p.0).map_err(|e| format!("record {}: {e}", i + 1))?;
                }
            }
            Engine::Cube(a) => {
                let rows: Vec<Sample> = serde_json::from_str(json).map_err(|e| e.to_string())?;
                for (i, p) in rows.into_iter().enumerate() {
                    a.push(p).map_err(|e| format!("record {}: {e}", i + 1))?;
                }
            }
        }
        self.0 = Some(engine);
        Ok(())
    }
    pub fn stats_json(&self) -> Result<String, String> {
        let s = match self.0.as_ref().ok_or_else(Self::closed)? {
            Engine::Grid(g) => g.stats(),
            Engine::Cube(g) => g.stats(),
        };
        Ok(serde_json::json!({"included":s.included,"outside":s.outside,"outOfTime":s.out_of_time,"missing":s.missing}).to_string())
    }
    pub fn finish_json(&mut self) -> Result<String, String> {
        match self.0.take().ok_or_else(Self::closed)? {
            Engine::Grid(g) => serde_json::to_string(&g.finish()?),
            Engine::Cube(g) => serde_json::to_string(&g.finish()?),
        }
        .map_err(|e| e.to_string())
    }
}
#[test]
fn bounded_session() {
    let cfg = include_str!("../../../examples/h3.json");
    let mut s = Session::new(cfg, Some(1)).unwrap();
    s.push_ndjson(include_str!("../../../examples/points.ndjson"))
        .unwrap();
    assert!(
        s.push_ndjson(r#"{"lon":0,"lat":0,"timeMs":1735689600000}"#)
            .unwrap_err()
            .contains("cell limit")
    );
    assert!(s.finish_json().is_err());
    let mut failed = Session::new(cfg, None).unwrap();
    assert!(failed.push_ndjson("\nbad").unwrap_err().contains("line 2"));
    assert!(failed.finish_json().is_err());
}
