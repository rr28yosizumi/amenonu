//! Stage a finite quadtree of ordinary hosted Scene channels behind one release pointer.
use super::{Result, asset, file, safe};
use serde_json::{Value, json};
use std::{fs, io::Write, path::Path};

const MAX_LEVEL: u32 = 3;
fn id(s: &str) -> bool {
    safe(s) && s.len() <= 64 && s.as_bytes()[0].is_ascii_lowercase()
}
fn tile_id(name: &str) -> bool {
    let Some(name) = name.strip_prefix('t') else {
        return false;
    };
    let mut fields = name.split('-');
    let mut next = || {
        fields
            .next()
            .filter(|s| s.len() == 1)
            .and_then(|s| s.parse::<u32>().ok())
    };
    matches!((next(),next(),next()),(Some(z),Some(x),Some(y)) if z<=MAX_LEVEL && x < 1<<z && y < 1<<z)
        && fields.next().is_none()
}

pub(super) fn allowed(path: &str) -> bool {
    let Some((base, rest)) = path.split_once('/') else {
        return false;
    };
    let Some((name, rev)) = base.rsplit_once("-r") else {
        return false;
    };
    if !id(name)
        || !rev
            .parse::<u64>()
            .is_ok_and(|n| n > 0 && n.to_string() == rev)
    {
        return false;
    }
    if let Some((folder, rel)) = rest.split_once('/') {
        return folder
            .rsplit_once("-r")
            .is_some_and(|(tile, r)| r == rev && tile_id(tile))
            && (rel == "scene.json" || asset(rel));
    }
    rest.strip_suffix(".json").is_some_and(tile_id)
}

fn read(root: &Path, name: &str) -> Result<Value> {
    let f = file(root, name)?;
    if f.metadata()?.len() > 4 * 1024 * 1024 {
        return Err("wide metadata too large".into());
    }
    Ok(serde_json::from_reader(f)?)
}
fn number(v: &Value) -> Result<f64> {
    v.as_f64().ok_or_else(|| "expected coordinate".into())
}
fn near(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(a, b)| near(a, b))
        }
        _ => a
            .as_f64()
            .zip(b.as_f64())
            .is_some_and(|(x, y)| (x - y).abs() <= 1e-8),
    }
}
fn mercator(lat: f64) -> f64 {
    lat.to_radians().tan().asinh().to_degrees()
}
fn latitude(y: f64) -> f64 {
    y.to_radians().sinh().atan().to_degrees()
}

pub(super) fn publish(src: &Path, out: &Path) -> Result<()> {
    let input = read(src, "wide.json")?;
    let name = input["id"].as_str().filter(|s| id(s)).ok_or("wide id")?;
    let rev = input["revision"]
        .as_u64()
        .filter(|n| (1..=9007199254740991).contains(n))
        .ok_or("wide revision")?;
    let tiles = input["tiles"].as_array().ok_or("wide tiles")?;
    if input["version"] != 1
        || input["kind"] != "amenonu-wide"
        || !matches!(tiles.len(), 5 | 21 | 85)
    {
        return Err("expected complete 2x2, 4x4 or 8x8 pyramid".into());
    }
    let b = &input["bounds"];
    let (w, s, e, n) = (
        number(&b[0][0])?,
        number(&b[0][1])?,
        number(&b[1][0])?,
        number(&b[1][1])?,
    );
    let zoom = number(&tiles[0]["zoom"])?;
    let span = 720.0 / zoom.exp2();
    if !(w >= -180.0
        && e <= 180.0
        && s >= -85.05112878
        && n <= 85.05112878
        && (2.0..=22.0).contains(&zoom))
        || (e - w - span).abs() > 1e-8
        || (mercator(n) - mercator(s) - span).abs() > 1e-8
        || !near(b, &json!([[w, s], [e, n]]))
    {
        return Err("wide bounds".into());
    }
    fs::create_dir_all(out)?;
    let pointer = format!("{name}.json");
    if out.join(&pointer).try_exists()?
        && read(out, &pointer)?["revision"]
            .as_u64()
            .ok_or("bad pointer")?
            >= rev
    {
        return Err("revision must increase".into());
    }
    let release = out.join(format!("{name}-r{rev}"));
    if release.try_exists()? {
        return Err("release already exists".into());
    }
    let stage = tempfile::tempdir_in(out)?;
    let mut entries = Vec::new();
    for z in 0..=MAX_LEVEL {
        if entries.len() == tiles.len() {
            break;
        }
        let size = span / (1u32 << z) as f64;
        let level = zoom + z as f64;
        for y in 0..(1u32 << z) {
            for x in 0..(1u32 << z) {
                let tile = &tiles[entries.len()];
                let key = format!("t{z}-{x}-{y}");
                let left = w + x as f64 * size;
                let top = mercator(n) - y as f64 * size;
                let expected = json!([[left, latitude(top - size)], [left + size, latitude(top)]]);
                if tile["id"] != key
                    || tile["x"] != x
                    || tile["y"] != y
                    || tile["z"] != z
                    || level > 22.0
                    || !near(&tile["zoom"], &json!(level))
                    || !near(&tile["bounds"], &expected)
                {
                    return Err(format!("invalid extent, zoom or order at {key}").into());
                }
                let directory = src.join(format!("{key}-r{rev}"));
                if fs::symlink_metadata(&directory)?.is_symlink() {
                    return Err("symlink".into());
                }
                super::publish(&directory, stage.path())?;
                let scene = read(stage.path(), &format!("{key}-r{rev}/scene.json"))?;
                let center = json!([left + size / 2.0, latitude(top - size / 2.0)]);
                let presets = scene["presets"].as_array().ok_or("missing tile presets")?;
                if scene["id"] != key
                    || scene["revision"] != rev
                    || !near(&scene["bounds"], &expected)
                    || presets.is_empty()
                    || presets
                        .iter()
                        .any(|p| !near(&p["center"], &center) || !near(&p["zoom"], &json!(level)))
                {
                    return Err(format!("mismatched tile {key}").into());
                }
                entries.push(
                    json!({"id":key,"z":z,"x":x,"y":y,"zoom":tile["zoom"],"bounds":tile["bounds"]}),
                );
            }
        }
    }
    let index = json!({"version":1,"kind":"amenonu-wide","id":name,"revision":rev,"bounds":b,"tiles":entries});
    let mut next = tempfile::NamedTempFile::new_in(out)?;
    next.write_all(&serde_json::to_vec(&index)?)?;
    next.as_file().sync_all()?;
    fs::rename(stage.path(), &release)?;
    next.persist(out.join(&pointer))?;
    println!("{name}.json r{rev} ({} scenes)", entries.len());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn immutable_tile_paths() {
        assert!(allowed("city-r3/t3-7-7.json"));
        assert!(allowed("city-r3/t0-0-0-r3/scene.json"));
        assert!(allowed("city-r3/t1-1-1-r3/assets/map.png"));
        for p in [
            "city-r3/t1-2-1.json",
            "city-r3/t1-1-1-r4/scene.json",
            "city-r3/t1-1-1-r3/../secret",
            "city-r3/report.json",
            "city-r3/t0-0-0-r3/report.json",
        ] {
            assert!(!allowed(p));
        }
    }
    #[test]
    fn partial_tree_never_becomes_visible() -> Result<()> {
        let source = tempfile::tempdir()?;
        let out = tempfile::tempdir()?;
        let mut tiles = Vec::new();
        for z in 0..=1 {
            let step = 45.0 / (1 << z) as f64;
            for y in 0..(1 << z) {
                for x in 0..(1 << z) {
                    let id = format!("t{z}-{x}-{y}");
                    let l = x as f64 * step;
                    let t = 45.0 - y as f64 * step;
                    let b = json!([[l, latitude(t - step)], [l + step, latitude(t)]]);
                    let dir = source.path().join(format!("{id}-r1"));
                    fs::create_dir_all(&dir)?;
                    fs::write(
                        dir.join("scene.json"),
                        serde_json::to_vec(
                            &json!({"id":id,"schemaVersion":"amenonu-scene/1.0-draft.2","revision":1,"delivery":"hosted","bounds":b,"assets":[],"presets":[{"center":[l+step/2.0,latitude(t-step/2.0)],"zoom":4+z}]}),
                        )?,
                    )?;
                    tiles.push(json!({"id":id,"x":x,"y":y,"z":z,"zoom":4+z,"bounds":b}));
                }
            }
        }
        let mut index = json!({"id":"city","version":1,"kind":"amenonu-wide","revision":1,"bounds":tiles[0]["bounds"],"tiles":tiles,"private":"discard"});
        let file = source.path().join("wide.json");
        index["tiles"][4]["x"] = 0.into();
        fs::write(&file, serde_json::to_vec(&index)?)?;
        assert!(publish(source.path(), out.path()).is_err());
        assert_eq!(fs::read_dir(out.path())?.count(), 0);
        index["tiles"][4]["x"] = 1.into();
        fs::write(&file, serde_json::to_vec(&index)?)?;
        publish(source.path(), out.path())?;
        assert!(read(out.path(), "city.json")?.get("private").is_none());
        assert!(out.path().join("city-r1/t1-1-1-r1/scene.json").exists());
        assert!(publish(source.path(), out.path()).is_err());
        Ok(())
    }
}
