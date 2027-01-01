# 都市ラボと実機確認 · SDK 0.34

[都市ラボの実装](../apps/lab/main.ts)は合成都市で共同調査を試すサンプル。SDKで `pnpm build:hello` を実行し、build-hello または配布ZIPの中身を信頼済みHTTPSサイトのルートに置く。`/apps/lab/` は単独でも動く。共同利用は[配信CLIの非公開設定](../../tools/scene-delivery/README.md)で利用者ごとにキーを発行する。QGISの区画表示は別の[広域ビューアー](wide.md)で行う。

## 共同作業

同じルーム URL（初期値 `/maps/rooms/city`）で参加する。頭・手・ポインターの共有は任意で、位置は卓上のローカル座標。現地ARで端末の測位情報は送らない。ピンや図形は緯度経度を含むため共有範囲を先に決める。

```ts
import { joinRoom, ParticipantLayer, followView, sharedView } from "amenonu/collaboration";

const peers = new ParticipantLayer(map.board);
const room = await joinRoom("/maps/rooms/city", {
  token,
  collection, // 共同作図専用のコレクション
  onUpdate(snapshot) {
    peers.update(snapshot);
    if (following && snapshot.state.view && snapshot.state.presenter !== snapshot.user)
      followView(snapshot.state.view, map, camera);
  },
  onError: console.error,
});
await room.put("stop1", {kind:"pin", points:[[139,35]], label:"観測点"});
await room.analyze({metric:"flow", timeMs:15000, band:0, threshold:20});
await room.present(sharedView(map, camera)); // presenter
await room.leave();
peers.dispose();
```

作図は注釈・線・面。線は2点、面は3点以上で、面を閉じる点は自動で補う。距離と面積は `drawingMetrics` で確認する。409の場合は同期後に相手の変更を確認して再操作する。発表者はデスクトップで継続共有を選択できる。参加者は追従を解除すると個人操作に戻る。XR中は頭の向きをそのまま使い地図に追従する。

## 点群、屋内・地下、地理空間AR

`amenonu/spatial-xr` の `GeoSite([経度, 緯度], 楕円体高)` はWGS84から拠点に対するメートル座標に変換する。Xは東、Yは上、Zは南。地図には `onMap(map)` で合わせる。標高と楕円体高の混在を避け、原点と鉛直基準をそろえる。

- `SiteCloud.parse(text)` は1行1点の X Y Z と任意の R G B（0〜255）。空白・カンマ区切り、既定100万点まで。LAS等は事前変換する。配列からは `new SiteCloud(xyzFloat32, rgbUint8)`、表示点数は `budget(n)`。利用後は dispose する。
- `IndoorSpace` は階と接続グラフを与える。地下を含む階を `show` で切り替え、`route(start, end, true)` は階段を除外する。通行止めや一方通行は入力データで管理する。
- 現地ARの初期設定は測位点の1.6 m下を原点とした試用配置。既知の地点で使う場合は「測定したモデル原点を使う」を選び、経緯度・楕円体高を指定する。現在地から500 m以内で正面の真方位を入力し、現在地を取得してすぐ開始する。`currentFix` は高度必須。`align` の既定は水平精度10 m以内、15秒以内。測位・方位による初期位置合わせで、継続的な画像再測位や測量精度は保証しない。
- SDKからは `register(parent, a, b, start, end)` で同一高さの既知2地点の経緯度とXR空間の実測位置を対応させられる。水平間隔1 m以上、距離差許容の既定は0.5 m。[試験例](../tests/spatial-xr.test.mjs)参照。

## 都市シミュレーションとデジタルツイン

`CityTwin.ingestGeoJSON` に渡す最小例。都市ラボでは合成データをファイルで置き換える。初期中心は東経139度、北緯35度。

```json
{"type":"FeatureCollection","features":[
  {"type":"Feature","id":"bus1","geometry":{"type":"Point","coordinates":[139,35]},"properties":{"timeMs":0,"band":0,"heightM":0,"metrics":{"flow":10}}},
  {"type":"Feature","id":"bus1","geometry":{"type":"Point","coordinates":[139.0001,35]},"properties":{"timeMs":30000,"band":0,"heightM":0,"metrics":{"flow":40}}}
]}
```

同一IDで時刻（整数ミリ秒）を増やし、同時刻の訂正は上書きする。外部計算結果を `ingest` または非同期バッチの `consume` で取り込み、時刻補間、指標、下限、高度帯、作図範囲で表示と集計を更新する。計算モデルは外部で用意する。ルームが同期するのは条件と図形。各端末で同じデータ、時刻基準、地図版を使う。

## 実機の受入手順（未実施）

機種、OS、ブラウザー、データ版、回線、描画点数、フレーム時間、通信待ち、発熱、位置ずれを記録する。安全な空間で停止して実施し、屋外の移動や経路判断には使わない。

1. PCを発表者、HMDを編集者と閲覧者にして3人で参加。共有オフで他端末に位置が出ないことを確認し、オンで頭、左右グリップ、指示点を順に動かす。接続順を変えて左右が逆転しないこと、退出後に表示が消えることを確認する。
2. 入室後に作図種別とラベルを選び「卓上 VR」を開始。主操作コントローラーで地図を指してトリガーで頂点を追加、線・面はグリップで確定。PCと面積・距離、範囲内件数、平均を比較。閲覧者が変更できないことを確認する。
3. PCで視点と時刻を継続共有し、追従端末の地図、縮尺、時刻を比較。頭を回しても視点を強制されず、追従解除後に個別操作できることを確認する。通信を切断・復帰し、サーバー再起動後にも再入室して作図と分析条件を確認する。
4. 点群を段階的に増やし、卓上と実寸で10分ずつ表示。縮尺、点の大きさ、欠落と発熱を記録。地下から2階へ移動する経路を表示し、階段除外時のエレベーター経由、地上面の遮蔽と全階復帰を確認する。
5. 位置情報とimmersive-ar対応端末で既知原点と真方位を設定。別の既知点で水平・高さの誤差を記録し、再入場で再測定。許可拒否、精度不足、15秒超過で誤配置せず再取得できることを確認する。2点登録を使うアプリでは3点目で残差も記録する。
6. PC接続HMDは[ライブ地形](../../qgis/USAGE.md#ヘッドセットでの地形自動取得)で範囲外移動、固定、再開、追跡喪失を検査する。単体HMDは[分割配信](wide.md)で詳細区画を移動し、権限を失効して未取得区画が拒否されることを確かめる。
