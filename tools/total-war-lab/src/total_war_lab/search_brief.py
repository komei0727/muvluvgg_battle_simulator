"""コマンドを動かせないAIへ渡す、総力戦の立案の依頼文（`search brief`）。

渡した先で探索DBもコマンドも使えないので、ルール・使ってよいユニットとメモリー・返答の形まで、
この1枚に入れる。相手と起点の編成は、頼まれたときだけ入れる。相手はほかの参加者の情報で外へ出すには
利用者の判断が要り、起点は、知られた編成に頼らない案を立てさせるときには見せないためである。相手を入れたときは、相手だけが
使うユニットとメモリーの効果も入れる。
"""

from __future__ import annotations

import math
import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from importlib import resources
from pathlib import Path

from mlgg_lab_common.api.client import EvaluationTransport
from mlgg_lab_common.api.preview import request_formation_start_stats
from mlgg_lab_common.inputs.catalog import PLAYABLE, Catalog, CatalogUnit
from mlgg_lab_common.inputs.effect_texts import EffectTexts, Entry, named
from mlgg_lab_common.interactive.settings import CombinedMoves
from mlgg_lab_common.models import ConfigError, FormationSpec, Position
from mlgg_lab_common.search.candidate import (
    Candidate,
    CandidateUnit,
    CombinedCandidate,
    materialize,
)
from mlgg_lab_common.search.problem import SearchProblem, SearchSpace

from .search_answer import POSITION_NAMES, position_name
from .search_space import FixedOpponent, read_fixed

_ATTRIBUTES = {
    "SHY": "シャイ",
    "CUTE": "キュート",
    "SMART": "スマート",
    "AGGRESSIVE": "アグレッシブ",
    "COMICAL": "コミカル",
    "CLEVER": "クレバー",
}
_TYPES = {"PHYSICAL": "物理", "ENERGY": "EN", "AGILE": "敏捷"}
_ROLES = {
    "PHYSICAL_ATTACKER": "物理アタッカー",
    "EN_ATTACKER": "ENアタッカー",
    "TANK": "タンク",
    "SUPPORT": "サポート",
    "CONTROL": "コントロール",
}
_APTITUDES = {"FRONT": "前衛", "BACK": "後衛"}
# 起点のままにする設定と、依頼文での呼び名。
_KEPT = {
    "replace_units": "編成に入れるユニット",
    "move_units": "配置",
    "replace_memories": "編成に入れるメモリー",
}


@dataclass(frozen=True)
class BriefRequest:
    count: int = 3
    include_start: bool = False
    include_opponents: bool = False
    strategies: Sequence[Path] = ()
    knowledge: Path | None = None


@dataclass
class Brief:
    text: str
    # 頼まれて入れたもの。渡す前に、外へ出してよいかを確かめられるようにする。
    includes: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)


def write_brief(
    problem: SearchProblem,
    parent: CombinedCandidate,
    request: BriefRequest,
    catalog: Catalog,
    texts: Mapping[str, EffectTexts] | None,
    transport: EvaluationTransport,
) -> Brief:
    """`texts` は `units`・`memories` の原文。`None` なら効果を載せない。"""
    kept = _kept_parts(problem)
    if kept and not request.include_start:
        raise ConfigError(
            f"この探索は{'・'.join(kept)}を起点から変えないので、起点を見せないと案を作れない。"
            "--include-start を付ける"
        )
    plans = "1案" if request.count == 1 else f"狙いの違う案を{request.count}案"
    writer = _Writer(problem, parent, catalog, transport)
    brief = Brief("")
    parts = [
        _fixed_text("opening.md").replace("{plans}", plans),
        _fixed_text("rules.md"),
        writer.conditions(kept),
    ]
    if request.include_opponents:
        parts.append(writer.opponents())
        brief.includes.append("相手の編成")
    if request.include_start:
        parts.append(writer.start())
        brief.includes.append("起点の編成")
    if request.strategies:
        parts.append("## 作戦\n\n次の作戦に沿って考える。複数あれば、案ごとに1つ選ぶ。")
        for path in request.strategies:
            title, body = _document(path)
            parts.append(body)
            brief.includes.append(f"作戦: {title}")
    if request.knowledge is not None:
        title, body = _document(request.knowledge)
        parts.append(
            "## 知識\n\n仮説と書いてあるものは、確かめられていない。条件が違えば当てはまらない。"
        )
        parts.append(body)
        brief.includes.append(f"知識: {title}")
    parts.extend([writer.units(), writer.memories()])
    if texts is not None:
        for title, kind, entries in (
            ("ユニットのスキル", "units", writer.unit_entries),
            ("メモリーの効果", "memories", writer.memory_entries),
        ):
            if entries:
                parts.append(_effects(title, entries, texts[kind]))
                brief.warnings.extend(texts[kind].missing_note(entries))
        if request.include_opponents:
            theirs = writer.opponent_only_entries()
            if any(theirs.values()):
                parts.append(_OPPONENT_ONLY)
            for kind, entries in theirs.items():
                parts.extend(_effect_parts(entries, texts[kind]))
                brief.warnings.extend(texts[kind].missing_note(entries))
    parts.append(_fixed_text("answer.md") + "\n" + writer.answer_rules())
    brief.text = "\n\n".join(part.strip() for part in parts) + "\n"
    return brief


def _fixed_text(name: str) -> str:
    """どの依頼文にも入れる文（`brief_texts/`）。"""
    return resources.files(__package__).joinpath("brief_texts", name).read_text(encoding="utf-8")


def _kept_parts(problem: SearchProblem) -> list[str]:
    moves = CombinedMoves.model_validate(problem.method.settings["moves"])
    return [name for key, name in _KEPT.items() if not getattr(moves, key)]


def _document(path: Path) -> tuple[str, str]:
    """渡す文書の題と、依頼文の章の下に収まるよう見出しを2段下げた本文。"""
    lines = path.read_text(encoding="utf-8").strip().splitlines()
    fenced, shifted = False, []
    for line in lines:
        if line.lstrip().startswith("```"):
            fenced = not fenced
        shifted.append(f"##{line}" if not fenced and re.match(r"#+ ", line) else line)
    title = next((line[2:].strip() for line in lines if line.startswith("# ")), path.stem)
    return title, "\n".join(shifted)


def _effects(title: str, entries: Iterable[Entry], texts: EffectTexts) -> str:
    return "\n\n".join([f"## {title}", *_effect_parts(entries, texts)])


def _effect_parts(entries: Iterable[Entry], texts: EffectTexts) -> Iterable[str]:
    for entry in entries:
        text = texts.of(entry)
        yield f"### {named(entry)}\n\n{'（説明なし）' if text is None else text.skills}"


def _table(header: Sequence[str], rows: Iterable[Sequence[object]]) -> str:
    lines = [header, ["---"] * len(header), *rows]
    return "\n".join("| " + " | ".join(map(str, line)) + " |" for line in lines)


_OPPONENT_ONLY = (
    "## 相手だけが使うユニットとメモリー\n\n"
    "相手の動きを読むための説明。自分の編成には入れられない。"
)
# 自分と相手の表で、値の基準をそろえる。片方だけに補正が入ると、強さを読み違える。
_STAT_NOTE = "編成・メモリー・スキルの補正が掛かる前の値。"
_STAT_HEADER = ("Lv", "HP", "攻撃力", "防御力", "行動速度", "会心率")


class _Writer:
    def __init__(
        self,
        problem: SearchProblem,
        parent: CombinedCandidate,
        catalog: Catalog,
        transport: EvaluationTransport,
    ) -> None:
        self._problem = problem
        self._parent = parent
        self._transport = transport
        self._units = {u.unit_definition_id: u for u in catalog.units if u.category == PLAYABLE}
        self._memories = {m.memory_definition_id: m for m in catalog.memories}
        # 起点に無い番号の範囲は、どの案も使わない。
        spaces = problem.formation_spaces or [problem.space] * len(parent.formations)
        self._spaces: list[SearchSpace] = spaces[: len(parent.formations)]
        self.unit_entries = [self._units[uid] for uid in self._pool("unit_pool")]
        self.memory_entries = [self._memories[mid] for mid in self._pool("memory_pool")]

    def conditions(self, kept: Sequence[str]) -> str:
        """どの案も守ること。"""
        lines = ["## 守ること", "", "編成の数と、編成ごとの体数・件数は次のとおりにする。", ""]
        for number, formation in enumerate(self._parent.formations, start=1):
            lines.append(
                f"- 編成{number}: ユニット{len(formation.units)}体・"
                f"メモリー{len(formation.memory_definition_ids)}件"
            )
            lines.extend(f"  - {line}" for line in self._space_lines(self._spaces[number - 1]))
        appearances = self._problem.appearances
        if appearances is not None:
            if appearances.default is not None:
                lines.append(f"- 同じユニットを入れてよいのは{appearances.default}編成まで")
            lines.extend(
                f"- {self._unit_name(uid)} を入れてよいのは{limit}編成まで"
                for uid, limit in appearances.units.items()
            )
        if kept:
            lines.append(f"- 「いまの編成」の{'・'.join(kept)}は変えない")
        lines.append("- ギアと育成は変えられない。能力値は下の表のとおり")
        return "\n".join(lines)

    def _space_lines(self, space: SearchSpace) -> list[str]:
        lines = []
        if space.fixed_units:
            fixed = "、".join(
                self._unit_name(f.unit_definition_id)
                + ("" if f.position is None else f" {position_name(f.position)}")
                for f in space.fixed_units
            )
            lines.append(f"必ず入れるユニット: {fixed}")
        if space.fixed_memories:
            fixed = "、".join(
                self._memory_name(f.memory_definition_id)
                + ("" if f.index is None else f" {f.index + 1}番目")
                for f in space.fixed_memories
            )
            lines.append(f"必ず入れるメモリー: {fixed}")
        if space.allowed_positions is not None:
            allowed = "・".join(position_name(p) for p in space.allowed_positions)
            lines.append(f"置いてよい配置: {allowed}")
        return lines

    def opponents(self) -> str:
        """相手の編成。`id` には参加者の名前が入り得るので書かない。"""
        found = read_fixed(self._problem.fixed).opponents
        total = sum(opponent.weight for opponent in found)
        parts = [
            "## 予想される相手\n\nどれか1つと当たる。当たりやすさで重み付けした勝率を上げたい。"
            f"能力値は相手の育成での、{_STAT_NOTE}"
        ]
        for number, opponent in enumerate(found, start=1):
            parts.append(f"### 相手{number}（当たりやすさ {opponent.weight / total:.0%}）")
            parts.extend(self._opponent_formations(opponent))
        return "\n\n".join(parts)

    def opponent_only_entries(self) -> dict[str, list[Entry]]:
        """相手の編成にあり、自分は使えないユニットとメモリー。"""
        formations = [
            formation
            for opponent in read_fixed(self._problem.fixed).opponents
            for formation in opponent.formations
        ]
        units = dict.fromkeys(u.unit_definition_id for f in formations for u in f.units)
        memories = dict.fromkeys(mid for f in formations for mid in f.memory_definition_ids)
        return {
            "units": [e for uid in units if (e := self._units[uid]) not in self.unit_entries],
            "memories": [
                e for mid in memories if (e := self._memories[mid]) not in self.memory_entries
            ],
        }

    def _opponent_formations(self, opponent: FixedOpponent) -> Iterable[str]:
        for number, formation in enumerate(opponent.formations, start=1):
            yield self._formation(f"編成{number}", formation)

    def start(self) -> str:
        """いまの編成。候補の名前には相手の名前が入り得るので書かない。"""
        formations = materialize(self._problem, self._parent)
        return "\n\n".join(
            [
                f"## いまの編成\n\n能力値は自分の育成での、{_STAT_NOTE}",
                *(self._formation(f"編成{n}", f) for n, f in enumerate(formations, start=1)),
            ]
        )

    def _formation(self, title: str, formation: FormationSpec) -> str:
        stats = request_formation_start_stats(self._transport, formation)
        rows = [
            [
                position_name(unit.position),
                self._unit_name(unit.unit_definition_id),
                *_base_cells(unit.level, found),
            ]
            for unit, found in zip(formation.units, stats, strict=True)
        ]
        memories = "、".join(map(self._memory_name, formation.memory_definition_ids)) or "なし"
        table = _table(("配置", "ユニット", *_STAT_HEADER), rows)
        return f"{title}（メモリー: {memories}）\n\n{table}"

    def units(self) -> str:
        differs = self._differs("unit_pool")
        header = ("ID", "名前", "属性", "タイプ", "ロール", "適正", *_STAT_HEADER)
        rows = []
        for unit in self.unit_entries:
            row = [
                unit.unit_definition_id,
                unit.display_name,
                _attribute(unit),
                _TYPES.get(unit.unit_type, unit.unit_type),
                _ROLES.get(unit.role, unit.role),
                "・".join(_APTITUDES.get(a, a) for a in unit.position_aptitudes),
                *self._alone(unit),
            ]
            if differs:
                row.append(self._formations_with("unit_pool", unit.unit_definition_id))
            rows.append(row)
        return f"## 使ってよいユニット\n\n能力値は自分の育成での、{_STAT_NOTE}\n\n" + _table(
            (*header, "使える編成") if differs else header, rows
        )

    def memories(self) -> str:
        if not self.memory_entries:
            return "## 使ってよいメモリー\n\nなし"
        differs = self._differs("memory_pool")
        rows = [
            [memory.memory_definition_id, memory.display_name]
            + (
                [self._formations_with("memory_pool", memory.memory_definition_id)]
                if differs
                else []
            )
            for memory in self.memory_entries
        ]
        header = ("ID", "名前", "使える編成") if differs else ("ID", "名前")
        return "## 使ってよいメモリー\n\n" + _table(header, rows)

    def answer_rules(self) -> str:
        return "\n".join(
            [
                f"- `formations` は出撃順で、{len(self._parent.formations)}個。",
                f"- `position` は {'・'.join(POSITION_NAMES.values())} のどれか。",
                "- ユニットとメモリーは、表のIDをそのまま写す。",
                "- `label` は案ごとに違う名前にする。",
            ]
        )

    def _alone(self, unit: CatalogUnit) -> list[str]:
        """育成だけを当てた能力値。"""
        member = CandidateUnit(
            unitDefinitionId=unit.unit_definition_id, position=Position(column=0, row="FRONT")
        )
        formation = materialize(self._problem, Candidate(units=(member,)))
        [found] = request_formation_start_stats(self._transport, formation)
        return _base_cells(formation.units[0].level, found)

    def _pool(self, kind: str) -> list[str]:
        return list(dict.fromkeys(e for space in self._spaces for e in getattr(space, kind)))

    def _differs(self, kind: str) -> bool:
        return len({frozenset(getattr(space, kind)) for space in self._spaces}) > 1

    def _formations_with(self, kind: str, entry_id: str) -> str:
        return "・".join(
            str(n) for n, s in enumerate(self._spaces, start=1) if entry_id in getattr(s, kind)
        )

    def _unit_name(self, uid: str) -> str:
        return named(self._units[uid]) if uid in self._units else uid

    def _memory_name(self, mid: str) -> str:
        return named(self._memories[mid]) if mid in self._memories else mid


def _attribute(unit: CatalogUnit) -> str:
    main = _ATTRIBUTES.get(unit.attribute, unit.attribute)
    if unit.sub_attribute is None:
        return main
    return f"{main}（{_ATTRIBUTES.get(unit.sub_attribute, unit.sub_attribute)}）"


def _base_cells(level: int | None, found: Mapping) -> list[str]:
    """編成ボーナスの前の値。

    クレバーのように1体だけの編成にも付くボーナスがあるので、1体で測っても、戦闘開始時の値には
    補正が混ざる。
    """
    stats = found["enhancedBaseStats"]
    # レベルを書かない育成は、APIの既定値の200になる。
    return [
        str(200 if level is None else level),
        # ゲームの画面と同じく、端数は切り捨てる。
        *(str(math.floor(stats[key])) for key in ("maximumHp", "attack", "defense", "actionSpeed")),
        f"{stats['criticalRate']:.1f}%",
    ]
