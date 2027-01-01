# 開発と検証

Node.js 24、pnpm 11、POSIXシェルを使う。以下はすべて `sdk/` で実行する。製品間の試験は[開発手順](../docs/development.md)を参照。

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm test
pnpm build:sdk
pnpm exec vite build
pnpm check:architecture
pnpm check:size
pnpm exec tsc -p tests/tsconfig.public.json
pnpm test:browser smoke
```

- `src/` はSDK、`apps/` はサンプル、`tests/` は型・単体・ブラウザー試験、`tools/` はデータ取得・配布用の処理。SDKの公開APIは [src/index.ts](src/index.ts) から確認できる。
- CIは上記の手順で型、テスト、SDKとサンプルコードのビルドを確認する。地図のコピーは省く。地図とスタイルが両方ともない場合は実データの試験だけをスキップする。
- SDKの利用側を試すにはSDKビルド後に `pnpm pack`、続けて `sh tools/consumer.sh` を実行する。一時プロジェクトでアーカイブをインストールし、型と実行結果を確認する。依存パッケージのローカルキャッシュが必要。

## 地図を使う検証

```sh
pnpm data
pnpm test
pnpm build
pnpm test:browser studio
pnpm test:browser layers
pnpm test:browser stack-order
pnpm test:browser compare
pnpm test:browser geo-tiles
pnpm bench geo-load
pnpm bench geo-render
pnpm bench motion
pnpm test:browser objects
pnpm test:browser sections
# 富士山と東京駅の外部配信を利用
pnpm bench sections
pnpm bench stream
pnpm bench polygon
pnpm test:browser table-parity
pnpm bench tabletop
# 旧版のビルドを別ディレクトリに保存している場合は通常パンを3条件で比較
BASELINE=build-0.24 RESULT=tests/paired.json pnpm bench tabletop
# 以下は外部配信に接続する。全国巡回は数百MB以上を転送する
ENGINE=1 pnpm test:browser area
ENGINE=1 pnpm test:browser opacity
pnpm bench table-live
EIGHT_ONLY=1 pnpm bench multi
```

空間検索のRustソースを変更した場合は[Wasmの再生成とテスト](docs/31-geo-performance.md#再現手順)を実行する。

`pnpm data` は curl で Japan PMTiles とスタイルを data/ に取得する。中断した場合は再実行すると .part から再開する。取得元と容量は [README](README.md) を参照。サンプルを変更したらブラウザー試験前に再ビルドする。

ブラウザー試験にはローカルの Google Chrome と空いているプレビューポートが必要。対象に応じて `pnpm test:browser ui`、`pnpm test:browser survey`、`pnpm test:browser multi`、`pnpm test:browser space`、`pnpm test:browser stereo` を順に実行する。外部配信の利用状況と実機未確認の範囲を記録する。

性能を比較する際はブラウザー、GPU、解像度、データ、キャッシュ条件を揃える。[検証記録](docs/README.md) にある各版の手順を参照する。tests/ 直下の測定用JSON・JSONLはローカル出力。共有する結果は位置情報や端末情報を確認し、版を区別して docs/ に保存する。

## 変更と公開前の確認

- 依存を変更したら pnpm-lock.yaml と `pnpm build:sdk` が更新した dependencies.json、THIRD_PARTY_NOTICES.txt を確認する。第三者コードの原文と帰属を保持する。
- `git status --short --ignored` と `git diff --cached --stat` でデータ、ビルド成果物、秘密情報が入っていないことを確認する。画像にも個人情報が映り込む場合がある。
- 独自コードのライセンスは [Apache-2.0](LICENSE)。SDKアーカイブとサンプルの build/ に LICENSE、[NOTICE](NOTICE)、THIRD_PARTY_NOTICES.txt が含まれることを確認する。地図・画像・フォント・配信サービスの利用条件を別途確認する。
- 変更の目的、確認手順、結果、未検証環境を記載する。脆弱性は [セキュリティ方針](SECURITY.md) に従う。

地形断面のWasmを変更した場合は wasm/section で cargo +stable fmt --check、cargo +stable clippy --all-targets -- -D warnings、cargo +stable test を実行し、ルートで node tools/section-wasm.mjs を実行する。wasm32-unknown-unknown ターゲットが必要。pnpm build:wasm は空間索引と地形断面の両方を再生成する。
