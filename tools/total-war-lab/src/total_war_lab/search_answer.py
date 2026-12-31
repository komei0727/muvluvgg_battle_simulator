"""AIの返答に書かれた編成の案を、探索の変更案にする（`search import`）。

返答は人が貼り付けた文章で、名前の写し間違いや形の崩れが混ざる。見つけた誤りは案ごとに全部返し、
AIへそのまま送り返せるようにする。正しい案の合否は、ほかの案と同じ判定（`propose`）に任せる。
"""

from __future__ import annotations

import json
import re
import unicodedata
from collections.abc import Sequence
from dataclasses import dataclass
from difflib import SequenceMatcher
from typing import Any

from pydantic import Field, ValidationError

from mlgg_lab_common.experiments.search_store import SqliteSearchStore
from mlgg_lab_common.inputs.catalog import PLAYABLE, Catalog
from mlgg_lab_common.inputs.effect_texts import Entry, definition_id, named
from mlgg_lab_common.interactive.labels import resolve_candidates
from mlgg_lab_common.interactive.propose import ProposeRequest, propose
from mlgg_lab_common.interactive.rounds import saved_candidates
from mlgg_lab_common.interactive.written_formation import NumberedFormation
from mlgg_lab_common.models import ConfigError, Position, Spec
from mlgg_lab_common.search.candidate import CandidateUnit, CombinedCandidate

from .search_profile import TOTAL_WAR_PROFILE

# 依頼文と返答で使う配置の名前。
POSITION_NAMES = {
    (row, column): f"{line}{place}"
    for row, line in (("FRONT", "前衛"), ("REAR", "後衛"))
    for column, place in enumerate(("左", "中央", "右"))
}
_POSITIONS = {
    name: Position.model_validate({"column": column, "row": row})
    for (row, column), name in POSITION_NAMES.items()
}
# 「名前（ID）」「ID（名前）」の、括弧の外と中。名前にも括弧があり得るので、最後の組だけを見る。
_WITH_PARENTHESES = re.compile(r"^(?P<outer>.+)\((?P<inner>[^()]+)\)$")
_MAX_SUGGESTIONS = 3


def position_name(position: Position) -> str:
    return POSITION_NAMES[position.row, position.column]


class AnsweredUnit(Spec):
    unit: str
    position: str


class AnsweredFormation(Spec):
    units: list[AnsweredUnit] = Field(min_length=1)
    memories: list[str]


class AnsweredPlan(Spec):
    label: str = Field(min_length=1)
    reason: str | None = None
    formations: list[AnsweredFormation] = Field(min_length=1)


@dataclass(frozen=True)
class ImportedAnswer:
    # 案ごとの合否と、誤りの一覧。返答に書かれた順。
    plans: list[dict[str, Any]]
    # 誤りの無い案。`search try` に渡せる形。
    proposals: list[dict[str, Any]]


def import_answer(
    store: SqliteSearchStore,
    catalog: Catalog,
    text: str,
    parent: str,
    *,
    label_prefix: str = "",
) -> ImportedAnswer:
    """返答の案を調べる。探索には何も登録しない。"""
    [parent_id] = resolve_candidates(store, [parent])
    start = saved_candidates(store)[parent_id]
    assert isinstance(start, CombinedCandidate)
    units = _Names("ユニット", [u for u in catalog.units if u.category == PLAYABLE])
    memories = _Names("メモリー", catalog.memories)

    plans: list[dict[str, Any]] = []
    requests: dict[int, ProposeRequest] = {}
    for index, raw in enumerate(read_plans(text)):
        request, label, problems = _request_of(raw, parent, len(start.formations), units, memories)
        label = f"{label_prefix}{label}"
        if request is not None:
            requests[index] = request.model_copy(update={"label": label})
        plans.append(
            {"label": label, "candidateId": None, "status": "REJECTED", "problems": problems}
        )
    judged = propose(store, TOTAL_WAR_PROFILE, list(requests.values()), None, dry_run=True)
    proposals = []
    for (index, request), result in zip(requests.items(), judged, strict=True):
        rejected = result["status"] == "REJECTED"
        plans[index] |= {
            "candidateId": result["candidateId"],
            "status": "REJECTED" if rejected else "OK",
            "problems": result["problems"],
        }
        if not rejected:
            proposals.append(request.model_dump(mode="json", by_alias=True, exclude_none=True))
    return ImportedAnswer(plans, proposals)


def read_plans(text: str) -> list[Any]:
    """返答の文章から、`plans` を持つJSONを1つ取り出す。"""
    found: list[dict] = []
    decoder = json.JSONDecoder()
    at = text.find("{")
    while at != -1:
        try:
            value, end = decoder.raw_decode(text, at)
        except json.JSONDecodeError:
            end = at + 1
        else:
            # 同じ内容を書き直しただけなら1つとみなす。
            if isinstance(value, dict) and "plans" in value and value not in found:
                found.append(value)
        at = text.find("{", end)
    if not found:
        raise ConfigError(
            "返答に、plans を持つJSONが無い（途中で切れているか、JSONとして読めない）。"
            "依頼文の「返答の形」で書き直してもらう"
        )
    if len(found) > 1:
        raise ConfigError(
            f"返答に、内容の違う plans が{len(found)}つある。どれを使うか決めて、1つだけ残す"
        )
    plans = found[0]["plans"]
    if not isinstance(plans, list):
        raise ConfigError("返答の plans が配列でない")
    if not plans:
        raise ConfigError("返答の plans に案が1つも無い")
    return plans


def _request_of(
    raw: Any, parent: str, formation_count: int, units: _Names, memories: _Names
) -> tuple[ProposeRequest | None, str, list[str]]:
    """案1つを変更案にする。戻り値は（変更案、案の名前、誤り）。"""
    try:
        plan = AnsweredPlan.model_validate(raw)
    except ValidationError as error:
        label = raw.get("label") if isinstance(raw, dict) else None
        return None, label if isinstance(label, str) else "（名前なし）", _shape_problems(error)
    if len(plan.formations) != formation_count:
        return (
            None,
            plan.label,
            [f"編成の数が違う（親は{formation_count}、この案は{len(plan.formations)}）"],
        )
    problems: list[str] = []
    formations = []
    for number, written in enumerate(plan.formations, start=1):
        try:
            formations.append(_formation(number, written, units, memories))
        except _AnswerError as error:
            problems.extend(f"編成{number}: {problem}" for problem in error.problems)
    if problems:
        return None, plan.label, problems
    request = ProposeRequest(
        parent=parent, label=plan.label, note=plan.reason, formations=formations
    )
    return request, plan.label, []


def _shape_problems(error: ValidationError) -> list[str]:
    return [
        f"{'.'.join(map(str, found['loc'])) or '案'}: {found['msg']}" for found in error.errors()
    ]


class _AnswerError(Exception):
    def __init__(self, problems: list[str]) -> None:
        super().__init__(*problems)
        self.problems = problems


def _formation(
    number: int, written: AnsweredFormation, units: _Names, memories: _Names
) -> NumberedFormation:
    problems: list[str] = []
    members = []
    for member in written.units:
        uid = units.find(member.unit, problems)
        position = _POSITIONS.get(_normalized(member.position))
        if position is None:
            problems.append(
                f"配置「{member.position}」は読めない"
                f"（{'・'.join(POSITION_NAMES.values())} のどれか）"
            )
        if uid is not None and position is not None:
            members.append(CandidateUnit(unitDefinitionId=uid, position=position))
    chosen = [memories.find(memory, problems) for memory in written.memories]
    if problems:
        raise _AnswerError(problems)
    try:
        return NumberedFormation(
            formationNumber=number,
            units=members,
            memoryDefinitionIds=[mid for mid in chosen if mid is not None],
        )
    except ValidationError as error:
        raise _AnswerError(_shape_problems(error)) from error


class _Names:
    """返答に書かれた名前かIDから、Catalog のIDを引く。"""

    def __init__(self, kind: str, entries: Sequence[Entry]) -> None:
        self._kind = kind
        self._entries = {definition_id(entry): entry for entry in entries}
        self._ids: dict[str, list[str]] = {}
        for found, entry in self._entries.items():
            self._ids.setdefault(_normalized(found), []).append(found)
            self._ids.setdefault(_normalized(entry.display_name), []).append(found)

    def find(self, written: str, problems: list[str]) -> str | None:
        """見つからなければ `problems` に理由を足す。"""
        whole = _normalized(written)
        if not whole:
            problems.append(f"{self._kind}の名前が空")
            return None
        found = self._ids.get(whole)
        parts = _WITH_PARENTHESES.match(whole)
        if found is None and parts is not None:
            sides = [self._ids.get(part) for part in (parts["outer"], parts["inner"])]
            if None not in sides:
                # 同じ表示名が複数あっても、IDの側で1つに決まる。
                found = [uid for uid in sides[0] or [] if uid in (sides[1] or [])]
                if not found:
                    problems.append(f"「{written}」は名前とIDが別の{self._kind}を指している")
                    return None
        if found is None:
            problems.append(f"「{written}」という{self._kind}は無い{self._suggestions(whole)}")
            return None
        if len(found) > 1:
            names = "、".join(found)
            problems.append(f"「{written}」は1つに決まらない（{names}）。IDで書く")
            return None
        return found[0]

    def _suggestions(self, whole: str) -> str:
        """文字の重なりが多い順。似たものが無ければ空。"""
        scores = {
            uid: max(_likeness(whole, _normalized(text)) for text in (uid, entry.display_name))
            for uid, entry in self._entries.items()
        }
        near = [
            uid
            for uid, score in sorted(scores.items(), key=lambda item: (-item[1], item[0]))
            if score >= 0.5
        ]
        if not near:
            return ""
        names = "、".join(named(self._entries[uid]) for uid in near[:_MAX_SUGGESTIONS])
        return f"（近い名前: {names}）"


def _likeness(first: str, second: str) -> float:
    """短い方の名前が、もう一方にどれだけ含まれるか。

    衣装名を省いた書き方が多いので、長さの差は減点しない。
    """
    matcher = SequenceMatcher(None, first, second, autojunk=False)
    return sum(block.size for block in matcher.get_matching_blocks()) / min(len(first), len(second))


def _normalized(text: str) -> str:
    """全角と半角・大文字と小文字・空白の違いを除く。"""
    return "".join(unicodedata.normalize("NFKC", text).casefold().split())
