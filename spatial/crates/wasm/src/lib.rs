//! WASM frontend. Only the portable aggregation core is linked.
use amenonu_spatial_core::{Dataset, Session};
use wasm_bindgen::prelude::*;
fn error(s: String) -> JsError {
    JsError::new(&s)
}

#[wasm_bindgen]
pub struct Engine(Session);

#[wasm_bindgen]
impl Engine {
    #[wasm_bindgen(constructor)]
    pub fn new(config: &str, limit: Option<u32>) -> Result<Engine, JsError> {
        Session::new(config, limit.map(|n| n as usize))
            .map(Self)
            .map_err(error)
    }
    pub fn push_ndjson(&mut self, rows: &str) -> Result<(), JsError> {
        self.0.push_ndjson(rows).map_err(error)
    }
    pub fn push_batch(&mut self, rows: &str) -> Result<(), JsError> {
        self.0.push_batch_json(rows).map_err(error)
    }
    pub fn stats(&self) -> Result<String, JsError> {
        self.0.stats_json().map_err(error)
    }
    pub fn finish(&mut self) -> Result<String, JsError> {
        self.0.finish_json().map_err(error)
    }
}
#[wasm_bindgen]
pub fn cell_id(config: &str, lon: f64, lat: f64) -> Result<Option<String>, JsError> {
    Dataset::read(config.as_bytes())
        .and_then(|d| d.grid.cell_id(lon, lat))
        .map_err(error)
}
#[wasm_bindgen]
pub fn validate_grid(grid: &str) -> Result<(), JsError> {
    Dataset::read(grid.as_bytes()).map(|_| ()).map_err(error)
}

#[wasm_bindgen]
pub fn slice_cube(json: &str, time: u32, z: u32) -> Result<String, JsError> {
    amenonu_spatial_core::Cube::slice_json(json, time, z).map_err(error)
}
#[wasm_bindgen]
pub fn validate_cube(json: &str) -> Result<(), JsError> {
    amenonu_spatial_core::Cube::read(json.as_bytes())
        .map(|_| ())
        .map_err(error)
}

#[wasm_bindgen]
pub fn cube_frame(json: &str, time: u32) -> Result<String, JsError> {
    amenonu_spatial_core::Cube::frame_json(json, time).map_err(error)
}

#[wasm_bindgen]
pub fn api_info() -> String {
    amenonu_spatial_core::api_info().to_string()
}
