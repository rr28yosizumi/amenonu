use amenonu_spatial_files::optimize::{Sort, rewrite};
use std::{
    ffi::OsString,
    fs,
    path::{Path, PathBuf},
};

pub const USAGE: &str = "amenonu-spatial optimize-geoparquet INPUT --output PATH [--sort hilbert|none] [--row-group-size N]";

fn files(input: &Path, output: &Path) -> std::io::Result<Vec<(PathBuf, PathBuf)>> {
    if !input.is_dir() {
        return Ok(vec![(input.into(), output.into())]);
    }
    let mut jobs = vec![];
    for entry in fs::read_dir(input)? {
        let entry = entry?;
        let path = entry.path();
        if entry.file_type()?.is_file()
            && path.extension().and_then(|s| s.to_str()).is_some_and(|s| {
                s.eq_ignore_ascii_case("parquet") || s.eq_ignore_ascii_case("geoparquet")
            })
        {
            jobs.push((path, output.join(entry.file_name())));
        }
    }
    jobs.sort();
    if !jobs.is_empty() {
        fs::create_dir_all(output)?;
    }
    Ok(jobs)
}

pub fn run(args: &[OsString]) -> Result<(), (u8, String)> {
    if args.len() == 1 && (args[0] == "--help" || args[0] == "-h") {
        println!(
            "Usage: {USAGE}\nINPUT and PATH are both files or both directories. Directories are processed non-recursively.\nDefaults: --sort hilbert --row-group-size 128. Use --sort none to retain input order.\nHilbert sort holds one file in memory. Existing files are never overwritten."
        );
        return Ok(());
    }
    let usage = || (2, format!("Usage: {USAGE}"));
    let (src, flags) = args.split_first().ok_or_else(usage)?;
    let mut out = None;
    let mut size = None;
    let mut order = None;
    for pair in flags.chunks(2) {
        let [flag, val] = pair else {
            return Err(usage());
        };
        if val.is_empty() || val.to_string_lossy().starts_with("--") {
            return Err(usage());
        }
        match flag.to_str() {
            Some("--output") if out.is_none() => out = Some(Path::new(val)),
            Some("--row-group-size") if size.is_none() => {
                size = Some(
                    val.to_str()
                        .and_then(|v| v.parse::<usize>().ok())
                        .filter(|n| *n > 0)
                        .ok_or_else(|| (2, "--row-group-size must be a positive integer".into()))?,
                );
            }
            Some("--sort") if order.is_none() => {
                order = Some(match val.to_str() {
                    Some("hilbert") => Sort::Hilbert,
                    Some("none") => Sort::None,
                    _ => return Err((2, "--sort must be hilbert or none".into())),
                })
            }
            _ => return Err(usage()),
        }
    }
    let output = out.ok_or_else(usage)?;
    let jobs = files(Path::new(src), output).map_err(|e| (1, e.to_string()))?;
    if jobs.is_empty() {
        return Err((1, "no .parquet or .geoparquet files found".into()));
    }
    for (_, dst) in &jobs {
        if dst.try_exists().map_err(|e| (1, e.to_string()))? {
            return Err((1, format!("output already exists: {}", dst.display())));
        }
    }
    for (input, dst) in jobs {
        let report = rewrite(
            &input,
            &dst,
            order.unwrap_or(Sort::Hilbert),
            size.unwrap_or(128),
        )
        .map_err(|e| (1, format!("{}: {e}", input.display())))?;
        println!(
            "{} rows={} row_groups={}",
            dst.display(),
            report.rows,
            report.groups
        );
    }
    Ok(())
}
