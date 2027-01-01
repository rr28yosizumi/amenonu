//! The loopback origin serializes edits. Presence is transient and never written to disk.
use crate::access::{self, Identity};
use serde_json::{Value, json};
use std::{collections::BTreeMap, fs, path::Path};
type Status<T> = Result<T, u16>;
#[derive(Default)]
pub struct Rooms {
    peers: BTreeMap<(String, String), (u64, Value)>,
}
fn vector(v: &Value, n: usize, max: f64) -> bool {
    v.as_array().is_some_and(|p| {
        p.len() == n && p.iter().all(|x| x.as_f64().is_some_and(|x| x.abs() <= max))
    })
}
fn point(v: &Value) -> bool {
    vector(v, 2, 180.) && v[1].as_f64().unwrap().abs() <= 85.05112878
}
fn short(v: &Value) -> bool {
    v.as_str().is_some_and(|s| s.len() <= 512)
}
fn drawing(v: &Value) -> bool {
    let Some(p) = v["points"].as_array() else {
        return false;
    };
    let min = match v["kind"].as_str() {
        Some("pin") if p.len() == 1 => 1,
        Some("line") => 2,
        Some("area") => 3,
        _ => return false,
    };
    p.len() >= min && p.len() <= 512 && p.iter().all(point) && short(&v["label"])
}
fn view(v: &Value) -> bool {
    point(&v["center"])
        && v["zoom"]
            .as_f64()
            .is_some_and(|z| (2.0..=22.0).contains(&z))
        && vector(&v["position"], 3, 1e5)
        && vector(&v["rotation"], 4, 1.)
        && v["scale"]
            .as_f64()
            .is_some_and(|s| (0.00001..=1e5).contains(&s))
        && vector(&v["eye"], 3, 1e5)
        && vector(&v["look"], 4, 1.)
}
fn analysis(v: &Value) -> bool {
    short(&v["metric"])
        && v["timeMs"]
            .as_i64()
            .is_some_and(|i| i.unsigned_abs() <= 9007199254740991)
        && v["band"].as_u64().is_some_and(|i| i <= 1000000)
        && v["threshold"].as_f64().is_some()
        && (v["area"].is_null() || v["area"].as_str().is_some_and(access::valid))
}
impl Rooms {
    pub fn exchange(&mut self, dir: &Path, id: &str, who: &Identity, op: &Value) -> Status<Value> {
        let now = access::now();
        self.peers.retain(|_, (t, _)| now < *t + 10);
        let name = format!("{id}.room");
        let mut doc: Value = match fs::read(dir.join(&name)) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| 500u16)?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                json!({"version":0,"drawings":{},"analysis":null,"view":null})
            }
            _ => return Err(500),
        };
        let user = &who.user;
        let key = (id.to_owned(), user.clone());
        match op["type"].as_str() {
            Some("leave") => {
                self.peers.remove(&key);
            }
            Some("sync") => {
                let p = &op["pose"];
                if !p.is_null() {
                    if !p.as_object().is_some_and(|o| {
                        o.iter().all(|(k, v)| {
                            matches!(k.as_str(), "head" | "left" | "right" | "pointer")
                                && vector(v, 3, 1e5)
                        })
                    }) {
                        return Err(400);
                    }
                    if self.peers.len() >= 512 && !self.peers.contains_key(&key) {
                        return Err(429);
                    }
                    self.peers.insert(key, (now, p.clone()));
                }
            }
            Some(action @ ("put" | "remove" | "analysis" | "view")) => {
                if who.role == "reader" || action == "view" && who.role != "presenter" {
                    return Err(403);
                }
                let version = doc["version"].as_u64().ok_or(500u16)?;
                if op["version"].as_u64() != Some(version) {
                    return Err(409);
                }
                let v = &op["value"];
                match action {
                    "put" | "remove" => {
                        let k = op["id"]
                            .as_str()
                            .filter(|s| access::valid(s))
                            .ok_or(400u16)?;
                        if action == "remove" {
                            doc["drawings"].as_object_mut().ok_or(500u16)?.remove(k);
                            if doc["analysis"]["area"] == k {
                                doc["analysis"]["area"] = Value::Null
                            }
                        } else if drawing(v) {
                            doc["drawings"][k] = json!({"kind":v["kind"],"points":v["points"],"label":v["label"],"author":user})
                        } else {
                            return Err(400);
                        }
                    }
                    "view" if view(v) => {
                        doc["view"] = v.clone();
                        doc["presenter"] = json!(user)
                    }
                    "analysis" if analysis(v) => {
                        if let Some(a) = v["area"].as_str()
                            && doc["drawings"][a]["kind"] != "area"
                        {
                            return Err(400);
                        }
                        doc["analysis"] = v.clone()
                    }
                    _ => return Err(400),
                }
                doc["version"] = json!(version + 1);
                if serde_json::to_vec(&doc).map_err(|_| 500u16)?.len() > 1024 * 1024 {
                    return Err(413);
                }
                access::write(dir, &name, &doc).map_err(|_| 500u16)?;
            }
            _ => return Err(400),
        }
        let peers: BTreeMap<_, _> = self
            .peers
            .iter()
            .filter(|((s, _), _)| s == id)
            .map(|((_, u), (_, v))| (u, v))
            .collect();
        if op["type"] == "sync" && op["version"] == doc["version"] {
            doc = Value::Null
        }
        Ok(json!({"user":user,"role":who.role,"peers":peers,"state":doc}))
    }
}
