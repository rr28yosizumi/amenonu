use super::{Result, safe};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};
use subtle::ConstantTimeEq;

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
pub fn valid(s: &str) -> bool {
    safe(s) && s.len() <= 64 && s.as_bytes()[0].is_ascii_lowercase()
}
pub fn write(dir: &Path, name: &str, data: &Value) -> Result<()> {
    fs::create_dir_all(dir)?;
    let mut f = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer(&mut f, data)?;
    f.flush()?;
    f.as_file().sync_all()?;
    f.persist(dir.join(name))?;
    Ok(())
}
fn names(scene: &str, user: &str) -> Result<String> {
    if !valid(scene) || !valid(user) {
        return Err("invalid scene or subject".into());
    }
    Ok(format!("{scene}.{user}.grant"))
}
pub fn grant(dir: &Path, scene: &str, user: &str, role: &str, ttl: u64) -> Result<String> {
    let name = names(scene, user)?;
    if !matches!(role, "reader" | "editor" | "presenter") || !(1..=31536000).contains(&ttl) {
        return Err("role or TTL".into());
    }
    let mut key = [0u8; 32];
    getrandom::fill(&mut key).map_err(|_| "random source")?;
    let secret = key.iter().map(|b| format!("{b:02x}")).collect::<String>();
    let token = format!("{user}.{secret}");
    let digest = format!("{:x}", Sha256::digest(&token));
    write(
        dir,
        &name,
        &json!({"role":role,"expires":now()+ttl,"digest":digest}),
    )?;
    Ok(token)
}
pub fn revoke(dir: &Path, scene: &str, user: &str) -> Result<()> {
    fs::remove_file(dir.join(names(scene, user)?))?;
    Ok(())
}
pub struct Identity {
    pub user: String,
    pub role: String,
}
pub fn authenticate(dir: &Path, scene: &str, token: &str) -> Option<Identity> {
    let (user, _) = token.split_once('.')?;
    let name = names(scene, user).ok()?;
    let grant: Value = serde_json::from_slice(&fs::read(dir.join(name)).ok()?).ok()?;
    let role = grant["role"].as_str()?;
    let digest = format!("{:x}", Sha256::digest(token));
    if !matches!(role, "reader" | "editor" | "presenter")
        || grant["expires"].as_u64()? <= now()
        || !bool::from(
            digest
                .as_bytes()
                .ct_eq(grant["digest"].as_str()?.as_bytes()),
        )
    {
        return None;
    }
    Some(Identity {
        user: user.into(),
        role: role.into(),
    })
}
#[test]
fn rotation_expiry_and_revoke() -> Result<()> {
    let d = tempfile::tempdir()?;
    let dir = d.path();
    let token = grant(dir, "city", "mei", "editor", 60)?;
    assert!(authenticate(dir, "city", &token).is_some());
    assert!(authenticate(dir, "hill", &token).is_none());
    let t = grant(dir, "city", "mei", "reader", 60)?;
    assert!(authenticate(dir, "city", &token).is_none());
    let name = names("city", "mei")?;
    let mut rec: Value = serde_json::from_slice(&fs::read(dir.join(&name))?)?;
    rec["expires"] = json!(now());
    write(dir, &name, &rec)?;
    assert!(authenticate(dir, "city", &t).is_none());
    let t = grant(dir, "city", "mei", "editor", 60)?;
    revoke(dir, "city", "mei")?;
    assert!(authenticate(dir, "city", &t).is_none());
    Ok(())
}
