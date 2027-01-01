# 開発とリリース

Windowsでは[PowerShell用のセットアップとビルド](windows.md)を使えます。以下は主にUnix系シェル向けの手順です。

必要な製品だけをビルドできます。以下はリポジトリのルートから実行します。Node.js 24、pnpm 11、安定版RustとCargo、Python 3.12をCIの基準にしています。SDKと各Rustプロジェクトは個別のロックファイルを使います。

## 開発環境を確認する

```sh
(cd sdk && pnpm install --frozen-lockfile && pnpm check && pnpm test && pnpm build:sdk)
(cd spatial && cargo fmt --all -- --check && cargo clippy --workspace --locked --all-targets -- -D warnings && cargo test --workspace --locked)
(cd tools/scene-delivery && cargo fmt --all -- --check && cargo clippy --locked --all-targets -- -D warnings && cargo test --locked)
```

- [SDK](../sdk/CONTRIBUTING.md) のテストでは、全国地図を取得していない場合に実データの検査が1件スキップされます。合成データの試験はそのまま実行できます。
- [Spatial](../spatial/README.md) のDB試験には専用のPostGISとMySQLが必要です。[CIの構成](../.github/workflows/spatial.yml)を参照してください。
- [QGIS](../qgis/USAGE.md#ビルドと検証) のZIPはPython標準ライブラリで作成します。QGISアプリを使う試験は[開発用プロファイル](../qgis/dev/README.md)で行います。

## 製品間の確認

SDKのビルド後に実行します。Sceneの仕様試験にはjsonschemaを使います。Pythonの依存関係はQGIS本体から分けます。

```sh
(cd sdk && pnpm test:spatial-interop)
(cd spatial && cargo build --release --locked -p amenonu-spatial)
sh tools/check-qgis.sh
python3 -m venv .venv
.venv/bin/python -m pip install jsonschema==4.25.1
.venv/bin/python spec/scene/test_scene.py
```

Chromeで配信を試験する場合は次も実行します。テストはローカルにサーバーを起動し、合成データと一時的な利用者を作成します。

```sh
(cd sdk && pnpm build:hello && pnpm test:browser delivery && pnpm test:browser wide && pnpm test:browser collaboration)
```

## 公開前の確認

1. `git status --short --untracked-files=all` で追加予定のファイルを確認し、`git diff --check` で差分を検査します。ステージ後は `git diff --cached --stat` と `git diff --cached --check` も確認します。
2. 実地図、QGISプロジェクト、書き出し結果、鍵、トークン、利用者情報、作図履歴は公開対象から外します。データ取得先は `sdk/data/`、配信用データとvaultは原則としてリポジトリ外に置きます。除外設定は既に追跡されたファイルや過去の履歴には適用されません。
3. [著作権表示](../sdk/NOTICE)、[パッケージ情報](../sdk/package.json)、[SDKの説明](../sdk/README.md)の名義を統一し、`git log --all --format='%an <%ae> %cn <%ce>' | sort -u` で過去の作者・コミッターの公開範囲を確認します。画像やデモに含まれるデータも出典と再配布条件を確認します。
4. SDKは `(cd sdk && pnpm pack && sh tools/consumer.sh)` で別プロジェクトから利用できるか確認します。配布するアーカイブはGit管理から外し、ビルド元の版と検証環境をリリースに記録します。
5. タグは製品別に `sdk-vX.Y.Z`、`spatial-vX.Y.Z`、`qgis-vX.Y.Z` を使います。共通仕様の版は製品と独立しています。

## 初回公開で個人のメールアドレスを出さないために

- SDKの公開名義は `Amenonu contributors` です。公開名義を変更するときはSDKのREADME、NOTICE、package.jsonを一緒に更新します。第三者表示とライセンス原文は維持してください。
- 公開前の履歴を手元に保存し、レビュー済みのファイルだけを履歴のない別ディレクトリに展開します。元の `.git`、ブランチ、タグ、古い配布物を持ち込まないようにします。
- 最初のコミットより前に、新しいリポジトリのローカル設定で `user.name` に公開名、`user.email` にGitHubのメール設定に表示される [noreplyアドレス](https://docs.github.com/en/account-and-profile/concepts/email-addresses) を指定します。`git var GIT_AUTHOR_IDENT` と `git var GIT_COMMITTER_IDENT` の両方を確認します。過去のコミットには新しい設定が反映されません。
- 初回コミットのファイル、作者、コミッター、メッセージを再確認し、公開ブランチだけを送信します。配布物は版ごとに作り直し、展開したパッケージ情報、NOTICE、同梱ファイルも検査します。
- GitHubで[非公開の脆弱性報告](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/report-privately)の利用可否を確認します。公開後は[報告方針](../SECURITY.md)、IssueフォームとPRテンプレートの表示を確認します。[ソーシャルプレビュー画像](images/overview.png)はGitHubのリポジトリ設定から登録します。
