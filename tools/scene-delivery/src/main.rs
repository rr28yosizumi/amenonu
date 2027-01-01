//! Immutable map publication and authenticated collaboration on a loopback origin for Amenonu Scene.
mod access;
mod room;
mod wide;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::io::Read;
use std::{
    env, fs,
    io::{self, Write},
    path::Path,
};
use tiny_http::{Header, Method, Response, Server};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
fn safe(name: &str) -> bool {
    !name.is_empty()
        && name
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b"_-".contains(&c))
}
fn asset(name: &str) -> bool {
    let Some((path, ext)) = name.rsplit_once('.') else {
        return false;
    };
    matches!(ext, "json" | "png" | "geojson")
        && path.starts_with("assets/")
        && path.split('/').all(safe)
}
fn file(root: &Path, path: &str) -> Result<fs::File> {
    let mut p = root.to_owned();
    for part in path.split('/') {
        p.push(part);
        if fs::symlink_metadata(&p)?.is_symlink() {
            return Err("symlink".into());
        }
    }
    if !p.is_file() {
        return Err("not file".into());
    }
    Ok(fs::File::open(p)?)
}
fn publish(src: &Path, out: &Path) -> Result<()> {
    let mut manifest = file(src, "scene.json")?;
    if manifest.metadata()?.len() > 4194304 {
        return Err("manifest too large".into());
    }
    let doc: Value = serde_json::from_reader(&mut manifest)?;
    let id = doc["id"].as_str().filter(|s| safe(s)).ok_or("invalid id")?;
    let rev = doc["revision"]
        .as_u64()
        .filter(|v| *v > 0 && *v <= 9007199254740991)
        .ok_or("revision")?;
    if doc["delivery"] != "hosted"
        || !matches!(
            doc["schemaVersion"].as_str(),
            Some("amenonu-scene/1.0-draft.1" | "amenonu-scene/1.0-draft.2")
        )
    {
        return Err("use QGIS hosted output".into());
    }
    fs::create_dir_all(out)?;
    let pointer = out.join(format!("{id}.json"));
    if pointer.try_exists()? {
        let previous: Value = serde_json::from_reader(fs::File::open(&pointer)?)?;
        if previous["revision"].as_u64().ok_or("bad pointer")? >= rev {
            return Err("revision must increase".into());
        }
    }
    let stage = tempfile::tempdir_in(out)?;
    let bytes = serde_json::to_vec(&doc)?;
    fs::write(stage.path().join("scene.json"), &bytes)?;
    let mut index = json!({"version":1,"id":id,"revision":rev,"manifest":format!("{:x}",Sha256::digest(&bytes)),"assets":{}});
    let mut total = bytes.len() as u64;
    for entry in doc["assets"].as_array().ok_or("assets")? {
        let name = entry["path"]
            .as_str()
            .filter(|s| asset(s))
            .ok_or("bad asset path")?;
        if entry["redistributable"] != true {
            return Err("not redistributable".into());
        }
        let mut input = file(src, name)?;
        total += input.metadata()?.len();
        if total > 64 * 1024 * 1024 {
            return Err("package too large".into());
        }
        let path = stage.path().join(name);
        fs::create_dir_all(path.parent().unwrap())?;
        let mut output = fs::File::create_new(&path)?;
        io::copy(&mut input, &mut output)?;
        let mut hash = Sha256::new();
        io::copy(&mut fs::File::open(path)?, &mut hash)?;
        index["assets"][name] = format!("{:x}", hash.finalize()).into();
    }
    let mut next = tempfile::NamedTempFile::new_in(out)?;
    next.write_all(&serde_json::to_vec(&index)?)?;
    next.as_file().sync_all()?;
    let release = out.join(format!("{id}-r{rev}"));
    if release.try_exists()? {
        return Err("release already exists".into());
    }
    fs::rename(stage.path(), release)?;
    next.persist(pointer)?;
    println!("{id}.json r{rev} ({total} bytes)");
    Ok(())
}
fn allowed(path: &str) -> bool {
    if wide::allowed(path) {
        return true;
    }
    if let Some((prefix, rel)) = path.split_once('/') {
        return prefix
            .rsplit_once("-r")
            .is_some_and(|(id, n)| safe(id) && n.parse::<u64>().is_ok())
            && (rel == "scene.json" || asset(rel));
    }
    path.strip_suffix(".json").is_some_and(safe)
}
fn serve(root: &Path, port: u16, vault: Option<&Path>) -> Result<()> {
    if let Some(v) = vault
        && v.canonicalize()?.starts_with(root.canonicalize()?)
    {
        return Err("keep the vault outside the published root".into());
    }
    let mut rooms = room::Rooms::default();
    let server = Server::http(("127.0.0.1", port))?;
    println!("http://{}", server.server_addr());
    for mut request in server.incoming_requests() {
        let path = request.url().trim_start_matches('/').to_string();
        let room = path.strip_prefix("rooms/").filter(|v| access::valid(v));
        // The parent scene owns all revision and tile paths. Authorize against
        // that ID before reading a file or accepting a room operation.
        let scene = room
            .or_else(|| path.strip_suffix(".json").filter(|s| access::valid(s)))
            .or_else(|| path.split_once('/')?.0.rsplit_once("-r").map(|p| p.0));
        if let Some(dir) = vault {
            let token = request
                .headers()
                .iter()
                .find(|h| h.field.equiv("Authorization"))
                .and_then(|h| h.value.as_str().strip_prefix("Bearer "));
            let Some(who) = scene.and_then(|s| access::authenticate(dir, s, token?)) else {
                let _ =
                    request
                        .respond(Response::empty(401).with_header(
                            Header::from_bytes("WWW-Authenticate", "Bearer").unwrap(),
                        ));
                continue;
            };
            if let Some(id) = room {
                let mut bytes = Vec::new();
                let result = if request.method() != &Method::Post {
                    Err(405)
                } else if request
                    .as_reader()
                    .take(65537)
                    .read_to_end(&mut bytes)
                    .is_err()
                    || bytes.len() > 65536
                {
                    Err(413)
                } else if let Ok(op) = serde_json::from_slice(&bytes) {
                    rooms.exchange(dir, id, &who, &op)
                } else {
                    Err(400)
                };
                match result {
                    Ok(v) => {
                        let _ = request.respond(
                            Response::from_string(v.to_string())
                                .with_header(
                                    Header::from_bytes("Content-Type", "application/json").unwrap(),
                                )
                                .with_header(
                                    Header::from_bytes("Cache-Control", "private, no-store")
                                        .unwrap(),
                                ),
                        );
                    }
                    Err(code) => {
                        let _ = request.respond(Response::empty(code));
                    }
                }
                continue;
            }
        }
        if request.method() == &Method::Get
            && allowed(&path)
            && let Ok(body) = file(root, &path)
        {
            let mime = if path.ends_with(".png") {
                "image/png"
            } else {
                "application/json"
            };
            let cache = if vault.is_some() {
                "private, no-store"
            } else if path.contains('/') {
                "public, max-age=31536000, immutable"
            } else {
                "no-store"
            };
            let _ = request.respond(
                Response::from_file(body)
                    .with_header(Header::from_bytes("Content-Type", mime).unwrap())
                    .with_header(Header::from_bytes("Cache-Control", cache).unwrap()),
            );
        } else {
            let _ = request.respond(Response::empty(404));
        }
    }
    Ok(())
}
const USAGE: &str = "Usage: amenonu-delivery COMMAND
  publish SOURCE PUBLIC
  publish-wide SOURCE PUBLIC
  serve PUBLIC PORT
  serve-private PUBLIC PORT VAULT
  grant VAULT SCENE USER reader|editor|presenter TTL_SECONDS
  revoke VAULT SCENE USER";

fn main() -> Result<()> {
    let args: Vec<_> = env::args().skip(1).collect();
    match args.as_slice() {
        [op] if op == "--help" || op == "-h" => {
            println!("{USAGE}");
            Ok(())
        }
        [op, src, out] if op == "publish" => publish(src.as_ref(), out.as_ref()),
        [op, src, out] if op == "publish-wide" => wide::publish(src.as_ref(), out.as_ref()),
        [op, root, port] if op == "serve" => serve(root.as_ref(), port.parse()?, None),
        [op, root, port, dir] if op == "serve-private" => {
            serve(root.as_ref(), port.parse()?, Some(dir.as_ref()))
        }
        [op, dir, scene, user, role, ttl] if op == "grant" => {
            let token = access::grant(dir.as_ref(), scene, user, role, ttl.parse()?)?;
            println!("{token}");
            Ok(())
        }
        [op, dir, scene, user] if op == "revoke" => access::revoke(dir.as_ref(), scene, user),
        _ => Err(USAGE.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn allowlist() {
        for p in [
            "../secret",
            "demo-r1/../secret",
            "demo-r1/assets/../x.json",
            "demo.report.json",
            "demo-r1/other.json",
        ] {
            assert!(!allowed(p));
        }
        assert!(allowed("demo-r1/assets/map.png"));
    }
    #[test]
    fn atomic_publish() -> Result<()> {
        let root = tempfile::tempdir()?;
        let src = root.path();
        let out = src.join("out");
        let mut doc = json!({"id":"city","revision":1,"delivery":"hosted","schemaVersion":"amenonu-scene/1.0-draft.1","assets":[{"path":"assets/a.json","redistributable":true}]});
        fs::create_dir(src.join("assets"))?;
        fs::write(src.join("assets/a.json"), "{}")?;
        fs::write(src.join("scene.json"), doc.to_string())?;
        publish(src, &out)?;
        assert!(publish(src, &out).is_err());
        doc["revision"] = json!(2);
        doc["assets"][0]["redistributable"] = json!(false);
        fs::write(src.join("scene.json"), doc.to_string())?;
        assert!(publish(src, &out).is_err());
        assert!(!out.join("city-r2").exists());
        assert_eq!(
            serde_json::from_reader::<_, Value>(fs::File::open(out.join("city.json"))?)?["revision"],
            1
        );
        Ok(())
    }
}
