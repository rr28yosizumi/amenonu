"""Plain-language labels, tooltips and guide text for the dock (UX Phase 1).

Pure text definitions only: no Qt/QGIS imports, so the wording and the
numbers in it can be unit-tested without a QGIS host.  The numeric claims
here must stay in sync with the implementation:

- H3 resolution 10 average edge length is about 75.9 m (H3 resolution
  table); the actual edge length varies by location.
- Maximum display height "automatic" is 24% of the map span, capped at
  100,000 m (``min(100000, span * 0.24)`` in the viewer / scene export).
- Limits differ by processing method: original form 100,000 features /
  1,000,000 vertices per analysis (``original.MAX_FEATURES`` /
  ``MAX_VERTICES``), grid aggregation 4,096 cells, spatiotemporal
  aggregation 4,096 planar bins and 65,536 non-empty bins
  (``cube.MAX_BINS`` / ``cube.check_result``).
- Ribbon width 10 m / thickness 1.5 m are example values, not measured
  data.
"""

import math

# --- Always-visible guidance -------------------------------------------------

CLI_NOTE = (
    "原形・背景・地形だけなら Spatial CLI は不要です。"
    "格子集計（H3・正方形・標準地域メッシュ）や時空間集計を使うときだけ、"
    "下の「詳細設定」で CLI を指定してください。"
)

# First-run guide.  Only features that already exist may be mentioned here:
# no purpose presets (Phase 3) and no summary / schematic preview (Phase 4).
GUIDE_TITLE = "はじめての方へ（まず3Dで見る）"
GUIDE_TEXT = (
    "①「レイヤーと列」で表示するデータを選ぶ（迷ったらサンプル）\n"
    "②「見せ方」を選ぶ（原形・背景・地形だけならCLI不要）\n"
    "③ 下の「3Dビューを開く」を押す\n"
    "複数の見せ方を比べたいときだけ「分析を追加」で一覧に入れます。"
    "一覧が空のときは、上の設定のまま単独表示します。"
)
SAMPLE_BUTTON = "CLI不要サンプルを追加（架空の建物）"
SAMPLE_TOOLTIP = (
    "架空の建物（合成データ）を新しいレイヤーとして追加し、原形表示の設定にします。"
    "既存のプロジェクトやレイヤーは上書きしません。追加後は「3Dビューを開く」を押してください。"
)

# Group headings, in dock order.  Purpose presets are Phase 3, so the first
# group is a first-run guide rather than a purpose picker.
HEADINGS = {
    "guide": GUIDE_TITLE,
    "layer": "レイヤーと列（表示するデータ）",
    "style": "見せ方（表示形式・集計・高さ）",
    "ground": "背景・地形（下絵と起伏）",
    "analyses": "分析一覧（複数を比べるときだけ）",
    "advanced": "詳細設定（CLI・最適化）",
}

# Secondary actions next to the primary "3Dビューを開く" button.
SECONDARY_NOTE = (
    "ライブ開始: 編集・表示範囲に追従して表示　／　"
    "Scene書き出し: XR等へ渡すファイルを作成（リボンは未対応）　／　"
    "広域配信用に分割: 地域をタイルに分けて書き出し（格子・時空間集計は未対応）"
)

# --- Plain-language suffixes for combo-box entries ---------------------------
# Display labels only; the stored plan values (keys) do not change.

KIND_LABELS = {
    "h3": "H3（六角形に集計）",
    "square": "正方形（四角形に集計）",
    "jis-mesh": "標準地域メッシュ（日本の統計用区画）",
    "original": "原形（QGISシンボルのまま立体化）",
    "ribbon": "リボン（道路・橋梁を帯状に立体化）",
}
METHOD_LABELS = {
    "count": "件数（点の数）",
    "sum": "合計",
    "mean": "平均",
    "min": "最小",
    "max": "最大",
}
RIBBON_MODE_LABELS = {
    "relative": "地表相対高（地面からの高さ）",
    "absolute": "絶対標高（海面など基準からの高さ）",
    "z": "頂点Z（標高）（形状のZ値を使う）",
}

# --- Form labels (technical term + plain-language gloss) ---------------------

LABELS = {
    "add_visible": None,  # button, no form label
    "layers": "元レイヤー（表示するデータ）",
    "visible": None,  # checkbox with its own text
    "title": "分析名（3Dでの名前）",
    "kind": "表示形式（見せ方）",
    "resolution": "H3解像度（六角形の細かさ）",
    "mesh": "区画サイズ（メッシュの大きさ）",
    "size": "一辺（正方形の大きさ）",
    "rings": "周数（中心から何周分）",
    "center": "中心（経度, 緯度）",
    "methods": "集計（まとめ方）",
    "fields": "数値列（集計する値）",
    "palette": "配色",
    "height": "最大表示高（柱の高さの上限）",
    "width_field": "幅員列 (m)（道路の幅）",
    "road_width": "幅員・欠損時（例示値）",
    "depth_field": "厚み列 (m)（橋・道路の厚み）",
    "deck_depth": "厚み・欠損時（例示値）",
    "ribbon_mode": "上面の高さ方式（高さの基準）",
    "elevation": "高さ列 (m)（建物などの高さ）",
    "base_height": "固定高・欠損時（列がない・欠けるとき）",
    "deck_height": "上面高・欠損時（列がない・欠けるとき）",
    "time_field": "時刻列（時間の変化）",
    "begin": "開始（UTC）",
    "end": "終了（除外）",
    "seconds": "時間幅（1区間の長さ）",
    "z_field": "高度列（地表比）（高さ・深さ）",
    "bottom": "下限（深度は負）",
    "top": "上限（除外）",
    "thickness": "Voxel厚（高さ方向の区切り）",
    "opacity": "不透明度（透け具合）",
    "base": "背景ラスタ / XYZ（下絵の地図）",
    "base_alpha": "背景の不透明度",
    "dem": "DEM（地形の高さ・第1バンド・m）",
    "relief": "地形の強調（起伏の見た目）",
    "ground_only": None,  # checkbox with its own text
    "cli": "Spatial CLI（集計用プログラム）",
}

# --- Tooltips for every control ----------------------------------------------
# One or two lines each: what it decides, and whether the default is fine.

LIMITS_TEXT = (
    "上限は方式別です。原形は1分析につき100,000地物・1,000,000頂点、"
    "格子集計は4,096セル、時空間集計は平面4,096区画・非空65,536区画までです。"
)

TOOLTIPS = {
    "add_visible": (
        "現在の縮尺で表示中の点・線・面を原形で一覧に追加します（CLI不要）。"
        "追加済みの層は除き、背景が未設定ならラスタ・タイルを合成します。"
    ),
    "layers": "3Dで表示する元データです。表示中かつ縮尺範囲内のベクターレイヤーから選びます。",
    "visible": (
        "オンのとき、今QGISで見えている範囲に交差する地物だけを表示します。"
        "迷ったらオンのまま、まず対象地域へズームしてください。"
    ),
    "title": "3Dビューや一覧で使う名前です。空欄なら元のレイヤー名を使います。",
    "kind": (
        "地物の見せ方です。原形・リボンは形のまま立体化し、格子は点の値を区画ごとに集計して柱にします。"
        + LIMITS_TEXT
    ),
    "resolution": (
        "H3の六角形の細かさです。大きいほど細かくなります。"
        "解像度10の平均辺長は約75.9mで、実際の辺長は場所により異なります。迷ったら10のままで大丈夫です。"
    ),
    "mesh": "標準地域メッシュ（日本の統計用区画）の大きさです。迷ったら500 mのまま試してください。",
    "size": "正方形区画の一辺の長さです。小さいほど細かくなりますが、区画数の上限（4,096セル）に近づきます。",
    "rings": "中心の区画から何周分まで表示するかです。周数が多いほど広い範囲を扱います。",
    "center": "正方形格子の中心です。「地図中心」で今の地図中心を入れられます。",
    "center_button": "今のQGIS地図の中心を、正方形格子の中心に入れます。",
    "methods": (
        "区画内の点の値をどうまとめるかです。柱の表示高は値の可視化であり、地物の実際の標高・高さではありません。"
    ),
    "fields": (
        "集計する数値の列です。件数のときは不要です。"
        "柱の表示高は値の大きさを表すもので、実際の高さではありません。"
    ),
    "palette": "柱や区画の色の組み合わせです。迷ったら既定のままで大丈夫です。",
    "height": (
        "集計柱の表示高の上限です。「自動」は地図表示幅の24%（上限100,000m）で、"
        "値の最大に合わせるわけではありません。表示高は実際の標高・高さとは別物です。"
    ),
    "width_field": "道路・橋梁の幅（幅員）をメートルで持つ列です。「固定幅」を選ぶと下の固定値を使います。",
    "road_width": (
        "幅員列がない・欠けている地物に使う幅です。初期値10mは例示値であり、実データの幅員ではありません。"
    ),
    "depth_field": "橋・道路の厚みをメートルで持つ列です。「固定厚」を選ぶと下の固定値を使います。",
    "deck_depth": (
        "厚み列がない・欠けている地物に使う厚みです。初期値1.5mは例示値であり、実データの厚みではありません。"
    ),
    "ribbon_mode": (
        "リボン上面の高さの基準です。地表相対高は地面からの高さ、絶対標高は基準面からの高さ、"
        "頂点Zは形状のZ値そのものを使います。単位はメートルです。"
    ),
    "elevation": (
        "建物などの高さをメートルで持つ列です。「固定高」を選ぶと下の固定値を使います。"
        "フィートや階数の列は自動換算しないため、メートルに変換した列を用意してください。"
    ),
    "base_height": "高さ列がない・欠けている地物に使う固定の高さです。0 mなら平らに表示します。",
    "deck_height": "上面の高さが欠けている地物に使う固定値です。高さ方式に合わせて入力してください。",
    "time_field": "時間の変化を見るための時刻列です。「使用しない」なら時間で分けません。",
    "begin": "表示する時間範囲の開始（UTC）です。ISO 8601形式で入力します。",
    "end": "表示する時間範囲の終了（UTC）です。この時刻ちょうどのデータは含みません。",
    "seconds": "時間を区切る1区間の長さです。短いほど細かく分かれますが、区画数の上限に近づきます。",
    "z_field": "高度・深度（地表比、メートル）で分けるための列です。「使用しない」なら高さで分けません。",
    "bottom": "表示する高度の下限です。地下・海中の深度は負の値で入力します。",
    "top": "表示する高度の上限です。この高さちょうどのデータは含みません。",
    "thickness": "Voxel（立体の区画）の高さ方向の厚さです。薄いほど細かく分かれます。",
    "opacity": "この分析の透け具合です。100%が不透明で、重ねて見るときに下げます。",
    "base": "下絵として敷く背景地図です。「なし」でも表示できます。迷ったら表示中のラスタ・タイルの合成を試してください。",
    "base_alpha": "背景地図の透け具合です。地形や柱を見やすくしたいときに下げます。",
    "dem": (
        "DEMは地形の高さを持つラスタです。第1バンドの値をメートルとして読みます。"
        "「なし」なら地表は標高0 mの平面になります。"
    ),
    "relief": (
        "地形の起伏を何倍に強調して見せるかです。表示上の効果であり、測定値そのものは変わりません。"
        "実寸で確認するときは1倍にしてください。"
    ),
    "ground_only": "分析を表示せず、背景と地形だけを3Dで見ます。地形の確認に使います。",
    "cli": (
        "格子・時空間集計を行う Amenonu Spatial CLI の実行ファイルです。"
        "原形・背景・地形だけなら不要です。信頼できるビルドだけを指定してください。"
    ),
    "browse": "Amenonu Spatial CLI の実行ファイルを選びます。原形・背景・地形だけなら不要です。",
    "optimize": (
        "GeoParquetを空間ソート等で高速化する道具です。3D表示には必須ではありません。"
        "元のファイルは上書きしません。"
    ),
    "add_analysis": "上の設定を分析一覧に追加します。複数の見せ方を比べるときだけ必要です。",
    "update_analysis": "一覧で選択中の分析を、上の設定で置き換えます。編集中の変更はこれで一覧に反映されます。",
    "analyses": (
        "表示する分析の一覧です。チェックした分析だけを表示します。"
        "一覧が空のときは上の設定で単独表示します。"
    ),
    "move_up": "選択中の分析を表示順で1つ上へ移します。",
    "move_down": "選択中の分析を表示順で1つ下へ移します。",
    "remove_analysis": "選択中の分析を一覧から外します。元のQGISレイヤーは削除しません。",
    "save_plans": (
        "分析一覧と背景・地形の設定をQGISプロジェクト内に記録します。"
        "その後、QGISプロジェクト自体の保存も必要です。記録しただけではディスク保存済みにはなりません。"
    ),
    "run": "主操作です。チェックした分析（空なら上の設定）を3Dビューで開きます。",
    "stop": "実行中の抽出・集計を中止します。",
    "live": "表示範囲・編集・時間設定に追従して表示し続けます。終了は「ライブ停止」です。",
    "export": "XR等へ渡す Amenonu Scene ファイルを書き出します。リボンは未対応です。",
    "wide": "広い地域をタイルに分けて書き出します。格子・時空間集計は未対応で、背景・DEM・原形に対応します。",
    "external": "オンのとき既定のブラウザで開きます。VRで見る場合や内蔵表示が使えない場合に使います。",
    "sample": SAMPLE_TOOLTIP,
    "guide": "初回ガイドです。手順どおりに進めれば、CLIなしでサンプルの3D表示まで到達できます。",
}


def h3_edge_hint(resolution):
    """Approximate average H3 edge length for a resolution, as display text.

    Anchored at resolution 10 = about 75.9 m and scaled by sqrt(7) per
    resolution step (the H3 aperture).  This is a guide value only; the
    actual edge length varies by location.
    """
    if not isinstance(resolution, int) or not 0 <= resolution <= 15:
        raise ValueError("H3解像度は0〜15です。")
    metres = 75.9 * math.sqrt(7) ** (10 - resolution)
    if metres >= 10000:
        size = f"約{metres / 1000:.1f} km"
    elif metres >= 100:
        size = f"約{metres:.0f} m"
    else:
        size = f"約{metres:.1f} m"
    return f"平均辺長 {size}（場所により異なります）"
