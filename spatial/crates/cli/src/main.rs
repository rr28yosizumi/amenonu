mod live;
mod optimize;
use amenonu_spatial_core::{Bin, Cube, CubeConfig, Dataset};
use amenonu_spatial_files::{Columns, Format, open_with_vertical};
use amenonu_spatial_pipeline::{Cancellation, GridJson, Options};
use std::path::Path;
use std::{
    env,
    ffi::OsString,
    fs::File,
    io::{self, BufReader, Read, Write},
    process::ExitCode,
};
const HELP: &str = "Usage: amenonu-spatial api-info\n       amenonu-spatial live CONFIG.json\n       amenonu-spatial <validate|normalize> <FILE|->\n       amenonu-spatial aggregate CONFIG.json <INPUT|-> [--format ndjson|csv|geojson|parquet|geoparquet|postgis|mysql] [--output PATH] [--output-format csv|geojson|parquet|geoparquet|postgis|mysql] [--lon NAME] [--lat NAME] [--value NAME] [--time NAME] [--geometry NAME] [--threads N] [--batch-size N] [--memory-mib N] [--max-cells N] [--no-spill] [--max-line-bytes N]\n       amenonu-spatial cube CONFIG.json INPUT [--output result.json] [input and execution options]\n       amenonu-spatial slice <CUBE.json|-> TIME_INDEX Z_INDEX\n       amenonu-spatial frame <CUBE.json|-> TIME_INDEX\n       amenonu-spatial validate-cube <CUBE.json|->";

struct AggregateArgs<'a> {
    opts: Options,
    line_bytes: usize,
    format: Option<Format>,
    output: Option<&'a Path>,
    output_format: Option<&'a str>,
    database: Option<&'a str>,
    columns: Columns,
    batch: usize,
}
fn parse_args(args: &[OsString]) -> Result<AggregateArgs<'_>, (u8, String)> {
    let mut opts = Options::default();
    let mut line_bytes = 1024 * 1024;
    let mut format = None;
    let mut output = None;
    let mut output_format = None;
    let mut database = None;
    let mut columns = Columns::default();
    let mut flags = args[2..].iter();
    while let Some(flag) = flags.next() {
        if flag == "--no-spill" {
            opts.allow_spill = false;
            continue;
        }
        let arg = flags
            .next()
            .and_then(|v| v.to_str())
            .filter(|v| !v.starts_with("--") && !v.trim().is_empty())
            .ok_or_else(|| (2, HELP.into()))?;
        let target = match flag.to_str() {
            Some("--output") => {
                if output.replace(Path::new(arg)).is_some() {
                    return Err((2, "duplicate output".into()));
                }
                continue;
            }
            Some("--output-format") => {
                if output_format.replace(arg).is_some() {
                    return Err((2, "duplicate output format".into()));
                }
                continue;
            }
            Some("--format") => {
                if format.is_some() || database.is_some() {
                    return Err((2, "duplicate format".into()));
                }
                match arg {
                    "mysql" | "postgis" => database = Some(arg),
                    _ => format = Some(arg.parse::<Format>().map_err(|e| (2, e))?),
                }
                continue;
            }
            Some("--lon") => Some(&mut columns.lon),
            Some("--lat") => Some(&mut columns.lat),
            Some("--value") => Some(&mut columns.value),
            Some("--time") => Some(&mut columns.time),
            Some("--geometry") => Some(&mut columns.geometry),
            _ => None,
        };
        if let Some(target) = target {
            *target = Some(arg.into());
            continue;
        }
        let value = arg
            .parse::<usize>()
            .ok()
            .filter(|n| *n > 0)
            .ok_or_else(|| (2, HELP.into()))?;
        match flag.to_str() {
            Some("--memory-mib") => opts.memory_mib = value,
            Some("--max-cells") => opts.max_cells = Some(value),
            Some("--threads") => opts.threads = value,
            Some("--batch-size") => opts.batch_size = value,
            Some("--max-line-bytes") => line_bytes = value,
            _ => return Err((2, HELP.into())),
        }
    }
    if line_bytes > 16 * 1024 * 1024 {
        return Err((2, "line limit must be 1..16777216 bytes".into()));
    }
    let (batch, _) = opts.limits().map_err(|e| (2, e.to_string()))?;
    Ok(AggregateArgs {
        opts,
        line_bytes,
        format,
        output,
        output_format,
        database,
        columns,
        batch,
    })
}
fn open_source(
    path: &Path,
    parsed: &mut AggregateArgs<'_>,
    _header: &Dataset,
    vertical: bool,
) -> Result<Box<dyn amenonu_spatial_pipeline::PointSource>, (u8, String)> {
    let columns = std::mem::take(&mut parsed.columns);
    let batch = parsed.batch;
    let line_bytes = parsed.line_bytes;
    let format = parsed.format.take();
    let database = parsed.database;
    let source: Box<dyn amenonu_spatial_pipeline::PointSource> = if let Some(db) = database {
        if columns != Columns::default() || path == Path::new("-") {
            return Err((
                2,
                "database input requires a config file with column mappings".into(),
            ));
        }
        #[cfg(any(feature = "postgis", feature = "mysql"))]
        {
            use amenonu_spatial_db::{DatabaseSource, Driver};
            let driver = match db {
                #[cfg(feature = "postgis")]
                "postgis" => Driver::Postgis,
                #[cfg(feature = "mysql")]
                "mysql" => Driver::Mysql,
                _ => return Err((2, format!("{db} driver disabled at build time"))),
            };
            let config = File::open(path).map_err(|e| (1, format!("database config: {e}")))?;
            Box::new(
                DatabaseSource::open(driver, config, _header.time, batch)
                    .map_err(|e| (1, e.to_string()))?,
            )
        }
        #[cfg(not(any(feature = "postgis", feature = "mysql")))]
        return Err((2, format!("{db} driver disabled at build time")));
    } else {
        open_with_vertical(
            path,
            format.unwrap_or_else(|| Format::infer(path)),
            columns,
            batch,
            line_bytes,
            vertical,
        )
        .map_err(|e| (1, format!("{}: {e}", path.display())))?
    };
    Ok(source)
}
fn open_sink(
    output: Option<&Path>,
    output_format: Option<&str>,
) -> Result<Box<dyn amenonu_spatial_pipeline::CellSink>, (u8, String)> {
    let sink: Box<dyn amenonu_spatial_pipeline::CellSink> = match (output, output_format) {
        (None, None) => Box::new(GridJson::new(io::BufWriter::new(io::stdout().lock()))),
        (None, Some(_)) => return Err((2, "--output required".into())),
        (Some(p), _) if p == Path::new("-") => {
            return Err((2, "use a file path for --output".into()));
        }
        (Some(p), Some(db @ ("postgis" | "mysql"))) => {
            #[cfg(any(feature = "postgis", feature = "mysql"))]
            {
                use amenonu_spatial_db::{DatabaseSink, Driver};
                let driver = match db {
                    #[cfg(feature = "postgis")]
                    "postgis" => Driver::Postgis,
                    #[cfg(feature = "mysql")]
                    "mysql" => Driver::Mysql,
                    _ => return Err((2, format!("{db} driver disabled at build time"))),
                };
                let f = File::open(p).map_err(|e| (1, format!("output config: {e}")))?;
                Box::new(DatabaseSink::new(driver, f).map_err(|e| (1, e.to_string()))?)
            }
            #[cfg(not(any(feature = "postgis", feature = "mysql")))]
            {
                let _ = p;
                return Err((2, format!("{db} driver disabled at build time")));
            }
        }
        (Some(p), choice) => {
            let kind = choice
                .or_else(|| p.extension()?.to_str())
                .ok_or_else(|| (2, "missing output format".to_string()))?;
            Box::new(amenonu_spatial_files::FileSink::new(
                p,
                kind.parse().map_err(|e| (2, e))?,
            ))
        }
    };
    Ok(sink)
}
fn aggregate(args: &[OsString], cube_mode: bool) -> Result<(), (u8, String)> {
    let mut parsed = parse_args(args)?;
    let output = parsed.output;
    let output_format = parsed.output_format;
    let database = parsed.database;
    let file = File::open(&args[0]).map_err(|e| (1, format!("config: {e}")))?;
    const LIMIT: u64 = 1024 * 1024;
    let mut bytes = Vec::new();
    file.take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| (1, e.to_string()))?;
    if bytes.len() as u64 > LIMIT {
        return Err((1, "config exceeds 1 MiB".into()));
    }
    let cube = if cube_mode {
        if output_format.is_some() || output.is_some_and(|p| p == Path::new("-")) {
            return Err((2, "cube writes JSON only; omit --output for stdout".into()));
        }
        Some(CubeConfig::read(bytes.as_slice()).map_err(|e| (1, e))?)
    } else {
        None
    };
    let vertical = cube.as_ref().is_some_and(|c| c.vertical.is_some());
    if vertical && database.is_some() {
        return Err((
            2,
            "vertical input requires altitudeM or Point Z from a file".into(),
        ));
    }
    let header = match &cube {
        Some(c) => c.dataset.clone(),
        None => Dataset::read(bytes.as_slice()).map_err(|e| (1, e))?,
    };
    let mut source = open_source(Path::new(&args[1]), &mut parsed, &header, vertical)?;
    let opts = parsed.opts;
    let report = if let Some(c) = cube {
        write_cube(&c, source.as_mut(), &opts, output).map_err(|e| (1, e.to_string()))?
    } else {
        let mut sink = open_sink(output, output_format)?;
        amenonu_spatial_pipeline::run(
            header,
            source.as_mut(),
            sink.as_mut(),
            &opts,
            &Cancellation::default(),
        )
        .map_err(|e| (1, e.to_string()))?
    };
    let s = report.stats;
    eprintln!(
        "included={} outside={} out_of_time={} missing={} cells={} threads={} batch_size={} cell_limit={} peak_cached_cells={} flushes={}",
        s.included,
        s.outside,
        s.out_of_time,
        s.missing,
        report.cells,
        opts.threads,
        report.batch_size,
        report.cell_limit,
        report.peak_cached_cells,
        report.flushes
    );
    Ok(())
}
fn write_cube(
    c: &CubeConfig,
    src: &mut dyn amenonu_spatial_pipeline::PointSource,
    opts: &Options,
    path: Option<&Path>,
) -> amenonu_spatial_pipeline::Result<amenonu_spatial_pipeline::Report> {
    let cancel = Cancellation::default();
    let Some(path) = path else {
        return amenonu_spatial_pipeline::run_cube(
            c,
            src,
            io::BufWriter::new(io::stdout().lock()),
            opts,
            &cancel,
        );
    };
    let dir = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    if path.try_exists()? {
        return Err("output already exists".into());
    }
    if !dir.is_dir() {
        return Err("invalid output directory".into());
    }
    let tmp = tempfile::NamedTempFile::new_in(dir)?;
    let report = amenonu_spatial_pipeline::run_cube(
        c,
        src,
        io::BufWriter::new(tmp.as_file()),
        opts,
        &cancel,
    )?;
    tmp.as_file().sync_all()?;
    tmp.persist_noclobber(path).map_err(|e| e.error)?;
    Ok(report)
}
fn run() -> Result<(), (u8, String)> {
    let args: Vec<_> = env::args_os().skip(1).collect();
    if args.first().is_some_and(|arg| arg == "optimize-geoparquet") {
        return optimize::run(&args[1..]);
    }
    if args.len() == 2 && args[0] == "live" {
        return live::run(Path::new(&args[1])).map_err(|e| (1, e));
    }
    if args.len() == 1 && args[0] == "api-info" {
        let mut info = amenonu_spatial_core::api_info();
        let drivers: Vec<_> = [
            ("postgis", cfg!(feature = "postgis")),
            ("mysql", cfg!(feature = "mysql")),
        ]
        .into_iter()
        .filter_map(|(name, on)| on.then_some(name))
        .collect();
        info["cli"] =
            serde_json::json!({"live":{"protocol":1,"maxCells":live::MAX_CELLS},"drivers":drivers});
        return writeln!(io::stdout().lock(), "{}", info).map_err(|e| (1, e.to_string()));
    }
    if args.len() == 1 && (args[0] == "--version" || args[0] == "-V") {
        println!("amenonu-spatial {}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }
    if args.len() == 1 && (args[0] == "--help" || args[0] == "-h") {
        println!("{HELP}\n       {}", optimize::USAGE);
        return Ok(());
    }
    if args.len() >= 3 && (args[0] == "aggregate" || args[0] == "cube") {
        return aggregate(&args[1..], args[0] == "cube");
    }
    if (args.len() == 3 && args[0] == "frame")
        || (args.len() == 4 && args[0] == "slice")
        || (args.len() == 2 && args[0] == "validate-cube")
    {
        let c = if args[1] == "-" {
            Cube::read(io::stdin().lock())
        } else {
            Cube::read(BufReader::new(
                File::open(&args[1]).map_err(|e| (1, e.to_string()))?,
            ))
        }
        .map_err(|e| (1, e))?;
        let mut out = io::stdout().lock();
        if args[0] == "frame" {
            let time = args[2]
                .to_str()
                .and_then(|s| s.parse().ok())
                .ok_or_else(|| (2, HELP.to_string()))?;
            writeln!(out, "{}", c.frame(time).map_err(|e| (1, e))?)
        } else if args[0] == "slice" {
            let idx = |i: usize| {
                args[i]
                    .to_str()
                    .and_then(|s| s.parse::<u32>().ok())
                    .ok_or_else(|| (2, HELP.to_string()))
            };
            let grid = c
                .slice(Bin {
                    time: idx(2)?,
                    z: idx(3)?,
                })
                .map_err(|e| (1, e))?;
            grid.write(&mut out).map_err(|e| (1, e))?;
            writeln!(out)
        } else {
            writeln!(
                out,
                "OK schemaVersion={} cells={}",
                c.schema_version,
                c.cells.len()
            )
        }
        .map_err(|e| (1, e.to_string()))?;
        return Ok(());
    }
    if args.len() != 2 || (args[0] != "validate" && args[0] != "normalize") {
        return Err((2, HELP.into()));
    }
    let data = if args[1] == "-" {
        Dataset::read(io::stdin().lock())
    } else {
        let file =
            File::open(&args[1]).map_err(|e| (1, format!("{}: {e}", args[1].to_string_lossy())))?;
        Dataset::read(BufReader::new(file))
    }
    .map_err(|e| (1, e))?;
    let mut out = io::stdout().lock();
    if args[0] == "normalize" {
        data.write(&mut out).map_err(|e| (1, e))?;
        writeln!(out)
    } else {
        writeln!(
            out,
            "OK schemaVersion={} cells={}",
            data.schema_version,
            data.cells.len()
        )
    }
    .map_err(|e| (1, e.to_string()))
}
fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err((code, msg)) => {
            eprintln!("{msg}");
            ExitCode::from(code)
        }
    }
}
