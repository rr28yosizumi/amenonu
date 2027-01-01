# SDK 0.33　卓上地図の運用と実機試験

## 入口を選ぶ

|目的|使うAPI|サンプル・手順|
|---|---|---|
|卓上地図を配置する|amenonu/scene の createMapScene|[最初の地図](quickstart.md)|
|2D地図と卓上を切り替える|amenonu の createXRMap|[公開API](api.md)|
|既存のThree.js環境に追加する|amenonu の createXRMapEngine|[構成と境界](architecture.md)|
|実寸で街を歩く|amenonu/field の createField|[移動と快適性](xr-walk.md)|
|現実の机に置く|amenonu/ar の createARScene|[AR配置](ar.md)|
|QGISの制作データを開く|amenonu/scene-loader の loadAmenonuScene|[制作](../../qgis/SCENE.md)・[読み込み](scene-loader.md)|
|差分取得・同梱ZIP保存|amenonu/delivery の createSceneChannel|[配信手順](../../tools/scene-delivery/README.md)|

### 0.32からの移行

createXRMap の既定の卓上は MapEngine を共有する。主地図は2Dで使っているMapLibreキャンバスをそのまま使用する。卓上を開いた後の sdk.table?.object が主地図、sdk.table?.engine が共通エンジン。既存の experimentalTabletop 設定は残せる。互換確認には tabletop に "legacy" を指定できる。0.32の公開エントリーと実行時エクスポートは[前版の一覧](../tests/api-032.json)と比較する。

## 地図・分析状態を保存する

[動作確認アプリ](../apps/hello/main.ts)は利用者が保存を押した時だけブラウザーに状態を書き込む。同じ地図枚数で再読込し「復元」を押す。SDK自体は保存先を決めない。

```ts
import { createMapScene, annotationBinding, uiBinding, type StateBinding } from "amenonu/scene";

const state: Record<string, StateBinding> = {};
const app = await createMapScene({
  container, source, maps: [{ center: [139, 35], zoom: 16, position: [0,0,0] }],
  state, performance: {preset: "auto", targetFPS: 90, adaptiveQuality: true}
});
const ui = app.engine.attachUI();
const notes = ui.collection("notes");
const view = ui.forMap(app.maps[0]);
view.bind(notes);
state.notes = annotationBinding(notes);
state.view = uiBinding(view);
state.analysis = {
  read: () => ({metric: currentMetric, altitudeBand: currentBand}),
  write: value => showBand(value.metric, value.altitudeBand)
};
const json = JSON.stringify(app.serialize());
app.restore(JSON.parse(json));
```

- 地図を同じ順で作り、複数なら一意の map.name を付け、同じデータ、カメラの親、レイヤー構成を準備する。場面の版はホストが一緒に記録する。保存内容は地図の中心、ズーム、形状、親に対する位置・回転・縮尺、表示、透明度、地形強調、積層の高さ・展開率とレイヤー表示、カメラの姿勢と画角。
- UIの選択と時刻は uiBinding を登録する。作図や注釈は編集用のコレクションに限って annotationBinding に渡す。アプリ独自の選択中の建物・セル、指標、時刻、高度は StateBinding の selection、metric、timeMs、altitudeBand に対応付ける。write は同期的に再適用できるようにする。設定データは信頼できる保存先からのみ戻す。
- 形式は amenonu-view/1。地図データ自体はSceneで渡す。XR中は終了してから保存・復元する。実空間のアンカーは含まない。

## 自動画質

performance を省略した場合は従来の画質制御を使う。auto は約1秒単位でフレーム間隔を集計し、達成率86%未満が2区間で1段下げ、96%超が6区間で1段戻す。非表示時は判定を区切る。XRでは端末が報告したリフレッシュレートを上限とする。既定の目標は通常60 fps、XRは報告値。手動固定は preset に high、medium、low のいずれかを指定する。

|項目|高|中|低|
|---|---:|---:|---:|
|通常画面と地図テクスチャの解像度倍率|1|0.82|0.65|
|地形の最大分割数／辺|512|64|32|
|一般ラベル上限|元設定|7|3|
|建物の取得枠上限|元設定|4|2|
|アプリ側の推奨歩行者比率|1|0.6|0.25|

低画質時は建物をLOD1優先とし、画面効果と影を休止する。影を使用する場合は shadows を有効化する。XRでは対応機器の固定フォービエーションも利用する。app.quality?.budget と changes で現在値と切替回数を確認できる。歩行者等、アプリ管理の描画数は performance.onChange で受け取る budget.population を最大数に掛けて制御する。Sceneの標高計算には表示用の簡略化を反映しない。

## XR実機の連続稼働試験

1. [HTTPS配信](xr-validation.md)の手順で動作確認アプリを開く。端末、OS、ブラウザー、電源、室温、表示周波数、画質、データの版を記録する。座って観察できる環境で開始する。
2. 通常画面の30秒を基準に、地図1枚と4枚でVR・ARをそれぞれ10分、30分、60分計測する。時間を選んでからXRを開始する。長時間は装着を続ける必要はない。取り外し時に端末が休止した場合は中断として記録する。
3. 開始、5分、終了直前に同じ回転・移動・拡縮を行う。30秒ごとのFPS、p95、GPU時間、テクスチャ・ジオメトリ数と画質を比較する。計測は表示中の時間を使う。結果JSONの windows は途中経過、frames は最後の区間。中断や終了時にも結果を書き出せる。GPU時間が取れない環境では空欄にする。
4. 意図的にOSの画面に戻り復帰する試験を別に行う。セッションを3回終了・再開し、二重入力、極端な画質の振動、片眼の欠落、WebGLコンテキスト喪失、継続的なリソース増加を調べる。異常時は保存できた最後のJSONと端末ログを添付する。
5. [卓上AR](ar.md)でも同じ時間、現実の机とのずれや遮蔽を確認する。QGISで既知の点を含む草案2を作り、配信版とZIPでラベル、色、文字の読みやすさ、欠測と幅を照合する。配信の更新中に通信を遮断して旧版が保持されること、再接続後に全層が同じ版になることを調べる。
6. 無停止で予定時間を完了し、未処理エラー、欠落、古い資産の混入がなく、画質が負荷に応じて復帰することを確認する。性能目標未達は機種ごとに記録する。通常画面の測定値を実機の結果には流用しない。
