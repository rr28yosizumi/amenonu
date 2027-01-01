# macOS 開発環境

Finderで [Latest.command](Latest.command) または [LTR.command](LTR.command) を開く。ターミナルからはqgis/で `dev/Latest.command` または `dev/LTR.command` を実行する。起動中はターミナルを開いたままにする。アプリケーションフォルダから通常起動すると開発用プロファイルは選択されない。

- 専用プロファイルは ~/Library/Application Support/Amenonu/QGIS/monorepo/ 以下。latest と ltr の下に開発用 Amenonu-Latest、Amenonu-LTR と自動試験用の末尾 -Test を分けた。各 python/plugins/amenonu_qgis は同じソースへのシンボリックリンク。
- CLIの指定は起動時に../spatial/target/release/amenonu-spatial に設定する。各プロファイルに手動でZIPをインストールする必要はない。
- Pythonの変更後は「プラグイン」→「Amenonu 開発」→「Amenonu を再読み込み」を実行する。ドックを作り直すので処理完了後に行う。ビューア変更後は node viewer/build.mjs で再生成して新しく3Dビューを開く。
- [sample.geojson](../sample.geojson) をドラッグしてレイヤーの領域にズームする。H3解像度10、合計、visits、表示範囲限定オフで実行する。期待値は109点、104セル、合計2,879。
- 実行には開発中のPythonコードが使われる。信頼できるチェックアウトだけで起動する。

## 回帰試験

ターミナルでqgis/の `dev/check.sh` を実行する。QGISのテスト専用プロファイルを同時に複数起動しない。QGIS標準の --profiles-path、--profile、--code を使用。自動試験ではQGISから既定ブラウザへのファイル受け渡しをQtで受け取り、同じHTMLをChromiumで確認する。既定ブラウザの設定は変更しない。テストで起動したQGISは処理後に自動終了する。

必要なものはHomebrewの qgis と qgis@ltr、上記CLI、Node.js、../sdk 内の playwright-core とローカルのChromium。必要に応じて CHROMIUM_EXECUTABLE で実行ファイルを指定する。単独起動では CHROMIUM_EXECUTABLE を指定するか Playwright の既定ブラウザを用意する。QGIS側の試験は `dev/launch.sh latest test` または `dev/launch.sh ltr test` 単独でも実行できる。

|検証した環境|Qt|PyQt|開発用メニュー・集計・表示|
|---|---|---|---|
|4.4.1 Auckland|6.11.3|6.12.0|成功|
|3.44.17 Solothurn|5.15.19|5.15.10|成功|

macOS 27.3 arm64、Amenonu for QGIS 0.9.2、Amenonu Spatial 0.9.0で確認。手動試験に加えて、tests/live.mjs が同じChromiumタブで編集・移動・削除・ロールバック、表示切替、パン・ズーム、2層の同時表示、時間変更と解除、元レイヤー削除、認証なしの拒否と停止を検証する。時間指定のある層は合計12→30、指定のない層は109点のまま。テスト結果は build/Amenonu-Latest-Test と build/Amenonu-LTR-Test の report.json、test.png、sample.png、multi.html、multi-split.png、move.png、time1.png に出力する。Qtのフォント代替と空アクションの起動警告は各版のログに残る。

[QGIS起動オプションの公式資料](https://docs.qgis.org/4.4/en/docs/user_manual/introduction/qgis_configuration.html)

複数分析のテストは2つの点層を使う。H3の合計2,879、正方形の件数109、標準地域メッシュの合計42を検証する。4件目のチェックを外して除外し、並べ替えとプロジェクト設定の読み戻しも確認する。Chromiumではレイヤー選択、表示状態、色、最大高、不透明度の保持と縦方向への展開を確認する。

## 0.4.0のライブ試験

開発用CLIは `cd spatial && cargo build --release --locked -p amenonu-spatial` で更新する（リポジトリ直下から実行）。`dev/check.sh` は実際にChromiumでセルを押し、元地物3件、H3と標準地域メッシュへの反映、選択解除、複数セル、認証なしの拒否、旧バージョンの拒否、時間外への移動、差分配信を検証する。画像は selected.png を参照。report.json の large には50,003点のうち1件を変更した際の取得件数、H3内の再走査件数、バッチ追加と単一更新の所要時間が入る。時間にはQtの待機、ChromiumでのDOM確認、テスト側の100 ms単位のポーリングも含む。描画フレームの純粋な処理時間とは異なる。

### Spatial CLIとの内部通信

`amenonu-spatial live CONFIG.json` にセルが空のGrid 1.0設定を渡す。1行1操作、UTF-8、改行込み最大1 MiB。更新は `[地物ID,{"lon":139.76,"lat":35.68,"value":42}]` 、削除は `[地物ID,null]` 。IDは符号付き64ビット。操作は同一IDの値を置換する。`flush` で changed、removed、rows、outside、scanned を含むJSONを1行返す。`selected [1,2]` は該当セルID一覧、`pick セルID` は地物ID一覧を返す。地物IDはブラウザへ送信しない。入力エラーでプロセスが終了した場合は索引を破棄し、次の更新で全件から再構築する。

### 性能測定例

macOS arm64、releaseビルド。経度139.75から0.00006度間隔、緯度35.67から0.00004度間隔の500×500点を4回繰り返し、異なるIDを割り当てる。H3解像度10、合計、各値1で100万件が485セルになった。IDを0から7,919ずつ進めて1件の値を2に置き換え、毎回flush。100回の中央値0.032 ms、95パーセンタイル約0.051 ms、再走査は平均2,225点。標準入出力を含むCLI往復で、QGISやブラウザは含まない。/usr/bin/time -l によるCLI単体の最大RSSは約128 MiB。実際の時間とメモリは分布・環境に依存する。

## 0.5.0の原形試験

`dev/check.sh` はテスト専用のメモリレイヤーを生成する。20棟の用途別分類、内周、2区間の道路、5個の三角マーカー、施設のH3集計を同時表示する。設定の保存・復元、建物の高さ属性と道路の色の変更、施設原形とH3の選択連動を検証する。各版の出力先に original.html、original.png、original-split.png、original-update.png を保存する。

原形の抽出とシンボル判定にはQGISのレンダリングコンテキストが必要なためPyQGISを使う。抽出を約4 msごとに区切り、属性列全体は配信しない。viewer/original.js でレイヤーごとに頂点と三角形をまとめ、既存のAmenonuの地図に配置する。格子集計はRust製のAmenonu Spatialが引き続き担当する。原形はプラグイン内の形式であり、Spatial Grid 1.0として外部には出力しない。

## 0.6.0の背景・地形試験

先に sdk/ で `pnpm check`、`pnpm test`、`pnpm build:sdk` を実行する。次に qgis/ で `node viewer/build.mjs`、`sh package.sh`、`dev/check.sh` を実行する。SDKのSurface.setLocalGridとビューアは組み合わせて更新する。

QGIS内のGDALで合成GeoTIFFと標高データを作り、ローカルファイルのXYZをQGISのWMSプロバイダーに登録する。外部のタイルサーバーには依存しない。EPSG:4326のDEMの再投影、NoData補完、建物の屋上標高、背景単独、地形と4分析の同時表示、不透明度、強調倍率、パン後の再取得、背景非表示を確認する。出力は各テストプロファイルの xyz.html、xyz.png、terrain.html、terrain.png、terrain-opacity.png に記録する。

QGISのネイティブレンダラーをPyQGISから非同期実行し、画像はPNGで受け渡す。DEMはラスタプロバイダーで読み、SDKの地形と原形で同じ三角形の補間を使う。格子の集計は従来のRust CLIが担当する。地形は集計対象の座標や数値を書き換えない。

## 0.7.0のタイルと大量データ試験

最新のRust CLIとSDKをビルドし、リポジトリのルートで `sh tools/check-qgis.sh` を実行する。続いて qgis/ で `dev/check.sh` を実行する。タイルの境界標高、遠距離での詳細タイル解放、近距離への復帰、未認証リクエストと無効な背景世代の拒否も確認する。

`node tests/dense.mjs` は build/sample.html のビューアに合成した輪郭付き円10万点と正方形31周（3,969区画）を渡す。Chromiumの場所は必要に応じて CHROMIUM_EXECUTABLE に指定する。原形バッファの保守的な推計59,200,000バイト、全件描画、ズーム後の描画数削減、原形非表示時のバッファ解放を検証する。QGISからの抽出時間やGPUドライバの総使用量は測定対象に含めない。

## 0.8.0の時間・高度試験

プラグインのビルド後、qgis/ で `dev/check.sh` を実行する。tests/pipeline.py が時間のみの標準地域メッシュ、高度のみのH3、両軸付き正方形のデモを生成する。時刻のオフセット、終了境界、負の高さ、上限を除く最終層、異なる軸設定の拒否を確認する。

dev/acceptance.py は専用プロファイルのメモリレイヤーでQGIS日時と高度を読み、設定の保存・復元とRust CLIへの転送を検証する。tests/cube.mjs は手動HTML、クリック時の値・深度、空の断面、ループ再生、時刻連携をChromiumで確認する。時間範囲を0時、1時、2時、期間外の4時、0時の順に変更し、キャッシュしたCubeの同一性を確認する。各テスト用フォルダーに cube.html、depth.png、voxel.png、voxel-demo.png を出力する。

## 0.9.0のWebXR試験

SDKの createMapScene に追加した `xrInput: false` でホストがコントローラーを管理する。既定ではSDK標準入力が有効。SDKをビルドし直してからQGISビューアをバンドルする。通常の描画、XR開始・終了と左右眼の更新はSDKとThree.jsを共用する。

`dev/check.sh` はQGIS各版でHTMLを生成し、`node tests/xr.mjs build/Amenonu-LTR-Test` などを実行する。Chromiumの試験用ページでWebXRデバイス、ステレオ姿勢、入力イベントを模擬し、実際のビューアとThree.jsのWebXRManagerで描画する。権限拒否、卓上から実寸への変更、再入場、グリップ移動後の選択、スティック操作、建物・セル・Voxelの値、時間・高度の切り替え、デスクトップ復帰を確認する。xr-stereo.png は模擬描画の記録。テスト用の模擬デバイスは配布ZIPに含めない。

実機確認では左右眼の視差、床基準、コントローラーの左右と軸の割り当て、ボタンの読みやすさ、実寸での近接表示と地形、追従中の更新、システムからの終了と再入場を確認する。ヘッドセットごとのフレーム時間や周辺解像度設定の効果は模擬試験では測れない。

## 0.9.2の内蔵ビュー

macOSの検証ではQGIS 4.4.1付属のQt WebEngineでarm64向けV8スナップショットが見つからず、QGIS 3.44.17にはQt WebEngineの実体がないため、どちらもQtのネイティブウィジェットにWKWebViewを配置する。mac_view.py はシステムのObjective-Cランタイムを利用し、追加のPythonパッケージは不要。通常ファイルはそのHTMLだけに読み取り範囲を限定する。ライブは従来と同じループバックサーバーを使う。

dev/acceptance.pyで外部へのファイル引き渡しがないこと、内蔵ドックの地図全体表示、Qtタブからの不透明度と表示の変更、同じドックへのライブシーン到着、閉じたときのライブ停止を検証する。以後のChromium・XR試験では明示的に外部表示を選択する。WindowsとLinuxのQt WebEngine経路は未検証。

## 0.9.4の標高・地形断面

- `python3 tests/pipeline.py` が既知の傾斜面と欠測帯を含む `build/profile-demo.html` を生成する。QGISを起動せず `node tests/profile.mjs` で計測できる。CSVの地点を経緯度から格子に戻して元の平面式と突き合わせ、欠測が空欄であり、強調1・5・20倍でCSVが一致することを確認する。
- `dev/check.sh` の QGIS 試験では、EPSG:4326の合成DEMから取り出した257×257点の有効・欠測の数と内蔵パネルの切替を確認する。外部Chromiumでは地形・4分析の同時表示で計測、折れ線追加、取消、遠景化、強調倍率変更とカーソル連動を確認する。記録画像は各版の `profile.png`。
- 高さはQGISの第1バンドの値をメートルとして扱う。計測には最大262,144画素の元画素窓か、補間前の66,049点の格子を使う。EPSG:3857の1画素の欠測と小数4桁の高さは profile-pixels.html、EPSG:4326の元画素は実アプリ試験でGDALの第1バンドの読み取りと全数を照合する。Chromiumでドラッグ中の65点への簡略化と停止時の257点への復帰を確認する。描画・指示位置の変換は既存のThree.jsとSDKに合わせてJavaScriptで行う。
- ネイティブのファイル保存ダイアログと利用地域のDEMは[操作手順](../USAGE.md#標高計測と地形断面)で追加確認する。


## 0.9.5のライブ地形試験

- `python3 tests/test_stream.py` は地図中心・ズーム計算、Mercator限界、キャッシュ件数とバイト上限を検査する。`node tests/stream.mjs` はズーム切り替えの往復防止、計測中の固定、移動や世代変更で中断した応答の破棄を確認する。
- `dev/check.sh` は両QGISの合成DEMで、Chromiumの右ドラッグ、ホイール、追加範囲へのアクセス制御、元のQGIS視点の保持、視点リセット、データ世代変更での失効を検査する。各版の `terrain-stream.png` が拡大時の画像。元範囲の `terrain.png` と比較できる。
- ライブの認証済みGET `/terrain/{世代}/{段階}/{東西}/{南北}` は現在のQGISの地図幅を段階ごとに半分にし、その4分の1を1単位として東・南を正にした位置を取り出す。表示範囲を再投影して指定範囲のDEMと背景を再取得し、最初に全景と計測値、次に `/tile/{世代}/{段階}/{東西}/{南北}/{番号}` で詳細を取得する。外部URI、ファイル名やレイヤー名はリクエストに指定できない。
- 実地検証では山間部・市街地・海岸で同じ経路を往復し、DevToolsのPerformanceでフレーム時間、入力遅延、メモリを記録する。`#streamStatus` の `data-detail-ms` は直近の再取得開始から詳細描画準備までの時間、`data-cancelled` はビューアが中断した取得数。実際に画面に出るまでの遅延は別途計測する。PC・GPU・QGIS版、ソース解像度・接続条件と表示地物数を併記し、内蔵と外部ブラウザーで比較する。


## 0.9.6のヘッドセット地形試験

- `node tests/stream.mjs` で地図原点の移動量、150 ms未満の短い頭部移動に対する抑制、取得中の移動やセッション終了による応答の破棄、デスクトップ範囲の復元を確認する。
- `dev/check.sh` は `tests/terrain.mjs` からQGISのライブURLを開き、実際のDEMと背景をWebXRの模擬両眼で表示する。パネルの「地形 固定」と「地形 自動」、卓上での頭部移動、実寸への切替・上空からの移動、地図幅の維持、VR終了後の中心とタイルを確認する。`terrain-xr-table.png` と `terrain-xr.png` が卓上と実寸の両眼の記録。模擬機器は `tests/mock-xr.mjs` に集約し、ZIPには含めない。
- [HMD実機での確認手順](../USAGE.md#ヘッドセットでの地形自動取得)で端末固有のトラッキング、両眼の位置合わせ、縮尺、操作中のフレーム時間と復帰を確認する。模擬描画は装着時の負荷・見え方を保証しない。
