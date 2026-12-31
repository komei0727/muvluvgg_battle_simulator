"""ユニット・メモリーの原文（`raw/units/`・`raw/memories/` の Markdown）。

Catalog と API は効果文を持たないので、効果を文で探す・読むときはここを使う。Catalog との対応は、
原文の「名前」と Catalog の表示名で取る。
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass
from pathlib import Path


class SourceTextError(Exception):
    """原文の置き場所が無い、または原文として読めない。"""


_NAME = re.compile(r"^\s*名前[：:]\s*(.+?)\s*$", re.MULTILINE)
_FIRST_SKILL = re.compile(r"^\s*(?:スキル\d+\s*$|効果\d*[：:])", re.MULTILINE)
# 効果文の始まり。ユニットは「- 効果：」、メモリーは「効果１：」。
_EFFECT = re.compile(r"^\s*(?:-\s*)?効果\d*[：:]\s*(.*)$")
# 効果文の終わり。効果文は複数行に渡り、途中に「・対象が味方の場合：」のような行や空行もある
# ので、スキルの見出しと、効果以外の項目だけで区切る。
_NOT_EFFECT = re.compile(
    r"^\s*(?:スキル\d+\s*$|-\s*(?:スキル種別|スキル名|クールタイム|消費ポイント|威力)[：:])"
)


@dataclass(frozen=True)
class SourceText:
    name: str
    body: str
    effects: str

    @property
    def skills(self) -> str:
        """スキル（メモリーは効果）の説明だけ。ユニットの原文の前半にある能力値を除く。

        原文の能力値は育成前の値なので、育成を当てた値と並べると取り違える。
        """
        found = _FIRST_SKILL.search(self.body)
        return self.body if found is None else self.body[found.start() :].strip()

    def mentions(self, query: str) -> bool:
        """効果文に `query` を含むか。

        能力値やスキル名の行は見ない。「会心率：20%」はどのユニットの原文にもあり、本文全体を
        探すと「会心率」で全員が当たる。
        """
        return _normalized(query) in _normalized(self.effects)


def load_source_texts(directory: Path) -> dict[str, SourceText]:
    """`directory` の原文を、名前ごとに読む。"""
    if not directory.is_dir():
        raise SourceTextError(f"原文の置き場所が無い: {directory}")
    texts: dict[str, SourceText] = {}
    for path in sorted(directory.glob("*.md")):
        try:
            body = path.read_text(encoding="utf-8").strip()
        except (OSError, UnicodeDecodeError) as error:
            raise SourceTextError(f"{path}: 原文を読めない: {error}") from error
        name = _NAME.search(body)
        if name is None:
            raise SourceTextError(f"{path}: 「名前：」の行が無い")
        if name[1] in texts:
            raise SourceTextError(f"{path}: 「{name[1]}」の原文がほかにもある")
        texts[name[1]] = SourceText(name=name[1], body=body, effects=_effects(body))
    if not texts:
        raise SourceTextError(f"原文（*.md）が1件も無い: {directory}")
    return texts


def _effects(body: str) -> str:
    lines: list[str] = []
    inside = False
    for line in body.splitlines():
        start = _EFFECT.match(line)
        if start is not None:
            inside = True
            lines.append(start[1])
        elif _NOT_EFFECT.match(line):
            inside = False
        elif inside:
            lines.append(line)
    return "\n".join(lines)


def _normalized(text: str) -> str:
    # 原文は全角と半角の数字・記号が混ざっている。
    return unicodedata.normalize("NFKC", text).casefold()
