# Amenonu

[日本語](README.md) · **English** · [Security](SECURITY.md) · [Development guide (Japanese)](docs/development.md) · [First preview downloads and limitations](RELEASE_NOTES.md)

**Amenonu is an open-source TypeScript SDK for building XR, VR and AR applications with geospatial data.**

Combine 3D buildings from PLATEAU with PMTiles maps, elevation data and field observations. Let users explore a city on a tabletop, then move down to street level to see how buildings and terrain shape the view.

![Amenonu City Lab displaying traffic observations on a 3D map](docs/images/overview.png)

## Bring your data into an XR app

Start with the [SDK installation and code sample](sdk/docs/quickstart.md#自分のアプリに組み込む). The SDK uses Three.js, MapLibre GL JS and WebXR. You can use it independently of QGIS.

| Data | What you can build |
| --- | --- |
| PLATEAU | Load 3D buildings and switch levels of detail. |
| PMTiles | Read tiles for the visible area from a map archive. |
| Digital elevation models (DEM) | Render terrain from elevation tiles and inspect [cross-sections](sdk/docs/sections.md). |
| GeoJSON | [Overlay points, lines and polygons](sdk/docs/api.md) for facilities, roads and boundaries. |
| Point clouds and time series | Display XYZ or XYZRGB points and compare observations over time in [City Lab](sdk/docs/city-lab.md). |

We aim to make survey data such as Japan’s Digital Mapping (DM) files easier to use in XR. Direct DM import is not available yet. Convert features to a supported format such as GeoJSON and check the coordinate reference system before loading them.

## Try the sample city

On Windows with Node.js 24 and Corepack, run `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tools\windows.ps1 Dev` from the repository root. Use `Build` instead of `Dev` for both CLIs and the QGIS ZIP. This also requires rustup, MSVC C++ build tools and a Windows SDK. See the [Windows guide (Japanese)](docs/windows.md).

Use Node.js 24, pnpm 11 and a WebGL 2 browser. From the repository root, run

```sh
cd sdk
pnpm install --frozen-lockfile
pnpm dev
```

Open [the sample city](http://127.0.0.1:5173/apps/hello/) on the local development server. If Vite prints a different port, use that port. A synthetic city should appear without downloading map archives or connecting a headset. The sample interface and most detailed guides are in Japanese.

| Local path | What to try |
| --- | --- |
| [`/apps/import/`](sdk/apps/import/) | Overlay GeoJSON and CSV, inspect attributes and check a PMTiles vector archive. [Input guide in Japanese](sdk/docs/input.md) |
| [`/apps/hello/`](sdk/apps/hello/) | Compare one and four maps and run a 30-second performance check. |
| [`/apps/walk/`](sdk/apps/walk/) | Switch between the tabletop and street level. Preview the controller menu on your desktop. |
| [`/apps/ar/`](sdk/apps/ar/) | Preview a tabletop Scene ZIP and adjust its scale. Use a compatible device for AR placement. |
| [`/apps/lab/`](sdk/apps/lab/) | Inspect a point cloud, switch floors and filter traffic observations. Shared editing requires a room server. |
| [`/apps/wide/`](sdk/apps/wide/) | Connect to a published wide-area index and load a selected tile. |

## Explore the features

| [Spatial aggregation](docs/images/grid-layers.png) | [City Lab](docs/images/city-lab.png) |
| --- | --- |
| ![Hexagonal columns and a square grid in the QGIS viewer](docs/images/grid-layers.png) | ![City model with point cloud, traffic values and time controls](docs/images/city-lab.png) |
| Compare overlapping layers and cell values. | Filter observations by time, metric and area. |
| **[Terrain profile](docs/images/terrain-profile.png)** | **[Walk mode](docs/images/walk.png)** |
| ![Cross-section through a sloping surface with 3D buildings](docs/images/terrain-profile.png) | ![Desktop preview of controller options and minimap](docs/images/walk.png) |
| Read elevation and slope along a line. | Preview navigation settings before entering VR. |

These screenshots use synthetic data and desktop rendering. Hardware testing is still in progress. Immersive modes require device support for the requested WebXR session and a secure context. Use trusted HTTPS when connecting from another device. See the [device test plan](sdk/docs/xr-validation.md).

## Optional workflow with QGIS

The QGIS plugin is one way to connect map data to XR apps. Use it to choose layers, preview styles and export data together with display settings.

1. **Build the plugin.** Install stable Rust and Python 3. With the SDK dependencies installed, run the following from the repository root.

   ```sh
   (cd sdk && pnpm build:sdk)
   (cd spatial && cargo build --release --locked -p amenonu-spatial)
   (cd qgis && node viewer/build.mjs && sh package.sh)
   ```

2. **Inspect the area.** Install the ZIP from `qgis/build/` using the QGIS plugin manager. Set the Spatial CLI path to `spatial/target/release/amenonu-spatial` for grid aggregation. Try [the sample points](qgis/sample.geojson), or choose a DEM and background for [terrain measurements](qgis/USAGE.md#標高計測と地形断面).
3. **Export a Scene.** Select the extent and layers, check the attribution and redistribution rights, then export a [Scene ZIP](qgis/SCENE.md) for the AR sample. Large areas can be split into [multiple levels of detail](spec/scene/wide.md). The wide-area viewer displays one tile per map at a time.
4. **Deploy if needed.** Run `pnpm build:hello` in `sdk/` and serve the contents of `build-hello/` over HTTPS. Use the [delivery CLI](tools/scene-delivery/README.md) for versioned assets, private access or [collaboration](sdk/docs/city-lab.md). Keep private files outside the web root. Live QGIS terrain updates currently require a WebXR browser on the same PC as QGIS.

## Repository

| Directory | Contents |
| --- | --- |
| [sdk/](sdk/README.md) | Browser SDK, [API](sdk/docs/api.md), samples and [package installation](sdk/docs/quickstart.md#自分のアプリに組み込む) |
| [qgis/](qgis/README.md) | QGIS plugin, 3D viewer and Scene export |
| [spatial/](spatial/README.md) | Spatial aggregation engine and command-line tools |
| [tools/scene-delivery/](tools/scene-delivery/README.md) | Publication, authentication and collaboration rooms |
| [spec/](spec/) | [Grid](spec/grid/README.md), [Cube](spec/cube/README.md), [draft Scene format](spec/scene/README.md) and [QGIS protocol](spec/protocol/protocol.md) |
| [tests/](tests/) | Interoperability tests and reference data |

## Tests

Run the checks for the components you change. The SDK interoperability check uses the Rust toolchain.

```sh
(cd sdk && pnpm check && pnpm test && pnpm build:sdk && pnpm test:spatial-interop)
(cd spatial && cargo test --workspace --locked)
(cd tools/scene-delivery && cargo test --locked)
python3 qgis/tests/test_stream.py
python3 qgis/tests/test_scene_export.py
```

Use synthetic inputs and remove personal information from public reports. Follow the [security policy](SECURITY.md) for sensitive findings.

## License and data

See the [Apache License 2.0](LICENSE), [SDK notice](sdk/NOTICE) and [third-party notices](sdk/THIRD_PARTY_NOTICES.txt). Maps, imagery, fonts and services have their own [attribution and distribution terms](sdk/README.md#データと権利). National map archives and release packages are excluded from Git.
