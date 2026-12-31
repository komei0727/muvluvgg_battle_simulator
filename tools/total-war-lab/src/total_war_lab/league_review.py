"""対戦の結果を根拠にした、知識の項目ごとの検証と更新案。

何が当たっていて何が外れていたかは、試合を読んだAIが書く。ここは、項目が本当にあるか・根拠の対戦が
本当にあったかを確かめ、勝率を採点の結果から写す。知識や作戦のファイルは書き換えない。
"""

from __future__ import annotations

import json
from collections.abc import Iterable, Mapping, Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

from pydantic import Field, ValidationError, field_validator, model_validator

from mlgg_lab_common.inputs.yaml_io import load_yaml_mapping
from mlgg_lab_common.interactive.report_parts import markdown_table
from mlgg_lab_common.models import ConfigError, Spec

from .knowledge_items import Item, compact, items_of, sections_of
from .league_report import Results
from .league_scoring import Scores
from .league_store import guide_files
from .search_opponent_tables import percent

# 参加者の手引きごとに `<参加者>.json`（記録）と `<参加者>.md`（利用者に見せる更新案）を置く。
REVIEWS = "reviews"
# これより短い引用は、別の項目にも偶然当てはまる。
_SHORTEST_QUOTE = 4
_VERDICTS = {"SUPPORTED": "当たった", "CONTRADICTED": "外れた", "UNCLEAR": "分からない"}
_KINDS = {"ADD": "足す", "REVISE": "直す", "REMOVE": "消す"}
_RESULTS = {"WIN": "勝ち越し", "LOSE": "負け越し", "EVEN": "五分"}


class Evidence(Spec):
    """根拠にする対戦1組。勝率は `participant` から見たもの。"""

    round: str = Field(min_length=1)
    participant: str = Field(min_length=1)
    opponent: str = Field(min_length=1)


class _Finding(Spec):
    # 手引きの中のファイル（`knowledge.md`・`strategies/<名前>.md`）。
    source: str = Field(min_length=1)
    reason: str = Field(min_length=1)
    evidence: list[Evidence] = Field(min_length=1)


def _check_quote(quote: str | None) -> str | None:
    if quote is not None and len(compact(quote)) < _SHORTEST_QUOTE:
        raise ValueError(f"quote は、空白を除いて{_SHORTEST_QUOTE}つ以上の文字で書く")
    return quote


class Check(_Finding):
    """知識の項目1つが、この対戦で当たっていたか。"""

    # 項目の文の一部。1つの項目に決まる長さで書く。
    quote: str
    verdict: Literal["SUPPORTED", "CONTRADICTED", "UNCLEAR"]

    _quote = field_validator("quote")(_check_quote)


class Proposal(_Finding):
    """知識の更新案。"""

    kind: Literal["ADD", "REVISE", "REMOVE"]
    # 直すか消す項目の、文の一部。
    quote: str | None = None
    # 足す場所の見出し。
    section: str | None = Field(default=None, min_length=1)
    # 新しい文。Markdown のまま書く。
    text: str | None = Field(default=None, min_length=1)

    _quote = field_validator("quote")(_check_quote)

    @model_validator(mode="after")
    def check_fields(self) -> Proposal:
        needed = {"ADD": {"section", "text"}, "REVISE": {"quote", "text"}, "REMOVE": {"quote"}}
        for name in ("quote", "section", "text"):
            written = getattr(self, name) is not None
            if written and name not in needed[self.kind]:
                raise ValueError(f"{self.kind} の案に {name} は書けない")
            if not written and name in needed[self.kind]:
                raise ValueError(f"{self.kind} の案には {name} も書く")
        return self


class LeagueReview(Spec):
    # どの参加者の手引きについて書くか。
    guide: str = Field(min_length=1)
    checks: list[Check] = Field(default_factory=list)
    proposals: list[Proposal] = Field(default_factory=list)

    @model_validator(mode="after")
    def check_empty(self) -> LeagueReview:
        if not self.checks and not self.proposals:
            raise ValueError("checks か proposals を書く")
        return self


def load_review(path: Path) -> LeagueReview:
    try:
        return LeagueReview.model_validate(load_yaml_mapping(path))
    except ValidationError as error:
        raise ConfigError(f"{path}: {error}") from error


class GuideFiles:
    def __init__(self, directory: Path) -> None:
        self._texts = {
            file.relative_to(directory).as_posix(): file.read_text(encoding="utf-8")
            for file in guide_files(directory)
        }

    def items(self) -> list[tuple[str, Item]]:
        return [(source, item) for source, text in self._texts.items() for item in items_of(text)]

    def find(self, source: str, quote: str) -> Item:
        found = [item for item in items_of(self._text(source)) if compact(quote) in item.key]
        if len(found) != 1:
            where = "に無い" if not found else f"の{len(found)}つの項目にある。もっと長く書く"
            raise ConfigError(f"「{quote}」は {source} {where}")
        return found[0]

    def section(self, source: str, name: str) -> str:
        if name not in sections_of(self._text(source)):
            raise ConfigError(f"{source} に見出し「{name}」が無い")
        return name

    def _text(self, source: str) -> str:
        if source not in self._texts:
            raise ConfigError(f"手引きに {source} が無い（{'・'.join(self._texts)}）")
        return self._texts[source]


def review_document(scores: Scores, review: LeagueReview) -> dict[str, Any]:
    league, record = scores.league, scores.league.record
    seat, directory = league.seat(review.guide), league.guide(review.guide)
    if directory is None:
        raise ConfigError(f"{review.guide} は手引きなしで立案したので、確かめる知識が無い")
    guide, results = GuideFiles(directory), Results(scores)
    checks, seen = [], set()
    for check in review.checks:
        item = guide.find(check.source, check.quote)
        if (check.source, item.key) in seen:
            raise ConfigError(f"checks に同じ項目が2回ある: {item.text}")
        seen.add((check.source, item.key))
        checks.append(
            {
                "source": check.source,
                "section": item.section,
                "item": item.text,
                "verdict": check.verdict,
                "reason": check.reason,
                "evidence": _evidence(scores, results, check.evidence),
            }
        )
    proposals = []
    for proposal in review.proposals:
        found = None if proposal.quote is None else guide.find(proposal.source, proposal.quote)
        section = (
            guide.section(proposal.source, proposal.section or "")
            if found is None
            else found.section
        )
        proposals.append(
            {
                "kind": proposal.kind,
                "source": proposal.source,
                "section": section,
                "item": None if found is None else found.text,
                "text": proposal.text,
                "reason": proposal.reason,
                "evidence": _evidence(scores, results, proposal.evidence),
            }
        )
    return {
        "schemaVersion": 1,
        "league": record.id,
        "reviewedAt": datetime.now(UTC).isoformat(timespec="seconds"),
        "guide": seat.id,
        "guideDigest": seat.guide_digest,
        "version": {
            "catalogRevision": scores.version.catalog_revision,
            "engineRevision": scores.version.engine_revision,
        },
        "runs": record.runs,
        "checks": checks,
        "proposals": proposals,
        "warnings": [
            f"{'検証' if group is checks else '更新案'}「{found['item'] or found['text']}」の"
            "根拠は、どれも五分で、勝敗が決まっていない"
            for group in (checks, proposals)
            for found in group
            if all(evidence["result"] == "EVEN" for evidence in found["evidence"])
        ],
    }


def _evidence(
    scores: Scores, results: Results, written: Iterable[Evidence]
) -> list[dict[str, Any]]:
    found = []
    for evidence in written:
        # 名前の誤りを、どれが誤りか分かる文で断る。
        for name in (evidence.participant, evidence.opponent):
            scores.league.seat(name)
        scores.league.round(evidence.round)
        if evidence.participant == evidence.opponent:
            raise ConfigError(f"根拠の対戦の両者が同じ: {evidence.participant}")
        pair = results.pair(evidence.round, evidence.participant, evidence.opponent)
        found.append(evidence.model_dump() | pair)
    return found


def write_review(directory: Path, document: Mapping[str, Any]) -> Path:
    """書いた更新案の場所。同じ参加者の前の記録は置き換え、ほかの参加者の記録は残す。"""
    reviews = directory / REVIEWS
    reviews.mkdir(exist_ok=True)
    body = json.dumps(document, ensure_ascii=False, indent=2)
    (reviews / f"{document['guide']}.json").write_text(body + "\n", encoding="utf-8")
    path = reviews / f"{document['guide']}.md"
    path.write_text(_render(document), encoding="utf-8")
    return path


def _render(document: Mapping[str, Any]) -> str:
    version = document["version"]
    parts = [
        f"# {document['league']} から分かったこと",
        "**更新案は、利用者が承認するまで知識や作戦のファイルへ反映しない。**",
        f"- 手引き: {document['guide']}（{document['guideDigest']}）\n"
        f"- 条件: Catalog {version['catalogRevision']}・エンジン {version['engineRevision']}・"
        f"対戦1組・陣営1つあたり {document['runs']} 試行\n"
        f"- 書いた日時: {document['reviewedAt']}",
    ]
    if document["proposals"]:
        parts.append("## 更新案")
    for number, found in enumerate(document["proposals"], start=1):
        parts.append(
            f"### {number}. {_KINDS[found['kind']]}: {found['source']}「{found['section']}」"
        )
        if found["item"] is not None:
            parts.append(f"今の文:\n\n> {found['item']}")
        if found["text"] is not None:
            parts.append(f"新しい文:\n\n{_quoted(found['text'])}")
        parts.extend([f"理由: {found['reason']}", _evidence_table(found["evidence"])])
    if document["checks"]:
        parts.append("## 項目ごとの検証")
    for found in document["checks"]:
        parts.append(f"### {_VERDICTS[found['verdict']]}: {found['source']}「{found['section']}」")
        parts.extend(
            [f"> {found['item']}", f"理由: {found['reason']}", _evidence_table(found["evidence"])]
        )
    if document["warnings"]:
        parts.append("## 注意\n\n" + "\n".join(f"- {line}" for line in document["warnings"]))
    return "\n\n".join(parts) + "\n"


def _quoted(text: str) -> str:
    return "\n".join(f"> {line}".rstrip() for line in text.strip().splitlines())


def _evidence_table(evidence: Sequence[Mapping[str, Any]]) -> str:
    rows = []
    for found in evidence:
        low, high = found["winRate"]["confidenceInterval95"]
        rows.append(
            [
                found["round"],
                found["participant"],
                found["opponent"],
                percent(found["winRate"]["value"]),
                f"{percent(low)}〜{percent(high)}",
                _RESULTS[found["result"]],
                percent(found["firstBoutWinRate"]["value"]),
            ]
        )
    header = ("回", "参加者", "相手", "勝率", "95%区間", "結果", "初戦に勝った率")
    return markdown_table(header, rows, numeric=(3, 4, 6))


def history(leagues_dir: Path, guide: Path | None) -> dict[str, Any]:
    """全部の対戦の検証を、項目ごとに集める。外れた数の多い順。

    `guide` を渡すと、その手引きに今もある項目かどうかと、まだ確かめていない項目も返す。
    """
    if not leagues_dir.is_dir():
        raise ConfigError(f"対戦のディレクトリが無い: {leagues_dir}")
    grouped: dict[tuple[str, str], list[dict[str, Any]]] = {}
    for path in sorted(leagues_dir.glob(f"*/{REVIEWS}/*.json")):
        document = _read_review(path)
        for check in document["checks"]:
            entry = check | {
                "league": document["league"],
                "guide": document["guide"],
                "reviewedAt": document["reviewedAt"],
                "version": document["version"],
            }
            grouped.setdefault((check["source"], compact(check["item"])), []).append(entry)
    current = None
    if guide is not None:
        if missing := [file for file in guide_files(guide)[:1] if not file.is_file()]:
            raise ConfigError(f"手引きの {missing[0]} が無い")
        current = {(source, item.key): item for source, item in GuideFiles(guide).items()}
    items = []
    for key, checks in grouped.items():
        verdicts = [check["verdict"] for check in checks]
        checks.sort(key=lambda check: check["reviewedAt"])
        items.append(
            {
                "source": key[0],
                "section": checks[-1]["section"],
                "item": checks[-1]["item"],
                "contradicted": verdicts.count("CONTRADICTED"),
                "supported": verdicts.count("SUPPORTED"),
                "unclear": verdicts.count("UNCLEAR"),
                "current": None if current is None else key in current,
                "checks": checks,
            }
        )
    items.sort(key=lambda row: (row["supported"] - row["contradicted"], row["source"], row["item"]))
    return {
        "items": items,
        "unchecked": None
        if current is None
        else [
            {"source": source, "section": item.section, "item": item.text}
            for (source, key), item in current.items()
            if (source, key) not in grouped
        ],
    }


def _read_review(path: Path) -> dict[str, Any]:
    try:
        found = json.loads(path.read_text(encoding="utf-8"))
        if found["schemaVersion"] != 1:
            raise ValueError(f"未対応の schemaVersion={found['schemaVersion']!r}")
        return found
    except (ValueError, KeyError, TypeError) as error:
        raise ConfigError(f"{path}: 検証の記録として読めない: {error}") from error
