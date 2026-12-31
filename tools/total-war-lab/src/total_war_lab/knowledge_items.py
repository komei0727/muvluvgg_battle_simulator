"""知識・作戦の Markdown を、1つずつ確かめられる項目（箇条書き・表の行・段落）に分ける。"""

from __future__ import annotations

import re
from collections.abc import Iterator
from dataclasses import dataclass

_HEADING = re.compile(r"#{1,6}\s+(.*)")
_BULLET = re.compile(r"(?:[-*+]|\d+\.)\s+(.*)")
_RULE_ROW = re.compile(r"\|[\s:|-]+\|")
_BETWEEN_WORDS = re.compile(r"(?<=[!-~])\n(?=[!-~])")


@dataclass(frozen=True)
class Item:
    # いちばん近い見出し。
    section: str
    text: str

    @property
    def key(self) -> str:
        """折り返しや表の桁ぞろえを変えても、同じ項目とみなすための形。"""
        return compact(self.text)


def compact(text: str) -> str:
    return "".join(text.split())


def sections_of(markdown: str) -> list[str]:
    return [m[1].strip() for line in markdown.splitlines() if (m := _HEADING.match(line))]


def items_of(markdown: str) -> list[Item]:
    return list(_items(markdown.splitlines()))


def _items(lines: list[str]) -> Iterator[Item]:
    section = ""
    block: list[str] = []

    def flush() -> Iterator[Item]:
        if block:
            yield Item(section, _joined(block))
            block.clear()

    for number, line in enumerate(lines):
        text = line.strip()
        if heading := _HEADING.match(line):
            yield from flush()
            section = heading[1].strip()
        elif not text:
            yield from flush()
        elif text.startswith("|"):
            yield from flush()
            after = lines[number + 1].strip() if number + 1 < len(lines) else ""
            # 見出しの行と区切りの行は、主張ではない。
            if not _RULE_ROW.fullmatch(text) and not _RULE_ROW.fullmatch(after):
                cells = [cell.strip() for cell in text.strip("|").split("|")]
                yield Item(section, " | ".join(cells))
        elif bullet := _BULLET.match(text):
            yield from flush()
            block.append(bullet[1])
        else:
            block.append(text)
    yield from flush()


def _joined(lines: list[str]) -> str:
    # 日本語の文の途中の改行は、空白にしない。英数字どうしの間だけ空ける。
    return _BETWEEN_WORDS.sub(" ", "\n".join(lines)).replace("\n", "")
