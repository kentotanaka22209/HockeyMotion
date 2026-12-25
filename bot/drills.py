"""Weakest-axis -> one focus point + two concrete drills (rule based)."""
from __future__ import annotations

from typing import Dict, Tuple
from urllib.parse import quote_plus

AXIS_LABELS = {"stance": "姿勢・膝", "rom_power": "可動・移動", "vision": "視野",
               "tempo_release": "テンポ・リリース", "stability": "安定性・対称性"}

# (focus cue, [drill, drill]) per technique x axis; generic fallback below.
DRILLS: Dict[str, Dict[str, Tuple[str, list]]] = {
    "forward_stride": {
        "stance": ("膝を深く曲げて低い姿勢を保つ", ["壁際スクワット姿勢30秒×3", "低姿勢グライド（片足）20m×4"]),
        "rom_power": ("蹴り出しを最後まで伸ばし切る", ["片足プッシュ→2秒グライド×10", "陸上ラテラルバウンド15回×3"]),
        "vision": ("顎を上げて前方を見る", ["コーン3点を見ながら滑走×6", "パートナーの指数字当て滑走×6"]),
        "tempo_release": ("リカバリーを速く体の下へ戻す", ["クイックステップ20秒×4", "メトロノーム120でストライド×4周"]),
        "stability": ("左右の蹴り出しを揃える", ["片足バランス60秒×左右3", "片足グライド距離測定×左右5"]),
    },
    "crossover": {
        "stance": ("内側の膝を深く入れて低くなる", ["サークル低姿勢クロス×左右4周", "壁際クロスステップ30回×3"]),
        "rom_power": ("外足で強く押し切る", ["クロス→爆発スタート×8", "ラテラルランジ15回×3"]),
        "vision": ("ターン出口の先を見る", ["出口コーン注視クロス×左右6", "ヘッドアップ・サークル×4周"]),
        "tempo_release": ("足の入れ替えを速くする", ["その場クイッククロス20秒×4", "小回りサークル×左右6"]),
        "stability": ("上体を倒しすぎず軸を保つ", ["片足エッジホールド30秒×左右3", "ゆっくりクロス（3秒/歩）×左右4周"]),
    },
    "stickhandling": {
        "stance": ("膝を曲げてパックに近づく", ["低姿勢ドリブル60秒×3", "スクワット保持ドリブル30秒×3"]),
        "rom_power": ("可動域を広く、体の横まで運ぶ", ["ワイドドリブル（左右最大幅）60秒×3", "片手リーチドリブル30秒×左右3"]),
        "vision": ("パックを見ずに顔を上げる", ["壁の数字読みドリブル60秒×3", "ヘッドアップ・8の字×6"]),
        "tempo_release": ("切り返しのテンポを上げる", ["メトロノーム140ドリブル60秒×3", "クイックタッチ20秒×5"]),
        "stability": ("左右均等にパックを扱う", ["バックハンド側重点ドリブル60秒×3", "片足バランスドリブル30秒×左右3"]),
    },
    "wrist_shot": {
        "stance": ("膝を曲げて体重を乗せる土台を作る", ["低姿勢ウェイトシフト30回×3", "片足バランスシュート×左右10"]),
        "rom_power": ("体重移動とトップハンドの引き出しを大きく", ["大きく引いて打つ×15", "メディシンボール回旋スロー10回×3"]),
        "vision": ("リリース時にゴールを見る", ["ターゲット注視シュート×15", "顔上げ確認ドリブル→シュート×10"]),
        "tempo_release": ("キャッチからリリースを速く", ["ワンタッチシュート×15", "クイックリリース（合図で打つ）×15"]),
        "stability": ("フォロースルーで軸を残す", ["フィニッシュ3秒保持シュート×15", "片足フィニッシュ×左右10"]),
    },
    "slap_shot": {
        "stance": ("膝と股関節を深く使って構える", ["低姿勢バックスイング保持30秒×3", "スクワットジャンプ10回×3"]),
        "rom_power": ("バックスイングと体重移動を大きく", ["フルスイング×15", "メディシンボールスラム10回×3"]),
        "vision": ("インパクト後はゴールを見る", ["ターゲット注視スラップ×12", "顔上げフィニッシュ×12"]),
        "tempo_release": ("振り下ろしの速度を上げる", ["ハーフスイング高速×15", "スティック素振り30回×3"]),
        "stability": ("軸足でバランスを保つ", ["フィニッシュ保持スラップ×12", "片足バランス60秒×左右3"]),
    },
    "sweep_pass": {
        "stance": ("低い姿勢でブレードを氷につける", ["低姿勢スイープ30回×3", "スクワット保持パス×20"]),
        "rom_power": ("体全体で払い出す", ["大きく払うロングパス×15", "回旋メディシンボールスロー10回×3"]),
        "vision": ("受け手を見てから出す", ["ターゲット注視パス×20", "ヘッドアップ・ドリブル→パス×10"]),
        "tempo_release": ("もらってすぐ出す", ["ワンタッチパス×20", "クイックパス（合図）×15"]),
        "stability": ("左右どちらからでも出せるように", ["バックハンドパス×20", "片足バランスパス×左右10"]),
    },
}

GENERIC = {
    "stance": ("膝を深く曲げて低い姿勢を保つ", ["低姿勢保持60秒×3", "スクワット15回×3"]),
    "rom_power": ("可動域を大きく使う", ["最大可動域でゆっくり反復×15", "ストレッチ＋反復×3"]),
    "vision": ("顔を上げて前方を見る", ["ヘッドアップ反復60秒×3", "視線固定ドリル×6"]),
    "tempo_release": ("テンポを上げる", ["メトロノーム反復60秒×3", "クイック反復20秒×5"]),
    "stability": ("左右差をなくす", ["片足バランス60秒×左右3", "弱い側重点反復×15"]),
}


# YouTube search terms per technique x weakest axis, for the
# "🎯 次のドリル動画" link appended to every analysis result.
VIDEO_QUERIES: Dict[str, Dict[str, str]] = {
    "forward_stride": {
        "stance": "hockey skating low stance knee bend drill",
        "rom_power": "hockey stride push off extension drill",
        "vision": "hockey skating head up drill",
        "tempo_release": "hockey quick recovery stride drill",
        "stability": "hockey single leg balance skating drill"},
    "crossover": {
        "stance": "hockey crossover low stance drill",
        "rom_power": "hockey crossover power push drill",
        "vision": "hockey crossover head up drill",
        "tempo_release": "hockey quick crossover drill",
        "stability": "hockey edge control balance drill"},
    "stickhandling": {
        "stance": "hockey stickhandling low stance drill",
        "rom_power": "hockey wide stickhandling reach drill",
        "vision": "hockey stickhandling head up drill",
        "tempo_release": "hockey quick hands stickhandling drill",
        "stability": "hockey backhand stickhandling drill"},
    "wrist_shot": {
        "stance": "hockey wrist shot weight transfer drill",
        "rom_power": "hockey wrist shot top hand pull drill",
        "vision": "hockey shooting head up target drill",
        "tempo_release": "hockey quick release wrist shot drill",
        "stability": "hockey shot follow through balance drill"},
    "slap_shot": {
        "stance": "hockey slap shot stance drill",
        "rom_power": "hockey slap shot power weight transfer drill",
        "vision": "hockey slap shot accuracy drill",
        "tempo_release": "hockey slap shot swing speed drill",
        "stability": "hockey slap shot balance drill"},
    "sweep_pass": {
        "stance": "hockey sweep pass technique drill",
        "rom_power": "hockey hard pass power drill",
        "vision": "hockey passing head up drill",
        "tempo_release": "hockey quick touch passing drill",
        "stability": "hockey backhand pass drill"},
}
GENERIC_VIDEO_QUERY = "ice hockey training drill"


def drill_video_url(doc: Dict) -> str:
    """YouTube search URL for the weakest axis of this result."""
    tech = doc["meta"]["technique"]
    axis = weakest_axis(doc)
    query = VIDEO_QUERIES.get(tech, {}).get(axis, GENERIC_VIDEO_QUERY)
    return ("https://www.youtube.com/results?search_query="
            + quote_plus(query))


def weakest_axis(doc: Dict) -> str:
    axes = doc["scores"]["axes"]
    return min(axes, key=lambda a: axes[a])


def drill_text(doc: Dict) -> str:
    """Markdown block: one weakness + two drills."""
    tech = doc["meta"]["technique"]
    axis = weakest_axis(doc)
    cue, drills = DRILLS.get(tech, {}).get(axis, GENERIC[axis])
    score = doc["scores"]["axes"][axis]
    lines = [f"🎯 **今週直す1点: {AXIS_LABELS[axis]}（{score}点）** — {cue}"]
    lines += [f"- ドリル{i}: {d}" for i, d in enumerate(drills, 1)]
    lines.append(f"- 🎬 [次のドリル動画を探す]({drill_video_url(doc)})"
                 "（YouTube検索）")
    return "\n".join(lines)
