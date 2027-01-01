//! CPython extension. Parsing and aggregation run outside the interpreter lock.
use amenonu_spatial_core::{Cube, CubeConfig, Dataset, Session};
use amenonu_spatial_files::{Columns, Format};
use amenonu_spatial_pipeline::{Cancellation, GridJson, Options};
use pyo3::{exceptions::PyValueError, prelude::*};
use std::path::PathBuf;

#[pyclass]
struct Engine(Session);

#[pymethods]
impl Engine {
    #[new]
    #[pyo3(signature=(config, limit=None))]
    fn new(config: &str, limit: Option<usize>) -> PyResult<Self> {
        Session::new(config, limit)
            .map(Self)
            .map_err(PyValueError::new_err)
    }
    fn push_ndjson(&mut self, py: Python<'_>, rows: &str) -> PyResult<()> {
        py.detach(|| self.0.push_ndjson(rows))
            .map_err(PyValueError::new_err)
    }
    fn push_batch(&mut self, py: Python<'_>, rows: &str) -> PyResult<()> {
        py.detach(|| self.0.push_batch_json(rows))
            .map_err(PyValueError::new_err)
    }
    fn stats(&self) -> PyResult<String> {
        self.0.stats_json().map_err(PyValueError::new_err)
    }
    fn finish(&mut self, py: Python<'_>) -> PyResult<String> {
        py.detach(|| self.0.finish_json())
            .map_err(PyValueError::new_err)
    }
}

#[pyfunction]
fn cell_id(config: &str, lon: f64, lat: f64) -> PyResult<Option<String>> {
    Dataset::read(config.as_bytes())
        .and_then(|d| d.grid.cell_id(lon, lat))
        .map_err(PyValueError::new_err)
}
#[pyfunction]
fn validate_grid(grid: &str) -> PyResult<()> {
    Dataset::read(grid.as_bytes())
        .map(|_| ())
        .map_err(PyValueError::new_err)
}

#[pyfunction]
#[pyo3(signature=(config,path,format,columns,threads,memory_mib))]
fn aggregate_file(
    py: Python<'_>,
    config: &str,
    path: PathBuf,
    format: Option<&str>,
    columns: std::collections::HashMap<String, String>,
    threads: Option<usize>,
    memory_mib: usize,
) -> PyResult<String> {
    let mut opts = Options {
        memory_mib,
        ..Options::default()
    };
    if let Some(n) = threads {
        opts.threads = n
    }
    let mut c = Columns::default();
    for (key, v) in columns {
        match key.as_str() {
            "lon" => c.lon = Some(v),
            "lat" => c.lat = Some(v),
            "timeMs" => c.time = Some(v),
            "geometry" => c.geometry = Some(v),
            "value" => c.value = Some(v),
            _ => {
                return Err(PyValueError::new_err(format!(
                    "unknown column mapping: {key}"
                )));
            }
        }
    }
    let format = format
        .map(str::parse)
        .transpose()
        .map_err(PyValueError::new_err)?
        .unwrap_or_else(|| Format::infer(&path));
    py.detach(move || -> amenonu_spatial_pipeline::Result<String> {
        if serde_json::from_str::<serde_json::Value>(config)?
            .get("dataset")
            .is_some()
        {
            let cfg = CubeConfig::read(config.as_bytes())?;
            let mut source = amenonu_spatial_files::open_with_vertical(
                &path,
                format,
                c,
                opts.limits()?.0,
                1024 * 1024,
                cfg.vertical.is_some(),
            )?;
            let mut buf = Vec::new();
            amenonu_spatial_pipeline::run_cube(
                &cfg,
                source.as_mut(),
                &mut buf,
                &opts,
                &Cancellation::default(),
            )?;
            return Ok(String::from_utf8(buf)?);
        }
        let header = Dataset::read(config.as_bytes())?;
        let mut source =
            amenonu_spatial_files::open(&path, format, c, opts.limits()?.0, 1024 * 1024)?;
        let mut buf = Vec::new();
        amenonu_spatial_pipeline::run(
            header,
            source.as_mut(),
            &mut GridJson::new(&mut buf),
            &opts,
            &Cancellation::default(),
        )?;
        Ok(String::from_utf8(buf)?)
    })
    .map_err(|e| match e.downcast::<std::io::Error>() {
        Ok(io) => (*io).into(),
        Err(err) => PyValueError::new_err(err.to_string()),
    })
}
#[pyfunction]
fn slice_cube(py: Python<'_>, json: &str, time: u32, z: u32) -> PyResult<String> {
    py.detach(|| Cube::slice_json(json, time, z))
        .map_err(PyValueError::new_err)
}
#[pyfunction]
fn validate_cube(py: Python<'_>, json: &str) -> PyResult<()> {
    py.detach(|| Cube::read(json.as_bytes()).map(|_| ()))
        .map_err(PyValueError::new_err)
}
#[pyfunction]
fn cube_frame(py: Python<'_>, json: &str, time: u32) -> PyResult<String> {
    py.detach(|| Cube::frame_json(json, time))
        .map_err(PyValueError::new_err)
}
#[pyfunction]
fn api_info() -> String {
    amenonu_spatial_core::api_info().to_string()
}
#[pymodule]
fn _native(m: &Bound<'_, PyModule>) -> PyResult<()> {
    m.add("__version__", env!("CARGO_PKG_VERSION"))?;
    m.add_class::<Engine>()?;
    m.add_function(wrap_pyfunction!(api_info, m)?)?;
    m.add_function(wrap_pyfunction!(cube_frame, m)?)?;
    m.add_function(wrap_pyfunction!(slice_cube, m)?)?;
    m.add_function(wrap_pyfunction!(validate_cube, m)?)?;
    m.add_function(wrap_pyfunction!(aggregate_file, m)?)?;
    m.add_function(wrap_pyfunction!(cell_id, m)?)?;
    m.add_function(wrap_pyfunction!(validate_grid, m)?)?;
    Ok(())
}
