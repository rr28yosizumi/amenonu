# Windowsでの環境構築とビルド

Windows x64用の [tools/windows.ps1](../tools/windows.ps1) を使います。以下はリポジトリ直下のPowerShellで実行してください。すでにクローン済みなら、最初の2行は不要です。

```powershell
git clone https://github.com/rr28yosizumi/amenonu.git
Set-Location amenonu
```

## ブラウザーで試す

[Node.js 24](https://nodejs.org/) をCorepack付きでインストールし、新しいPowerShellを開きます。WebGL 2対応のブラウザーを用意してください。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tools\windows.ps1 Dev
```

表示されたURLに `/apps/hello/` を付けて開きます。通常は [合成都市のサンプル](http://127.0.0.1:5173/apps/hello/) が開きます。終了は Ctrl+C です。SDKとサンプルのビルドだけなら `Dev` を `Sdk` に変更します。ここまではRust、Python、QGISは不要です。

## CLIとプラグインも作る

Node.jsに加えて、次の2つを用意してください。

1. [Visual Studio Build Tools](https://visualstudio.microsoft.com/downloads/) またはVisual Studioで「C++ によるデスクトップ開発」を選択します。MSVCのx64ツールとWindows SDKを含めてください。
2. [rustup](https://rustup.rs/) をインストールします。既に `rustup.exe` が使える場合は再インストール不要です。

新しいPowerShellで次の1行を実行します。初回の依存関係の取得も含みます。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tools\windows.ps1 Build
```

初回はネットワーク接続が必要です。特にRustの最適化ビルドには数分以上かかる場合があります。2回目以降も同じコマンドで更新できます。実行ポリシーの指定は起動したプロセスだけに適用されます。スクリプト実行が許可されている環境では `.\tools\windows.ps1 Build` でも実行できます。

| 生成物 | 保存先 |
| --- | --- |
| SDK | `sdk\dist\` |
| Webサンプル | `sdk\build-hello\` |
| 空間集計CLI | `spatial\target\release\amenonu-spatial.exe` |
| 配信CLI | `tools\scene-delivery\target\release\amenonu-delivery.exe` |
| QGISプラグイン | `qgis\build\amenonu_qgis-<バージョン>.zip` |

QGISで「プラグイン」→「プラグインの管理とインストール」→「ZIPからインストール」を開き、上記のZIPを選びます。格子集計を使う場合は、プラグインのドックの「参照」から **amenonu-spatial.exe** を指定してください。詳しくは[プラグインの使い方](../qgis/USAGE.md)を参照してください。

## セットアップとテスト

`Build` の前に `Setup` を実行する必要はありません。依存関係を先に準備したい場合や、開発用の検査を行う場合には次のコマンドを選べます。

```powershell
# テスト用の依存関係も準備する。製品のビルドは行わない
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tools\windows.ps1 Setup

# ビルドと自動テストを実行する
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tools\windows.ps1 Test

# 上記に配信、広域地図、共同作業の結合試験を追加する。Google Chromeが必要
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tools\windows.ps1 Test -Browser
```

`Test` はSDKの型検査・テスト、両Rustプロジェクトの整形検査・Clippy・テスト、QGIS関連のPython試験、Qtのオフスクリーン試験、Scene仕様試験、SDKとSpatialの相互運用試験を行います。失敗したコマンドで停止し、終了コードは非ゼロになります。

QGIS本体の操作やVR・AR実機試験は含みません。全国地図がない環境ではSDKの実データ試験が1件スキップされます。専用PostGIS・MySQLを使う試験2件は通常のCargoテストの対象外です。別途[開発手順](development.md)を参照してください。

## Windows内蔵3Dビューの検証

`Build` と `Test` はNuGetからWebView2 SDK 1.0.2903.40を取得し、SHA-256を確認して[接続用DLL](../qgis/windows/webview.cpp)をMSVCでビルドします。ZIPにはx64用DLLとライセンス文書が入ります。実行環境には[WebView2ランタイム](https://developer.microsoft.com/microsoft-edge/webview2/)が必要です。QGISがDLLを読み込んでいる間は置換できないため、再ビルド前にQGISを終了してください。

QGIS本体で通常表示とライブ表示を確かめるには、ビルド後に以下を実行してください。QGISのパスは環境に合わせて変更します。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\qgis\windows\test.ps1 -Qgis "C:\Program Files\QGIS 3.44.1\bin\qgis-bin.exe"
```

テストはZIPを展開して専用プロファイルでQGISを起動し、2層の表示、間隔変更、ウィンドウサイズへの追従、ドックを閉じた後のライブ停止を確認します。画面キャプチャとログは `qgis\build\webview-test-*` に残ります。

## ツールの選択とトラブル対処

- **pnpm** はCorepack経由で11.29.2を実行し、ロックファイルを固定してインストールします。`corepack.cmd` が見つからない場合はNode.js 24のインストール内容とPATHを確認してください。
- **Rust** は1.101.0のMSVC版を使います。一致する安定版がない場合はrustupで指定版を追加します。既定のツールチェーンを切り替える必要はありません。1.93.1では `h3o` の `mul_add` でコンパイルに失敗しました。`link.exe` が見つからない場合はC++ビルドツールを確認してください。
- **Python** はNuGetのCPython 3.12.10をダウンロードし、SHA-256を照合して `.windows\` に展開します。このフォルダーはGitの対象外です。再取得したいときは実行中の処理を終了し、`.windows\python-3.12.10` を別名にしてから再実行してください。
- **PythonとQtの競合** を防ぐため、スクリプト内だけで `python3.exe` と `PYO3_PYTHON` を専用Pythonに向けます。Python 3.7では `math.isqrt` が使えず、QGIS付属のPythonには `python3.lib` がない場合があります。PyQt6とjsonschemaも専用Pythonに導入します。QGISのPython環境にはインストールしません。
- **ZIP作成** はPython標準ライブラリで行います。Git Bash、zip、unzipは不要です。ファイル名のバージョンはプラグインの `metadata.txt` から読み取ります。
- **ネットワーク** はCorepack・npm、rustup・Cargo、NuGet、テスト時はPyPIへの接続が必要です。社内プロキシなどで取得に失敗した場合は、ログにある取得先への接続を確認して同じコマンドを再実行してください。
