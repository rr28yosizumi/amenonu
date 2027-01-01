use super::{Config, Driver};
use amenonu_spatial_core::Interval;
use amenonu_spatial_pipeline::Result;

pub enum Param {
    Number(f64),
    Time(i64),
    Text(String),
}
pub struct Query {
    pub sql: String,
    pub params: Vec<Param>,
}

fn identifier(s: &str, quote: char) -> Result<String> {
    if s.is_empty()
        || s.len() > 63
        || s.starts_with(|c: char| c.is_ascii_digit())
        || !s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
    {
        return Err("invalid database identifier".into());
    }
    Ok(format!("{quote}{s}{quote}"))
}
impl Config {
    pub(super) fn query(&self, driver: Driver, interval: Option<Interval>) -> Result<Query> {
        let pg = driver == Driver::Postgis;
        if self.srid != 4326 && !(pg && self.srid == 3857) {
            return Err("unsupported source SRID".into());
        }
        if self.timeout_seconds == 0 || self.timeout_seconds > 3600 {
            return Err("invalid timeoutSeconds".into());
        }
        let id = |s: &str| identifier(s, if pg { '"' } else { '`' });
        let table = match self.table.split_once('.') {
            Some((a, b)) => format!("{}.{}", id(a)?, id(b)?),
            None => id(&self.table)?,
        };
        let g = id(&self.geometry)?;
        let k = id(&self.key)?;
        let v = self.value.as_deref().map(id).transpose()?;
        let t = self.time.as_deref().map(id).transpose()?;
        let text = |s: &str| {
            if pg {
                format!("CAST({s} AS text)")
            } else {
                format!("CAST({s} AS CHAR)")
            }
        };
        let mut params = vec![];
        let mut bind = |p| {
            params.push(p);
            if pg {
                format!("${}", params.len())
            } else {
                "?".into()
            }
        };
        let mut predicates = vec![];
        if let Some(window) = interval {
            let time = t.as_ref().ok_or("time column required by grid interval")?;
            if self.filter_time {
                let a = bind(Param::Time(window.start_ms));
                let b = bind(Param::Time(window.end_ms));
                predicates.push(format!(
                    "({time} IS NULL OR ({time} >= {a} AND {time} < {b}))"
                ));
            }
        }
        let (valid, x, y) = if pg {
            let p = if self.srid == 3857 {
                format!("ST_Transform({g},4326)")
            } else {
                g.clone()
            };
            (
                format!(
                    "ST_SRID({g})={} AND ST_GeometryType({g})='ST_Point' AND ST_NDims({g})=2 AND NOT ST_IsEmpty({g})",
                    self.srid
                ),
                format!("ST_X({p})"),
                format!("ST_Y({p})"),
            )
        } else {
            (
                format!(
                    "ST_SRID({g})=4326 AND ST_GeometryType({g})='POINT' AND NOT ST_IsEmpty({g})"
                ),
                format!("ST_Longitude({g})"),
                format!("ST_Latitude({g})"),
            )
        };
        if let Some([w, s, e, n]) = self.bbox {
            if !(-180.0..=180.).contains(&w)
                || !(-180.0..=180.).contains(&e)
                || w == e
                || s >= n
                || s < -90.
                || n > 90.
                || !s.is_finite()
                || !n.is_finite()
                || self.srid == 3857 && (s < -85.05112878 || n > 85.05112878)
            {
                return Err("invalid bbox [west,south,east,north]".into());
            }
            let mut parts = vec![];
            let ranges = if w > e {
                vec![(w, 180.), (-180., e)]
            } else {
                vec![(w, e)]
            };
            for (a, b) in ranges {
                if pg {
                    let [l, d, r, u] = [a, s, b, n].map(|v| bind(Param::Number(v)));
                    let mut env = format!("ST_MakeEnvelope({l},{d},{r},{u},4326)");
                    if self.srid == 3857 {
                        env = format!("ST_Transform({env},3857)")
                    }
                    parts.push(format!("{g} && {env}"));
                } else if a > -180. && b - a < 180. && b > a {
                    let line = bind(Param::Text(format!("LINESTRING({a} {s},{b} {n})")));
                    parts.push(format!(
                        "MBRIntersects({g},ST_GeomFromText({line},4326,'axis-order=long-lat'))"
                    ));
                } else {
                    let [l, d, r, u] = [a, s, b, n].map(|v| bind(Param::Number(v)));
                    parts.push(format!(
                        "({x} BETWEEN {l} AND {r} AND {y} BETWEEN {d} AND {u})"
                    ));
                }
            }
            predicates.push(format!("({})", parts.join(" OR ")));
        }
        let filter = if predicates.is_empty() {
            String::new()
        } else {
            format!(" WHERE {}", predicates.join(" AND "))
        };
        let value = text(v.as_deref().unwrap_or("NULL"));
        let time = text(t.as_deref().unwrap_or("NULL"));
        let key = text(&k);
        let sql = format!(
            "SELECT {key}, CASE WHEN {valid} THEN {x} END, CASE WHEN {valid} THEN {y} END, {value}, {time} FROM {table} AS src{filter} ORDER BY src.{k}"
        );
        Ok(Query { sql, params })
    }
}
