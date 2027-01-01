# Amenonu

- 各製品の既存ツールチェーンを維持する。高負荷な処理、大規模データ変換、再利用する CLI は原則として安定版 Rust と Cargo を使う。
- SDK は sdk/ で pnpm check、pnpm test、pnpm build:sdk を実行する。
- Spatial は spatial/ で cargo fmt --all -- --check、cargo clippy --workspace --locked --all-targets -- -D warnings、cargo test --workspace --locked を実行する。
- spec/ と tests/ の変更は両製品で確認し、SDK ビルド後に sdk/ で pnpm test:spatial-interop を実行する。
- QGIS のビルド手順は qgis/USAGE.md を参照する。生成したビューア、ZIP、地図データをコミットしない。
