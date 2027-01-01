# 掲載画像の更新

掲載画像は合成データによるデスクトップ表示です。HMDでの撮影画像は含みません。実データ、認証キー、ユーザー名、ローカルパス、ブラウザーのタブが写っていないことを確認して差し替えます。

- `terrain-profile.png` と `grid-layers.png` は[QGISの受入試験](../../qgis/dev/README.md)で出力する `qgis/build/Amenonu-Latest-Test/profile.png` と `multi.png` です。QGISで作成したデータを外部ビューアーで表示しています。
- `city-lab.png` と `walk.png` はSDKのブラウザー試験で撮影します。ChromeとRustが必要です。リポジトリのルートから実行します。

```sh
cd sdk
pnpm build:hello
LAB_SCREEN=../docs/images/city-lab.png pnpm test:browser collaboration
XR_SCREEN=../docs/images/walk.png pnpm test:browser xr-walk
```

[紹介画像](overview.png)は、[紹介用HTML](overview.html)をビューポート1280×640、倍率100%、デバイススケール1のブラウザーで開いて撮影します。GitHubのソーシャルプレビューにも利用できます。
