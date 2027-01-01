# XRの入力と街歩き · 0.31

[街歩きの統合例](../apps/field/xr.ts)・[入力APIの実装](../src/xr-input.ts)・[模擬入力試験](../tests/xr-input.test.mjs)

## 役割と設定

|用途|設定|操作|
|---|---|---|
|独自シーンの地図| `createMapScene({ ...options, controls: { handedness: "left" } })` |指先接触、選択、グリップ、ズーム。両手の拡縮・回転には `handedness: "auto", twoHand: "scale-rotate"` を指定|
|2D併用の卓上|卓上作成後に `sdk.table.xrHandedness = "right"` |左のスティックでパン、右で回転・ズーム。スティックを押し込んでいる間は役割が反転する。押し込み非対応の場合は反転できない|
|街歩き| `createXRLocomotion(renderer, options)` |下記の入力をキャラクター、メニュー、テレポートに接続|

`handedness` は `"auto"`（既定）、`"left"`、`"right"`。左右は接続順に依存しない。指定側の入力元が接続されていないときは反対側を許可する。左右指定のない入力元も受け付ける。手とコントローラーはThree.jsの先頭2つの入力枠を使う。4つの入力元を同時に扱う構成は未検証。

## 街歩きの組み込み

`createMapScene` の `xrInput: false` を指定する。地図用と街歩き用の両方が同じ操作を受け取ることを防ぐ。XR開始前に、シーン内の `FieldRig` を親に指定して入力を接続する。次は初期化済みの `renderer`、`rig`、`field`、`player` を使う最小例。

```ts
import { createXRLocomotion } from "amenonu/scene";

const controls = createXRLocomotion(renderer, {
  parent: rig,
  handedness: "auto",
  onTeleport: point => player.teleport(point)
});

function updateXR(dtSeconds: number) {
  const { forward, right, turn, snap } = controls.read({ snapTurn: 30 });
  player.drive({ forward, right, turn: turn * 90, snap }, dtSeconds);
  rig.follow(player, true);
  const arc = controls.teleportArc(field, player);
  // arc?.points は field.root のローカル座標。arc?.destination が着地可否を示す。
}

// 画面破棄時に controls.dispose() を呼ぶ。
```

- `read()` は1フレーム1回。両手のスティックを使うと左が移動、右が旋回。片手では同じスティックの縦が前後、横が旋回になる。4軸機では第3・4軸、2軸機では第1・2軸を使う。不感帯は `deadzone` で指定し、既定は0.18。
- `snapTurn` は度単位で既定30、0〜180を指定する。正の値では横入力の絶対値が0.55を超えた最初のフレームだけ `snap` を返し、0.35未満に戻るまで繰り返さない。0では連続旋回になり `turn` に−1〜1を返す。毎秒の角度はアプリ側で乗じる。
- 選択開始またはピンチで照準を開始。重複して届く両イベントは1回の操作にまとめる。`teleportArc` は視線先の計算にレイの向きと初速8 m/sを使う。歩行面が更新中のときは `cancel()` で候補を破棄する。着地可能な候補がある場合だけ、解放時に `onTeleport([経度, 緯度])` を呼ぶ。独自の着地判定を使う場合は `setLanding(point)`、候補なしなら `setLanding(undefined)` を毎フレーム呼ぶ。
- メニューは `onSelect(ray)` で先に判定する。true を返すとその操作では移動しない。グリップ開始またはゲームパッドの第6ボタン（対応機ではB/Y）で `onMenu()` を呼ぶ。手入力のみの利用者には選択で開けるボタンも用意する。ポインター描画は `controls.rays` の各要素を `ray.visible && controls.accepts(ray)` で絞り込む。
- `controls.handedness` の変更、切断、セッション中断、`cancel()` で候補を破棄する。`dispose()` はイベントを解除し、接続前の親にレイと手を戻す。

## 試験

`sdk/` で `pnpm build:sdk` の後、`node --test tests/inputs.test.mjs tests/xr-input.test.mjs` を実行する。模擬入力では右先・左先、片手指定と切断、2軸・4軸、選択とピンチの重複、旋回の再入力、フィールドの回転・縮尺、無効な着地、終了時の破棄を確認する。

[実機試験の準備](xr-validation.md)に従って街歩きを開き、以下を確認する。

1. 右だけ、左だけ、左右の順序を逆にして接続する。片手では縦で前後、横で旋回できること。未接続の手を選んでも接続中の手でメニューを操作できること。
2. 15度、30度、45度の各設定で2秒間横に倒し、1回だけ回転すること。中立に戻してもう一度倒すと再び回転すること。連続回転では倒している間だけ回転すること。
3. 地面に照準を合わせて解放し、表示された着地点へ1回だけ移動すること。障害物、非表示状態、切断、メニュー操作で誤移動しないこと。
4. 手入力に切り替え、ピンチのみでメニューの開閉と移動ができること。同じピンチでボタンが二重に反応しないこと。機器が未対応なら「対象外」と記録する。
5. 2D併用の卓上でも選択・グリップを確認する。左右それぞれのスティック押し込み中にパンと回転・ズームの役割が入れ替わることを確認する。
