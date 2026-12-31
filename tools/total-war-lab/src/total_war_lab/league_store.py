"""対戦の置き場所。参加者ごとの探索を作り、案の提出を受け付ける。

探索の条件は、割り当てた仮想アカウント（所持・育成と起点）のほかは全員で同じにする。

    <leaguesDir>/<id>/
      league.json                       # 確定した条件
      guides/<参加者>/                  # 始めたときの知識と作戦の写し
      searches/<回>/<参加者>/           # その回の立案に使う探索
      submissions/<回>/<参加者>.json    # 提出された案
      scoring/0001/                     # 採点の評価実行

全員が提出するまでは、案の中身をどのコマンドも出さない。
"""

from __future__ import annotations

import hashlib
import json
import shutil
import tempfile
from collections.abc import Iterator, Mapping
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

from pydantic import Field, ValidationError

from mlgg_lab_common.evaluation.identity import canonical_json
from mlgg_lab_common.experiments.layout import create_search, open_search
from mlgg_lab_common.experiments.search_store import SqliteSearchStore
from mlgg_lab_common.inputs.catalog import Catalog
from mlgg_lab_common.interactive.execute import status_payload
from mlgg_lab_common.interactive.labels import ensure_start_labels, resolve_candidates
from mlgg_lab_common.interactive.rounds import interactive_method, saved_candidates
from mlgg_lab_common.interactive.settings import config_path
from mlgg_lab_common.models import ConfigError, FormationSpec, Spec
from mlgg_lab_common.search.candidate import CombinedCandidate, materialize
from mlgg_lab_common.search.problem import SearchProblem, dump_problem

from .account_files import SavedAccount
from .league_accounts import assigned_accounts, own_side
from .league_config import LeagueConfig, LeagueRound, Participant
from .search_config import load_search_config, plan_search_config
from .search_profile import TOTAL_WAR_PROFILE

LEAGUE = "league.json"
KNOWLEDGE = "knowledge.md"
STRATEGIES = "strategies"


class LeagueSeat(Participant):
    # 写した知識と作戦の中身の識別子。手引きなしなら None。
    guide_digest: str | None = Field(default=None, alias="guideDigest")


class LeagueAccount(Spec):
    """割り当てた仮想アカウント。中身は、作った探索の条件に写してある。"""

    id: str
    digest: str
    problem_digest: str = Field(alias="problemDigest")


class LeagueRoundRecord(Spec):
    id: str
    search: str
    # アカウントを割り当てていない参加者の探索の条件。全員に割り当てたら None。
    problem_digest: str | None = Field(default=None, alias="problemDigest")
    # 参加者ごとのアカウント。割り当てていない参加者は入らない。
    accounts: dict[str, LeagueAccount] = Field(default_factory=dict)
    # 参加者1人が立案に使ってよい戦闘の数。
    budget: int
    # 立案に見せた、予想する相手。
    opponents: list[str]


class LeagueRecord(Spec):
    schema_version: Literal[1] = Field(default=1, alias="schemaVersion")
    id: str
    created_at: str = Field(alias="createdAt")
    catalog_revision: str = Field(alias="catalogRevision")
    participants: list[LeagueSeat]
    rounds: list[LeagueRoundRecord]
    runs: int


class PlanningVersion(Spec):
    catalog_revision: str = Field(alias="catalogRevision")
    engine_revision: str = Field(alias="engineRevision")


class Submission(Spec):
    schema_version: Literal[1] = Field(default=1, alias="schemaVersion")
    round: str
    participant: str
    candidate_id: str = Field(alias="candidateId")
    submitted_at: str = Field(alias="submittedAt")
    # 提出したときまでに、立案で送った戦闘の数。
    submitted_battles: int = Field(alias="submittedBattles")
    # 立案の戦闘を行った版。
    versions: list[PlanningVersion]
    # 案のねらい。採点の後で、頼った知識が当たっていたかを確かめるのに使う。
    reason: str | None = None
    # 出撃順。育成まで入れた形。
    formations: list[FormationSpec]


def create_league(path: Path, config: LeagueConfig, catalog: Catalog) -> League:
    """設定の誤りは、何も作る前に全部見つける。`path` は設定のファイル。"""
    base = path.resolve().parent
    directory = config_path(base, config.output.leagues_dir) / config.id
    if directory.exists():
        raise ConfigError(f"{directory}: 同じ id の対戦が既にある")
    guides = {seat.id: _guide_of(base, seat) for seat in config.participants}
    accounts = assigned_accounts(base, config)
    problems = _problems(base, config, catalog, accounts)
    directory.parent.mkdir(parents=True, exist_ok=True)
    # 途中で止まっても、作りかけを対戦として開けないようにする。
    building = Path(tempfile.mkdtemp(prefix=f".{config.id}-", dir=directory.parent))
    try:
        seats = [
            LeagueSeat(
                **seat.model_dump(by_alias=True),
                guideDigest=_copy_guide(guides[seat.id], building / "guides" / seat.id),
            )
            for seat in config.participants
        ]
        for found in config.rounds:
            for seat in seats:
                problem = problems[found.id, seat.id]
                _, store = create_search(
                    building / "searches" / found.id,
                    problem,
                    TOTAL_WAR_PROFILE.adapter(problem),
                    search_id=seat.id,
                )
                with store:
                    ensure_start_labels(store)
        record = LeagueRecord(
            id=config.id,
            createdAt=_now(),
            catalogRevision=catalog.catalog_revision,
            participants=seats,
            rounds=[
                _round_record(
                    found,
                    {seat.id: problems[found.id, seat.id] for seat in seats},
                    {s.id: accounts[found.id, s.id] for s in seats if (found.id, s.id) in accounts},
                )
                for found in config.rounds
            ],
            runs=config.scoring.runs,
        )
        _write(building / LEAGUE, record)
        building.rename(directory)
    except BaseException:
        shutil.rmtree(building, ignore_errors=True)
        raise
    return League(directory)


def _round_record(
    found: LeagueRound,
    problems: Mapping[str, SearchProblem],
    accounts: Mapping[str, SavedAccount],
) -> LeagueRoundRecord:
    # 予算と相手は、アカウントによらず同じ。
    shared = next(iter(problems.values()))
    return LeagueRoundRecord(
        id=found.id,
        search=found.search,
        problemDigest=next(
            (_digest(problem) for name, problem in problems.items() if name not in accounts), None
        ),
        accounts={
            name: LeagueAccount(
                id=account.id, digest=account.digest, problemDigest=_digest(problems[name])
            )
            for name, account in accounts.items()
        },
        budget=shared.execution.budget.max_submitted_runs,
        opponents=list(dict.fromkeys(m.opponent_id for m in shared.matchups or ())),
    )


def _guide_of(base: Path, seat: Participant) -> Path | None:
    if seat.guide is None:
        return None
    guide = config_path(base, seat.guide)
    if not (guide / KNOWLEDGE).is_file():
        raise ConfigError(f"{seat.id}: 手引き {guide} に {KNOWLEDGE} が無い")
    if seat.strategy is not None and not (guide / STRATEGIES / f"{seat.strategy}.md").is_file():
        names = sorted(found.stem for found in (guide / STRATEGIES).glob("*.md"))
        raise ConfigError(
            f"{seat.id}: 手引き {guide} に作戦 {seat.strategy} が無い（{'・'.join(names)}）"
        )
    return guide


def _copy_guide(guide: Path | None, target: Path) -> str | None:
    """知識と作戦だけを写す。ほかの手順書は、対戦の結果に関わらず同じものを使う。"""
    if guide is None:
        return None
    digest = hashlib.sha256()
    for file in guide_files(guide):
        name = file.relative_to(guide)
        content = file.read_bytes()
        digest.update(f"{name.as_posix()}\0{len(content)}\0".encode() + content)
        (target / name).parent.mkdir(parents=True, exist_ok=True)
        (target / name).write_bytes(content)
    return digest.hexdigest()[:12]


def guide_files(guide: Path) -> list[Path]:
    return [guide / KNOWLEDGE, *sorted((guide / STRATEGIES).glob("*.md"))]


def _problems(
    base: Path,
    config: LeagueConfig,
    catalog: Catalog,
    accounts: Mapping[tuple[str, str], SavedAccount],
) -> dict[tuple[str, str], SearchProblem]:
    """（回, 参加者）ごとの条件。同じ回の同じアカウントは、同じものになる。"""
    method = interactive_method(TOTAL_WAR_PROFILE).binding()
    planned: dict[tuple[str, str | None], SearchProblem] = {}
    found: dict[tuple[str, str], SearchProblem] = {}
    for item in config.rounds:
        path = config_path(base, item.search)
        for seat in config.participants:
            account = accounts.get((item.id, seat.id))
            key = item.id, None if account is None else account.id
            if key not in planned:
                own = None
                if account is not None:
                    own = own_side(account, catalog, load_search_config(path).space)
                plan = plan_search_config(path, method=method, catalog=catalog, own_side=own)
                planned[key] = _with_round_seeds(plan.problem, f"{config.id}/{item.id}")
            found[item.id, seat.id] = planned[key]
    apis = {canonical_json(p.execution.api.model_dump(mode="json")) for p in found.values()}
    if len(apis) > 1:
        raise ConfigError("rounds: 探索の設定の execution.api が、回によって違う。採点にも使う")
    return found


def _with_round_seeds(problem: SearchProblem, name: str) -> SearchProblem:
    """同じ設定を何回使っても、立案に使う乱数が回ごとに変わるようにする。"""
    settings = problem.method.settings
    trials = settings["trials"]
    execution = problem.execution
    return problem.model_copy(
        update={
            "execution": execution.model_copy(
                update={
                    "candidate_seed": f"{execution.candidate_seed}/{name}",
                    "battle_seed": f"{execution.battle_seed}/{name}",
                }
            ),
            "method": problem.method.model_copy(
                update={
                    "settings": settings
                    | {
                        "trials": trials
                        | {"confirmationSeed": f"{trials['confirmationSeed']}/{name}"}
                    }
                }
            ),
        }
    )


class League:
    def __init__(self, directory: Path) -> None:
        self.directory = directory.resolve()
        try:
            text = (self.directory / LEAGUE).read_text(encoding="utf-8")
            self.record = LeagueRecord.model_validate(json.loads(text))
        except FileNotFoundError as error:
            raise ConfigError(f"{directory}: 対戦のディレクトリではない") from error
        except (ValueError, ValidationError) as error:
            raise ConfigError(f"{directory}: 対戦として読めない: {error}") from error

    @property
    def scoring_dir(self) -> Path:
        return self.directory / "scoring"

    def seat(self, participant: str) -> LeagueSeat:
        return _named("参加者", self.record.participants, participant)

    def round(self, round_id: str) -> LeagueRoundRecord:
        return _named("回", self.record.rounds, round_id)

    def guide(self, participant: str) -> Path | None:
        seat = self.seat(participant)
        return None if seat.guide is None else self.directory / "guides" / seat.id

    def search_dir(self, round_id: str, participant: str) -> Path:
        return self.directory / "searches" / round_id / participant

    def account(self, round_id: str, participant: str) -> LeagueAccount | None:
        return self.round(round_id).accounts.get(self.seat(participant).id)

    def problem(self, round_id: str, participant: str | None = None) -> SearchProblem:
        """その回の、その参加者の条件。所持・育成と起点のほかは、どの参加者でも同じ。"""
        name = participant or self.record.participants[0].id
        with open_search(self.search_dir(round_id, name), snapshot=True) as store:
            return self._checked(round_id, name, store)

    def _checked(self, round_id: str, participant: str, store: SqliteSearchStore) -> SearchProblem:
        problem = store.load_problem()
        account = self.account(round_id, participant)
        expected = self.round(round_id).problem_digest
        if _digest(problem) != (expected if account is None else account.problem_digest):
            raise ConfigError(
                f"{store.directory}: この対戦が作った探索と条件が違う。"
                "league init が作った探索で立案する"
            )
        return problem

    def submit(
        self,
        round_id: str,
        participant: str,
        candidate: str,
        *,
        reason: str | None,
        replace: bool,
    ) -> Submission:
        found, seat = self.round(round_id), self.seat(participant)
        if self.scoring_dir.exists():
            raise ConfigError("採点を始めた対戦には提出できない")
        path = self._submission_path(found.id, seat.id)
        if path.exists() and not replace:
            raise ConfigError(f"{found.id}/{seat.id} は提出済み。差し替えるなら --replace を付ける")
        with open_search(self.search_dir(found.id, seat.id)) as store:
            problem = self._checked(found.id, seat.id, store)
            [candidate_id] = resolve_candidates(store, [candidate])
            chosen = saved_candidates(store)[candidate_id]
            assert isinstance(chosen, CombinedCandidate)
            submission = Submission(
                round=found.id,
                participant=seat.id,
                candidateId=candidate_id,
                submittedAt=_now(),
                submittedBattles=status_payload(store)["budget"]["submitted"],
                versions=_versions(store),
                reason=reason,
                formations=materialize(problem, chosen),
            )
        path.parent.mkdir(parents=True, exist_ok=True)
        _write(path, submission)
        return submission

    def submissions(self) -> dict[tuple[str, str], Submission]:
        """（回, 参加者）ごとの提出。"""
        found = {}
        for key in self._entries():
            path = self._submission_path(*key)
            if not path.exists():
                continue
            try:
                text = path.read_text(encoding="utf-8")
                found[key] = Submission.model_validate(json.loads(text))
            except (ValueError, ValidationError) as error:
                raise ConfigError(f"{path}: 提出として読めない: {error}") from error
        return found

    def waiting(self) -> list[str]:
        """まだ提出の無い、回と参加者。"""
        done = self.submissions()
        return ["/".join(key) for key in self._entries() if key not in done]

    def status(self) -> dict[str, Any]:
        done = self.submissions()
        rounds = []
        for found in self.record.rounds:
            participants = []
            accounts = found.accounts
            for seat in self.record.participants:
                directory = self.search_dir(found.id, seat.id)
                with open_search(directory, snapshot=True) as store:
                    submitted = status_payload(store)["budget"]["submitted"]
                guide = self.guide(seat.id)
                strategy = None
                if guide is not None and seat.strategy is not None:
                    strategy = str(guide / STRATEGIES / f"{seat.strategy}.md")
                participants.append(
                    {
                        "id": seat.id,
                        "account": None if seat.id not in accounts else accounts[seat.id].id,
                        "searchDir": str(directory),
                        "knowledge": None if guide is None else str(guide / KNOWLEDGE),
                        "strategy": strategy,
                        "submittedBattles": submitted,
                        "budget": found.budget,
                        "submitted": (found.id, seat.id) in done,
                    }
                )
            rounds.append(
                {
                    "id": found.id,
                    # 育成を仮定した相手など、条件を読むときの注意。
                    "warnings": self._warnings(found.id),
                    "participants": participants,
                }
            )
        return {
            "id": self.record.id,
            "leagueDir": str(self.directory),
            "waiting": self.waiting(),
            "scoringStarted": self.scoring_dir.exists(),
            "rounds": rounds,
        }

    def _warnings(self, round_id: str) -> list[str]:
        """条件についての注意。全員に当てはまらないものには、当てはまる参加者を添える。"""
        names = [seat.id for seat in self.record.participants]
        about: dict[str, list[str]] = {}
        for name in names:
            for warning in dict.fromkeys(self.problem(round_id, name).provenance.warnings):
                about.setdefault(warning, []).append(name)
        return [
            warning if found == names else f"{'・'.join(found)}: {warning}"
            for warning, found in about.items()
        ]

    def _entries(self) -> Iterator[tuple[str, str]]:
        for found in self.record.rounds:
            for seat in self.record.participants:
                yield found.id, seat.id

    def _submission_path(self, round_id: str, participant: str) -> Path:
        return self.directory / "submissions" / round_id / f"{participant}.json"


def _named[T: (LeagueSeat, LeagueRoundRecord)](what: str, items: list[T], name: str) -> T:
    for item in items:
        if item.id == name:
            return item
    raise ConfigError(f"{what} {name} は、この対戦に無い（{'・'.join(i.id for i in items)}）")


def _versions(store: SqliteSearchStore) -> list[PlanningVersion]:
    found = {}
    for round_ in store.rounds():
        with store.open_evaluation(round_.evaluation_id) as repository:
            version = repository.environment()
        if version is not None:
            key = version.catalog_revision, version.engine_revision
            found[key] = PlanningVersion(catalogRevision=key[0], engineRevision=key[1])
    return list(found.values())


def _digest(problem: SearchProblem) -> str:
    return hashlib.sha256(canonical_json(dump_problem(problem)).encode()).hexdigest()


def _write(path: Path, document: Spec) -> None:
    # 省いた項目と空のギア・学園レベルは意味が違うので、None だけを落とす。
    body = document.model_dump(mode="json", by_alias=True, exclude_none=True)
    path.write_text(json.dumps(body, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")
