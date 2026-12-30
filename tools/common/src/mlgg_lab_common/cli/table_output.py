"""Rich の表を、端末でない出力先でも値を切らずに出す。"""

from __future__ import annotations

from collections.abc import Sequence

from rich.console import Console, RenderableType
from rich.measure import Measurement

# 表が要る幅を測るときの上限。どの表もこれより狭い。
_MEASURE_LIMIT = 10_000


def print_unclipped(console: Console, renderable: RenderableType) -> None:
    """端末でない出力先（パイプ・ファイル・Claude Code の Bash）では、表を要る幅まで広げて出す。

    Rich は端末でない出力先の幅を80桁とみなし、収まらない列の値を「…」で切る。
    探索の比較やギアは数値を読むための表なので、値が切れると使えない。
    端末では利用者の端末幅に従う（狭ければ折り返す）。
    """
    if console.is_terminal:
        console.print(renderable)
        return
    needed = Measurement.get(
        console, console.options.update_width(_MEASURE_LIMIT), renderable
    ).maximum
    original = console.width
    console.width = max(original, needed)
    try:
        console.print(renderable)
    finally:
        console.width = original


def verdict(interval: Sequence[float] | None) -> str:
    """差の95%区間が0より上なら「上」、下なら「下」、0にかかれば「判別不能」。"""
    if interval is None:
        return "—"
    low, high = interval
    if low > 0:
        return "上"
    if high < 0:
        return "下"
    return "判別不能"
