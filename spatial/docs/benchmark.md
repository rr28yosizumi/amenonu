# 0.3.0 並列実行とメモリ制御

macOS arm64、Rust 1.101.0、release。前版と同じ東京駅周辺の合成100万点、count、固定シード42。今回は点生成、セル判定、集計、ソート、Grid 1.0のJSON出力まで含む。入力ファイルのデコードは含まない。0.2.0の純粋な集計時間と直接比較しない。

|格子|1スレッド 3回 (ms)|4スレッド 3回 (ms)|中央値の比|4スレッド最大RSS|
|---|---|---|---:|---:|
|正方形 100 m|93.82 / 77.29 / 56.30|41.43 / 41.08 / 41.44|1.87倍|17.38 MiB|
|標準地域メッシュ 250 m|29.97 / 29.82 / 31.20|26.91 / 26.62 / 25.24|1.13倍|6.02 MiB|
|H3 解像度10|182.78 / 182.34 / 178.83|71.06 / 70.82 / 69.48|2.57倍|12.92 MiB|

いずれも作業予算64 MiB、退避なし。各格子で1・4スレッドの出力JSONをバイト単位で比較し一致した。H3を4スレッド、予算4 MiBで追加計測した結果、126回の書き出し、2,381.47 ms（1回）、最大RSS 6.19 MiBで、64 MiB時のJSONと一致した。作業予算とRSSの違いは[実行ガイド](pipeline.md)を参照。実行時間はハードウェア、データ分布、ディスク、他プロセスの負荷で変わる。

```sh
cargo build --release --locked -p amenonu-spatial-pipeline --example bounded
for grid in square jis-mesh h3; do
  for threads in 1 4; do
    for run in 1 2 3; do
      /usr/bin/time -l target/release/examples/bounded "$grid" "$threads" 64 > "target/$grid-$threads.json"
    done
  done
  cmp "target/$grid-1.json" "target/$grid-4.json"
done
/usr/bin/time -l target/release/examples/bounded h3 4 4 > target/h3-spill.json
cmp target/h3-4.json target/h3-spill.json
```

# 0.2.0 集計ベンチマーク

macOS arm64、Rust 1.101.0、release、単一スレッドで計測。東京駅を中心に経度幅0.30°、緯度幅0.24°の矩形内へ、固定シード42で100万点を一様に生成した。各形式3回の結果。毎回 count の総和が100万と一致することを確認した。

|格子|使用セル数|処理時間3回 (ms)|中央値 (ms)|最大RSS (MiB)|
|---|---:|---|---:|---:|
|正方形 100 m、160周|73,071|76.35 / 59.38 / 57.80|59.38|15.39|
|標準地域メッシュ 250 m|11,252|25.25 / 25.87 / 25.79|25.79|3.59|
|H3 解像度10|52,692|175.88 / 217.63 / 216.40|216.40|10.95|

時間には合成点の生成、セル割当、集計、ID整形、ソート、結果検証を含む。ファイルI/O、JSON変換、DB、描画は含めていない。RSSはプロセス全体の最大値。セル数・形状・範囲は形式ごとに異なる。合成データでの参考値で、実データの応答時間を保証しない。

```sh
cargo build --release --locked -p amenonu-spatial-core --example million
for grid in square jis-mesh h3; do
  for run in 1 2 3; do
    /usr/bin/time -l target/release/examples/million "$grid"
  done
done
```

Linuxでメモリを測定する場合、GNU timeの -v を使い、RSSの単位を確認する。
