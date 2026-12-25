"""`notes.md` の、コマンドが書く範囲だけを書き換える。

範囲は目印の組で決め、その外は手で書く文章として1バイトも変えない。目印がちょうど1組で
なければ、手で書いた文章を消しかねないので、場所を推測せずに止める。
"""

from __future__ import annotations

import shutil
import tempfile
from pathlib import Path
from typing import Literal

from mlgg_lab_common.models import ConfigError

NOTES_FILE = "notes.md"
BEGIN = "<!-- report:begin -->"
END = "<!-- report:end -->"

_TEMPLATE = """\
# {title}

## ルール

## 起点

## 結果

{block}

## 採用案
"""


def write_section(
    path: Path, section: str, *, title: str
) -> Literal["CREATED", "UPDATED", "UNCHANGED"]:
    """目印の間を `section` にする。ファイルが無ければ `title` を見出しにして作る。"""
    # 目印と同じ文字列（ラベルなどに入り得る）が中にあると、次に範囲を決められなくなる。
    block = f"{BEGIN}\n\n{section.strip().replace('<!--', '&lt;!--')}\n\n{END}"
    try:
        current = path.read_bytes()
    except FileNotFoundError:
        # `x`: 確かめた後に別の手段で置かれたファイルを上書きしない。
        with path.open("x", encoding="utf-8") as file:
            file.write(_TEMPLATE.format(title=title, block=block))
        return "CREATED"
    begin, end = BEGIN.encode(), END.encode()
    counts = current.count(begin), current.count(end)
    first, last = current.find(begin), current.find(end)
    if counts != (1, 1) or last < first:
        raise ConfigError(_marker_error(path, counts))
    updated = current[:first] + block.encode() + current[last + len(end) :]
    if updated == current:
        return "UNCHANGED"
    _replace(path.resolve(), updated)
    return "UPDATED"


def _marker_error(path: Path, counts: tuple[int, int]) -> str:
    found = (
        "終わりの目印が始まりより前にある"
        if counts == (1, 1)
        else f"目印がちょうど1組ではない（始まり {counts[0]}件、終わり {counts[1]}件）"
    )
    return (
        f"{path}: {found}ので書き換えない。結果を入れる場所に、次の2行を1回ずつこの順で書く"
        f"（間の文章はコマンドが書き直す）:\n{BEGIN}\n{END}"
    )


def _replace(path: Path, content: bytes) -> None:
    """途中で止まっても手で書いた文章を失わないよう、書き終えたファイルと入れ替える。"""
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=f".{path.name}.", delete=False) as out:
        temporary = Path(out.name)
        try:
            out.write(content)
            out.close()
            shutil.copymode(path, temporary)
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)
