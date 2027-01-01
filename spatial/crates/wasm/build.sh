#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
cargo build --locked --release -p amenonu-spatial-wasm --target wasm32-unknown-unknown
wasm-bindgen --target web --out-dir target/web --out-name native \
  target/wasm32-unknown-unknown/release/amenonu_spatial_wasm.wasm
cp crates/wasm/web/worker.js crates/wasm/web/index.js crates/wasm/web/index.d.ts crates/wasm/web/package.json target/web/
