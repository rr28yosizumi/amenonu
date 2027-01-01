import { Aggregator, apiInfo, type CubeConfig, type Cube, type Dataset } from "../../target/web/index.js";

declare const grid: Dataset;
declare const config: CubeConfig;
const schema: "1.0" = apiInfo().gridSchemaVersion;
const a = new Aggregator(grid);
a.pushBatch([{lon: 139, lat: 35}] as const);
const result: Dataset = a.finish();
const b = new Aggregator(config);
b.pushBatch([{lon: 139, lat: 35, altitudeM: -1}]);
const cube: Cube = b.finish();
// @ts-expect-error A latitude must be numeric.
a.pushBatch([{lon: 139, lat: "35"}]);
// @ts-expect-error A Cube is not a Grid dataset.
const wrong: Dataset = cube;
