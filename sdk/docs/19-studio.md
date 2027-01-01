# Amenonu 0.14.0　軌跡・発光・共同注釈

[サンプル](http://127.0.0.1:5173/?multi&p2) ｜ [半透明の両眼表示](http://127.0.0.1:5173/?multi&p2&cross&stereo=2048) ｜ [実装](../apps/explorer/studio.ts) ｜ [型](../src/ui/types.ts)

![地図上で光る境界線と経路、展望タワー](studio.jpg)

## 試し方

1. 開発サーバーを `pnpm dev` で起動し、上記リンクを開く。展望タワー・エリア・軌跡は操作確認用の架空データ。赤い球が09時00分からの1分間を移動する。0.5、1、2、5倍速と繰り返しを使える。スライダーは100ms刻み。線を選ぶと空間内のカードから前後5秒の移動や再生・停止もできる。
2. 「辺の光」で発光を切り替え、高さと揺らぎを調整する。通常の複数配置でも使える。「現在地・作図・計測」で描いた線、ポリゴン、円や矩形にも適用される。精度円は対象外。
3. 「注記の向き」と「注記サイズ」を試す。ピン、ランドマーク、共同注釈の短いラベルが対象。サイズはサンプルでは50〜220%。固定時はラベルの表が向く方位、平置き時は文字の上が向く方位を指定する。北0°、東90°、南180°、西270°。固定ラベルは裏側からは見えない。詳細カードは閲覧者に正対する。背景地図の地名はMapLibreスタイル側の指定に従う。
4. 同じブラウザーでサンプルを2タブ開く。名前・メモを入力し「地図に追加」を押して空いている地点を選ぶ。注釈ピンを選択して更新、解決・再開、削除、ドラッグ移動を試せる。後から開いたタブにも既存の状態が届く。

## SDKの例

```ts
import { attachMapUI, MapTimeline, SharedNotes } from "amenonu"

// tower はホストで作成、またはロード済みの Three.js Object3D
const ui = attachMapUI(maps, { models: { tower } })
const view = ui.forMap(table, { label: { facing: "upright", scale: 1.3 } })
const data = ui.collection("walk", [
  { kind: "landmark", model: "tower", heightM: 120, bearingDeg: 25,
    id: "tower", at: [139.7671, 35.6812], label: "展望台" },
  { kind: "polyline", id: "track", label: "歩行例",
    path: [[139.766, 35.68], [139.767, 35.681], [139.768, 35.681]],
    timesMs: [0, 5000, 15000], arrows: true },
])
const glow = { heightM: 85, color: "#00d9ff", topColor: "#8130ff", speed: 1, opacity: 0.9 }
view.bind(data, { polyline: { aurora: glow }, polygon: { aurora: glow } })
const clock = new MapTimeline(0, 15000)
clock.loop = true
clock.play()

// 既存のレンダーループ内で maps.update より先に実行
function advance(elapsedMs: number) {
  view.setTime(clock.advance(elapsedMs))
}

const notes = ui.collection("team")
view.bind(notes)
const room = new SharedNotes(crypto.randomUUID(), notes)
const change = room.put({ id: "n1", author: "Kai", at: [139.767, 35.681], text: "集合場所" })
```

- 再生の時刻はミリ秒単位。座標と同数の厳密に増加する timesMs を指定する。同じ座標で異なる時刻を使えば停止を表現できる。範囲外は端点に固定する。時刻付き経路は編集不可。時刻の基準、再生速度、停止中の扱いはホストが決める。clock.seek(ms) の戻り値を view.setTime に渡す。複数地図を同期する場合は advance を1フレームに1度だけ呼び、同じ時刻を各ビューに渡す。
- [Trajectory](../src/ui/timeline.ts) は累積距離を保持し、時刻を二分探索して表示中のメルカトル線分上を補間する。sample(ms) から緯度経度、始点からの距離 alongM、距離ベースの進捗 progress、区間番号 segment が得られる。位置は at の経度・緯度順。時刻だけの更新では経路の頂点を再構築しない。
- 初回の attachMapUI で静的なメッシュのモデルを登録する。高さは地理的なメートル単位。雛形の底面中心を接地し、元の形状比率を保つ。標準のThree.jsマテリアルを想定。ジオメトリとテクスチャは共有し、マテリアルは個別に複製する。元アセットの解放はホストが担当する。選択判定は地図座標系の外接箱で、スキニング、動画、アニメーションの制御は扱わない。未登録のキーは ASSET_FAILED を通知する。
- label はビュー、レイヤー、地物の labelStyle の順で上書きする。facing は billboard、upright、fixed、flat。bearingDeg、scale、visible も指定できる。両眼で共通の姿勢を使用する。
- view.setOptions({ aurora: glow }) で一括指定し、レイヤーごとに polyline.aurora と polygon.aurora を上書きできる。false で無効化。speed が0、または reducedMotion が true なら静止する。[発光表現](../src/ui/effects.ts)はリボンの頂点バッファを共有して地図の上方向に持ち上げる。DEMに沿った輪郭や穴にも対応。別パスの半透明シェーダーであり、周辺を照らす光源は生成しない。透明な建物や複数の発光面が交差する場合は透過順に制約がある。

## 同期の範囲

[SharedNotes](../src/ui/notes.ts) は専用のコレクションを使う。put と remove が返す変更をホストが転送し、受け手は merge([change]) を実行する。初期同期は snapshot() を渡す。端末ごとに一意な actor を使う。同じ注釈の競合は論理時刻、同値ならactorの辞書順で決め、注釈単位で一方を採用する。削除記録も保持し、古い変更の再送による復活を防ぐ。文字単位の同時編集や長期運用時の削除記録の圧縮は対象外。

サンプルは BroadcastChannel を使用し、同じオリジン・同じストレージ区画でパネルを開いたタブ間の一時共有に限定する。共有中のタブがすべて終了すると履歴は失われる。参加者認証、権限、永続化、端末間ネットワークはホストの責務で、サンプルには含まない。氏名や機密情報を試験メモに入力しないこと。

## 検証

`pnpm check`、`pnpm test`、`pnpm build` 後に `pnpm test:studio`、`pnpm bench:studio`、`node tests/trajectory-bench.mjs`。2タブの後参加と同期、モデルの選択、シーク、向き・サイズ切替、発光のオン・オフ、両眼交差表示、表示例の解除をChromeで確認した。

[全20区間の測定値](studio-benchmark.jsonl)。ヘッドレスChrome、1440×940、静止カメラ、同一地点、地形とPLATEAUなし。1枚につきモデル1個、ポリゴン1個、7点の軌跡1本。各90フレーム、表示なし→停止→再生→再生と発光→表示なしの順で各1回。両眼の時間は左右合計。発光の有無でGPU計測値が逆転する区間があり、小さな差は実行時の変動を含む。

|表示|再生時 CPU → 発光あり p95 ms|再生時 GPU → 発光あり p95 ms|描画呼び出し|発光あり平均fps|
|---|---:|---:|---:|---:|
|2枚 通常|1.4 → 1.2|0.96 → 1.49|37 → 41|60|
|2枚 片眼1024²|1.5 → 1.4|1.61 → 1.58|74 → 82|60|
|2枚 片眼2048²|1.1 → 1.5|3.08 → 2.84|74 → 82|60|
|8枚 通常|2.4 → 2.7|1.34 → 0.96|145 → 161|60|

8枚でThree.jsの管理ジオメトリ数は26→82→82→82→26、テクスチャ数は2→3→3→3→2。フレームバッファやドライバーの実メモリ量は含まない。単体の10万点の合成軌跡では、Node.js上の初期化が20.17 ms、時刻を変えた1,000回の sample のp95が0.48 ms（30区間）。10万点の描画時間は含まない。VR機器のトラッキング、実機のフレーム予算、長時間連続動作は未検証。

### 共有メモの版番号

受信する `NoteChange.version` は 1〜281,474,976,710,655（48ビット）の整数とする。範囲外の変更は一括で拒否し、内部時計を進めない。上限到達後もローカル編集には安全整数の残りを使えるが、同期の再開には新しい共有先へ内容を移す必要がある。
