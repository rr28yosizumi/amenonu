use super::Columns;
use amenonu_spatial_core::{Point, Sample};
use amenonu_spatial_pipeline::{PointSource, Result};
use serde::{
    Deserializer,
    de::{self, DeserializeSeed, Error as _, IgnoredAny, Visitor},
};
use serde_json::{Map, Value};
use std::{
    fmt,
    io::Read,
    sync::mpsc::{Receiver, SyncSender, sync_channel},
    thread,
};

type Item = std::result::Result<Sample, String>;
pub struct GeoJsonSource {
    rx: Receiver<Item>,
    worker: Option<thread::JoinHandle<()>>,
}
impl GeoJsonSource {
    pub fn new(reader: impl Read + Send + 'static, columns: Columns) -> Result<Self> {
        columns.validate(true)?;
        if columns.geometry.is_some() {
            return Err("GeoJSON uses the geometry member".into());
        }
        // Bridge serde's push visitor to the pull connector with bounded read-ahead.
        let (tx, rx) = sync_channel(128);
        let worker = thread::Builder::new()
            .name("geojson".into())
            .spawn(move || {
                let mut d = serde_json::Deserializer::from_reader(reader);
                let parser = Parser {
                    tx: &tx,
                    columns: &columns,
                };
                if let Err(e) = d.deserialize_map(parser).and_then(|_| d.end()) {
                    let _ = tx.send(Err(format!("GeoJSON: {e}")));
                }
            })?;
        Ok(Self {
            rx,
            worker: Some(worker),
        })
    }
}
impl PointSource for GeoJsonSource {
    fn next_point(&mut self) -> Result<Option<Point>> {
        Ok(self.next_sample()?.map(|s| s.point))
    }
    fn next_sample(&mut self) -> Result<Option<Sample>> {
        match self.rx.recv() {
            Ok(item) => Ok(Some(item?)),
            Err(_) => {
                if let Some(worker) = self.worker.take() {
                    worker.join().map_err(|_| "GeoJSON worker failed")?;
                }
                Ok(None)
            }
        }
    }
    fn location(&self, n: u64) -> String {
        format!("GeoJSON feature {n}")
    }
}
struct Parser<'a> {
    tx: &'a SyncSender<Item>,
    columns: &'a Columns,
}
impl Parser<'_> {
    fn emit<E: de::Error>(&self, v: &Value, n: u64, root: bool) -> std::result::Result<(), E> {
        let p = self
            .point(v, root)
            .map_err(|e| E::custom(format!("feature {n}: {e}")))?;
        self.tx.send(Ok(p)).map_err(|_| E::custom("reader closed"))
    }
    fn point(&self, v: &Value, root: bool) -> Result<Sample> {
        let g = match v["type"].as_str() {
            Some("Feature") => &v["geometry"],
            Some("Point") if root => v,
            _ => return Err("expected Feature".into()),
        };
        if v.get("crs").is_some() || g.get("crs").is_some() {
            return Err("legacy crs unsupported".into());
        }
        if g["type"] != "Point" {
            return Err("expected Point geometry".into());
        }
        let xy = g["coordinates"]
            .as_array()
            .filter(|a| (2..=3).contains(&a.len()) && a.iter().all(Value::is_number))
            .ok_or("expected numeric [lon,lat,z?]")?;
        let props = &v["properties"];
        if !props.is_null() && !props.is_object() {
            return Err("invalid properties".into());
        }
        let get = |name: &Option<String>, default: &str| -> Result<&Value> {
            let key = name.as_deref().unwrap_or(default);
            if name.is_some() && props.get(key).is_none() {
                return Err(format!("missing property: {key}").into());
            }
            Ok(&props[key])
        };
        let value = get(&self.columns.value, "value")?;
        let time = get(&self.columns.time, "timeMs")?;
        let point = Point {
            lon: xy[0].as_f64().ok_or("invalid lon")?,
            lat: xy[1].as_f64().ok_or("invalid lat")?,
            value: if value.is_null() {
                None
            } else {
                Some(value.as_f64().ok_or("expected numeric value")?)
            },
            time_ms: if time.is_null() {
                None
            } else {
                Some(time.as_i64().ok_or("expected integer timeMs")?)
            },
        };
        Ok(Sample {
            point,
            altitude_m: xy
                .get(2)
                .and_then(Value::as_f64)
                .or_else(|| props["altitudeM"].as_f64()),
        })
    }
}
impl<'de> Visitor<'de> for Parser<'_> {
    type Value = ();
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("GeoJSON object")
    }
    fn visit_map<M: de::MapAccess<'de>>(self, mut map: M) -> std::result::Result<(), M::Error> {
        let mut obj = Map::new();
        let mut collection = false;
        while let Some(key) = map.next_key::<String>()? {
            match key.as_str() {
                "features" if !collection => {
                    collection = true;
                    map.next_value_seed(&self)?;
                }
                "features" => return Err(M::Error::custom("duplicate features")),
                "crs" => return Err(M::Error::custom("legacy crs unsupported")),
                "type" | "geometry" | "coordinates" | "properties" => {
                    if obj.insert(key, map.next_value()?).is_some() {
                        return Err(M::Error::custom("duplicate member"));
                    }
                }
                _ => {
                    map.next_value::<IgnoredAny>()?;
                }
            }
        }
        let root = Value::Object(obj);
        if !collection {
            return self.emit(&root, 1, true);
        }
        if root["type"] != "FeatureCollection" {
            return Err(M::Error::custom("expected FeatureCollection"));
        }
        Ok(())
    }
}
impl<'de> DeserializeSeed<'de> for &Parser<'_> {
    type Value = ();
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> std::result::Result<(), D::Error> {
        d.deserialize_seq(self)
    }
}
impl<'de> Visitor<'de> for &Parser<'_> {
    type Value = ();
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("features array")
    }
    fn visit_seq<S: de::SeqAccess<'de>>(self, mut seq: S) -> std::result::Result<(), S::Error> {
        let mut n = 0;
        while let Some(v) = seq.next_element::<Value>()? {
            n += 1;
            self.emit(&v, n, false)?;
        }
        Ok(())
    }
}
