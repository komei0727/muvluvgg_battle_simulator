"""探索の履歴・チェックポイントのSQLite保存。

    <searches-dir>/<search-id>/
      search.sqlite3              # 探索問題・候補と由来・ラベル・要求と評価実行の対応・推定・状態
      search.sqlite3.lock         # 実行中だけ保持する排他ロック
      evaluations/<evaluation-id>/  # 段階2の評価実行（ラウンドごとに1つ。生の対戦結果の正本）

生の対戦結果は段階2の評価実行DBにだけあり、ここへは複製しない。ここが持つのは「どの候補の
どの要求が、どの評価実行のどのケース・試行番号か」という対応と、閉じたラウンドの完了・
未完了の番号、手法の推定・状態である。

書き込みは1つの論理的な区切り（ステップの確定・ラウンドを閉じる）ごとに1トランザクションで
行い、手法の状態もその中で保存する。どこで止まっても「直前の区切りまで」が残る。
"""

from __future__ import annotations

import fcntl
import json
import os
import re
import sqlite3
from collections.abc import Iterator, Sequence
from contextlib import closing, contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from types import TracebackType
from typing import Any, Self

from ..search.candidate import Origin, SearchCandidate, dump_candidate, load_candidate
from ..search.problem import Matchup, SearchProblem, dump_problem, load_problem
from ..storage.layout import open_evaluation
from ..storage.sqlite import SqliteEvaluationRepository

# "MLGS"（MuvLuv GG Search）。評価実行DB（"MLGE"）と取り違えない。
APPLICATION_ID = 0x4D4C4753
SEARCH_STORAGE_VERSION = 5
DB_FILE = "search.sqlite3"
EVALUATIONS_DIR = "evaluations"

_SCHEMA = """
CREATE TABLE search (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  search_id TEXT NOT NULL,
  format TEXT NOT NULL,
  problem_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE candidates (
  candidate_id TEXT PRIMARY KEY,
  candidate_json TEXT NOT NULL,
  first_step INTEGER NOT NULL
);
CREATE TABLE proposals (
  proposal_number INTEGER PRIMARY KEY,
  step INTEGER NOT NULL,
  candidate_id TEXT NOT NULL,
  candidate_json TEXT NOT NULL,
  origin_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ACCEPTED', 'REJECTED')),
  problems_json TEXT NOT NULL
);
CREATE TABLE rounds (
  round_number INTEGER PRIMARY KEY,
  step INTEGER NOT NULL,
  evaluation_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('OPEN', 'CLOSED')),
  evaluation_stop_reason TEXT,
  submitted_runs INTEGER,
  closed_at TEXT,
  seed TEXT,
  submission_id TEXT,
  submission_digest TEXT
);
CREATE UNIQUE INDEX rounds_submission_id ON rounds (submission_id);
CREATE TABLE round_requests (
  round_number INTEGER NOT NULL REFERENCES rounds(round_number),
  request_number INTEGER NOT NULL,
  candidate_id TEXT NOT NULL REFERENCES candidates(candidate_id),
  case_id TEXT NOT NULL,
  tag TEXT,
  run_indices_json TEXT NOT NULL,
  completed_json TEXT,
  incomplete_json TEXT,
  opponent_id TEXT,
  side TEXT,
  PRIMARY KEY (round_number, request_number),
  UNIQUE (round_number, case_id)
);
CREATE TABLE estimates (
  round_number INTEGER NOT NULL REFERENCES rounds(round_number),
  candidate_id TEXT NOT NULL REFERENCES candidates(candidate_id),
  estimate_json TEXT NOT NULL,
  PRIMARY KEY (round_number, candidate_id)
);
CREATE TABLE checkpoints (
  checkpoint_number INTEGER PRIMARY KEY,
  step INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  states_json TEXT NOT NULL
);
CREATE TABLE labels (
  label TEXT PRIMARY KEY,
  candidate_id TEXT NOT NULL REFERENCES candidates(candidate_id),
  created_at TEXT NOT NULL
);
CREATE TABLE round_decisions (
  submission_id TEXT PRIMARY KEY,
  submission_digest TEXT NOT NULL,
  decision_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE instructions (
  instruction_id TEXT PRIMARY KEY,
  instruction_digest TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE sessions (
  session_id INTEGER PRIMARY KEY,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  stop_reason TEXT,
  detail TEXT
);
"""


_LABELS_TABLE = """
CREATE TABLE labels (
  label TEXT PRIMARY KEY,
  candidate_id TEXT NOT NULL REFERENCES candidates(candidate_id),
  created_at TEXT NOT NULL
)
"""
_DECISIONS_TABLE = """
CREATE TABLE round_decisions (
  submission_id TEXT PRIMARY KEY,
  submission_digest TEXT NOT NULL,
  decision_json TEXT NOT NULL,
  created_at TEXT NOT NULL
)
"""
_INSTRUCTIONS_TABLE = """
CREATE TABLE instructions (
  instruction_id TEXT PRIMARY KEY,
  instruction_digest TEXT NOT NULL,
  created_at TEXT NOT NULL
)
"""
MAX_LABEL_LENGTH = 64
# 候補ID（`c-` + 16進）と取り違えないよう、`c-` で始まるラベルは付けない。
_CANDIDATE_ID_PREFIX = "c-"
_UNREADABLE = re.compile(r"[\x00-\x1f\x7f]")


class SearchStorageError(Exception):
    """探索のDBではない・知らない保存形式・保存内容が壊れている。"""


class SearchBusyError(Exception):
    """同じ探索を別の実行が実行している。"""


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds")


def _json(value: Any) -> str:
    # 状態・推定はJSONで保存して読み戻す。NaN等の非標準値は読み戻せない形なので保存しない。
    return json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False)


@dataclass(frozen=True)
class StoredProposal:
    step: int
    candidate_id: str
    candidate: SearchCandidate
    origin: Origin
    accepted: bool
    problems: tuple[str, ...]


@dataclass(frozen=True)
class StoredRequest:
    round_number: int
    request_number: int
    candidate_id: str
    case_id: str
    tag: str | None
    run_indices: tuple[int, ...]
    # ラウンドを閉じるまで `None`。
    completed: tuple[int, ...] | None
    incomplete: tuple[int, ...] | None
    # 相手が複数ある形式での、相手と自分の陣営。
    matchup: Matchup | None = None


@dataclass(frozen=True)
class StoredRound:
    round_number: int
    step: int
    evaluation_id: str
    status: str
    evaluation_stop_reason: str | None
    submitted_runs: int | None
    seed: str | None = None
    submission_id: str | None = None
    submission_digest: str | None = None


@dataclass(frozen=True)
class StoredCheckpoint:
    step: int
    states: dict[str, Any]


@dataclass(frozen=True)
class StoredSession:
    session_id: int
    started_at: str
    finished_at: str | None
    stop_reason: str | None
    detail: str | None


@dataclass(frozen=True)
class StoredDecision:
    """ラウンドの結果から手法が下した判断。中身（`decision`）は共通基盤が解釈しない。"""

    submission_id: str
    submission_digest: str
    decision: dict[str, Any]


@dataclass(frozen=True)
class NewRequest:
    request_number: int
    candidate_id: str
    case_id: str
    tag: str | None
    run_indices: tuple[int, ...]
    matchup: Matchup | None = None


@dataclass(frozen=True)
class ClosedRequest:
    request_number: int
    completed: tuple[int, ...]
    incomplete: tuple[int, ...]


class SqliteSearchStore:
    def __init__(
        self, path: Path, connection: sqlite3.Connection, *, snapshot: bool = False
    ) -> None:
        self.path = path
        self._db = connection
        self._snapshot = snapshot

    @property
    def directory(self) -> Path:
        return self.path.parent

    @property
    def evaluations_dir(self) -> Path:
        return self.directory / EVALUATIONS_DIR

    def open_evaluation(self, evaluation_id: str) -> SqliteEvaluationRepository:
        """ラウンドの評価実行を開く。写しとして開いた探索では、評価実行も写しで開く。"""
        return open_evaluation(self.evaluations_dir / evaluation_id, snapshot=self._snapshot)

    # -- 作成・オープン ---------------------------------------------------------

    @classmethod
    def create(
        cls,
        path: Path,
        search_id: str,
        problem: SearchProblem,
        starts: Sequence[tuple[str, SearchCandidate, Origin]],
    ) -> Self:
        path.parent.mkdir(parents=True, exist_ok=True)
        try:
            descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
        except FileExistsError as error:
            raise FileExistsError(f"{path}: 既にある探索のDBは作り直さない") from error
        os.close(descriptor)
        store = None
        try:
            store = cls(path, _connect(path))
            with store._transaction() as db:
                _execute_script(db, _SCHEMA)
                db.execute(f"PRAGMA application_id = {APPLICATION_ID}")
                db.execute(f"PRAGMA user_version = {SEARCH_STORAGE_VERSION}")
                db.execute(
                    "INSERT INTO search VALUES (1, ?, ?, ?, ?)",
                    (search_id, problem.format, _json(dump_problem(problem)), _now()),
                )
                for candidate_id, candidate, origin in starts:
                    store._insert_proposal(db, 0, candidate_id, candidate, origin, ())
        except BaseException:
            if store is not None:
                store.close()
            path.unlink(missing_ok=True)
            raise
        return store

    @classmethod
    def open(cls, path: Path) -> Self:
        if not path.is_file():
            raise FileNotFoundError(f"{path}: 探索のDBが無い")
        return cls._opened(path, _connect(path))

    @classmethod
    def open_snapshot(cls, path: Path) -> Self:
        """今の中身をメモリーへ写して開く。ファイルは読むだけで、以後の書き込みも残らない。

        `open` は古い保存形式を開いたときにファイルを更新する。探索を変えずに読むときに使う。
        """
        if not path.is_file():
            raise FileNotFoundError(f"{path}: 探索のDBが無い")
        connection = _connect(":memory:")
        try:
            with closing(sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True)) as source:
                source.backup(connection)
        except sqlite3.Error as error:
            connection.close()
            raise SearchStorageError(f"{path}: 探索のDBを読めない: {error}") from error
        return cls._opened(path, connection, snapshot=True)

    @classmethod
    def _opened(cls, path: Path, connection: sqlite3.Connection, *, snapshot: bool = False) -> Self:
        store = cls(path, connection, snapshot=snapshot)
        try:
            application_id = store._db.execute("PRAGMA application_id").fetchone()[0]
            version = store._db.execute("PRAGMA user_version").fetchone()[0]
            if application_id != APPLICATION_ID:
                raise SearchStorageError(f"{path}: 探索のDBではない")
            if version == 1:
                with store._transaction() as db:
                    version = db.execute("PRAGMA user_version").fetchone()[0]
                    if version == 1:
                        db.execute("ALTER TABLE rounds ADD COLUMN seed TEXT")
                        db.execute("ALTER TABLE rounds ADD COLUMN submission_id TEXT")
                        db.execute("ALTER TABLE rounds ADD COLUMN submission_digest TEXT")
                        db.execute(
                            "CREATE UNIQUE INDEX rounds_submission_id ON rounds (submission_id)"
                        )
                        db.execute("PRAGMA user_version = 2")
                        version = 2
            if version == 2:
                # ラベルは後から足した。既存の探索は開いたときに空の表を作る。
                with store._transaction() as db:
                    version = db.execute("PRAGMA user_version").fetchone()[0]
                    if version == 2:
                        db.execute(_LABELS_TABLE)
                        db.execute("PRAGMA user_version = 3")
                        version = 3
            if version == 3:
                with store._transaction() as db:
                    version = db.execute("PRAGMA user_version").fetchone()[0]
                    if version == 3:
                        db.execute(_DECISIONS_TABLE)
                        db.execute(_INSTRUCTIONS_TABLE)
                        db.execute("PRAGMA user_version = 4")
                        version = 4
            if version == 4:
                # 相手と陣営は後から足した。既存の探索は相手が1つに決まる形式なので空のまま。
                with store._transaction() as db:
                    version = db.execute("PRAGMA user_version").fetchone()[0]
                    if version == 4:
                        db.execute("ALTER TABLE round_requests ADD COLUMN opponent_id TEXT")
                        db.execute("ALTER TABLE round_requests ADD COLUMN side TEXT")
                        db.execute(f"PRAGMA user_version = {SEARCH_STORAGE_VERSION}")
                        version = SEARCH_STORAGE_VERSION
            if version != SEARCH_STORAGE_VERSION:
                raise SearchStorageError(
                    f"{path}: 保存形式 {version} はこのツール（{SEARCH_STORAGE_VERSION}）と違う。"
                    "黙って読み替えない"
                )
        except BaseException:
            store.close()
            raise
        return store

    def __enter__(self) -> Self:
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        self.close()

    def close(self) -> None:
        self._db.close()

    @contextmanager
    def exclusive_run(self) -> Iterator[None]:
        lock_path = self.path.with_name(self.path.name + ".lock")
        descriptor = os.open(lock_path, os.O_RDWR | os.O_CREAT, 0o644)
        try:
            try:
                fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError as error:
                raise SearchBusyError(f"{self.path}: 別の実行がこの探索を実行している") from error
            yield
        finally:
            os.close(descriptor)

    @contextmanager
    def _transaction(self) -> Iterator[sqlite3.Connection]:
        self._db.execute("BEGIN IMMEDIATE")
        try:
            yield self._db
        except BaseException:
            self._db.execute("ROLLBACK")
            raise
        self._db.execute("COMMIT")

    # -- 読み出し ----------------------------------------------------------------

    def search_id(self) -> str:
        return str(self._db.execute("SELECT search_id FROM search").fetchone()[0])

    def load_problem(self) -> SearchProblem:
        row = self._db.execute("SELECT problem_json FROM search").fetchone()
        return load_problem(json.loads(row[0]))

    def proposals(self) -> list[StoredProposal]:
        rows = self._db.execute(
            "SELECT step, candidate_id, candidate_json, origin_json, status, problems_json"
            " FROM proposals ORDER BY proposal_number"
        ).fetchall()
        return [
            StoredProposal(
                step=row[0],
                candidate_id=row[1],
                candidate=load_candidate(json.loads(row[2])),
                origin=Origin.model_validate(json.loads(row[3])),
                accepted=row[4] == "ACCEPTED",
                problems=tuple(json.loads(row[5])),
            )
            for row in rows
        ]

    def rounds(self) -> list[StoredRound]:
        rows = self._db.execute(
            "SELECT round_number, step, evaluation_id, status, evaluation_stop_reason,"
            " submitted_runs, seed, submission_id, submission_digest"
            " FROM rounds ORDER BY round_number"
        ).fetchall()
        return [StoredRound(*row) for row in rows]

    def requests(self) -> list[StoredRequest]:
        rows = self._db.execute(
            "SELECT round_number, request_number, candidate_id, case_id, tag, run_indices_json,"
            " completed_json, incomplete_json, opponent_id, side FROM round_requests"
            " ORDER BY round_number, request_number"
        ).fetchall()
        return [
            StoredRequest(
                round_number=row[0],
                request_number=row[1],
                candidate_id=row[2],
                case_id=row[3],
                tag=row[4],
                run_indices=tuple(json.loads(row[5])),
                completed=None if row[6] is None else tuple(json.loads(row[6])),
                incomplete=None if row[7] is None else tuple(json.loads(row[7])),
                matchup=None if row[8] is None else Matchup(opponentId=row[8], side=row[9]),
            )
            for row in rows
        ]

    def estimates(self) -> list[tuple[int, str, dict[str, Any]]]:
        rows = self._db.execute(
            "SELECT round_number, candidate_id, estimate_json FROM estimates"
            " ORDER BY round_number, candidate_id"
        ).fetchall()
        return [(row[0], row[1], json.loads(row[2])) for row in rows]

    def latest_checkpoint(self) -> StoredCheckpoint | None:
        row = self._db.execute(
            "SELECT step, states_json FROM checkpoints ORDER BY checkpoint_number DESC LIMIT 1"
        ).fetchone()
        return None if row is None else StoredCheckpoint(row[0], json.loads(row[1]))

    def labels(self) -> dict[str, str]:
        """ラベルから候補IDへの対応。1つの候補に複数のラベルが付き得る。"""
        rows = self._db.execute("SELECT label, candidate_id FROM labels ORDER BY rowid").fetchall()
        return {row[0]: row[1] for row in rows}

    def instructions(self) -> dict[str, str]:
        """複数のラウンドに分けて送る指示の、ID から内容のハッシュへの対応。"""
        rows = self._db.execute(
            "SELECT instruction_id, instruction_digest FROM instructions ORDER BY rowid"
        ).fetchall()
        return {row[0]: row[1] for row in rows}

    def decisions(self) -> list[StoredDecision]:
        rows = self._db.execute(
            "SELECT submission_id, submission_digest, decision_json FROM round_decisions"
            " ORDER BY rowid"
        ).fetchall()
        return [StoredDecision(row[0], row[1], json.loads(row[2])) for row in rows]

    def sessions(self) -> list[StoredSession]:
        rows = self._db.execute(
            "SELECT session_id, started_at, finished_at, stop_reason, detail FROM sessions"
            " ORDER BY session_id"
        ).fetchall()
        return [StoredSession(*row) for row in rows]

    # -- 書き込み ----------------------------------------------------------------

    def start_session(self) -> int:
        with self._transaction() as db:
            cursor = db.execute("INSERT INTO sessions (started_at) VALUES (?)", (_now(),))
            return int(cursor.lastrowid or 0)

    def finish_session(self, session_id: int, stop_reason: str, detail: str | None) -> None:
        with self._transaction() as db:
            db.execute(
                "UPDATE sessions SET finished_at = ?, stop_reason = ?, detail = ?"
                " WHERE session_id = ?",
                (_now(), stop_reason, detail, session_id),
            )

    def commit_step(
        self,
        step: int,
        proposals: Sequence[tuple[str, SearchCandidate, Origin, Sequence[str]]],
        states: dict[str, Any],
        *,
        round_number: int | None = None,
        evaluation_id: str | None = None,
        requests: Sequence[NewRequest] = (),
        seed: str | None = None,
        submission: tuple[str, str] | None = None,
    ) -> None:
        """1ステップの提案・（あれば）新しいラウンドと要求・手法の状態を確定する。"""
        with self._transaction() as db:
            for candidate_id, candidate, origin, problems in proposals:
                self._insert_proposal(db, step, candidate_id, candidate, origin, problems)
            if round_number is not None:
                submission_id, digest = submission or (None, None)
                db.execute(
                    "INSERT INTO rounds (round_number, step, evaluation_id, status, seed,"
                    " submission_id, submission_digest) VALUES (?, ?, ?, 'OPEN', ?, ?, ?)",
                    (round_number, step, evaluation_id, seed, submission_id, digest),
                )
                for request in requests:
                    db.execute(
                        "INSERT INTO round_requests (round_number, request_number, candidate_id,"
                        " case_id, tag, run_indices_json, opponent_id, side)"
                        " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                        (
                            round_number,
                            request.request_number,
                            request.candidate_id,
                            request.case_id,
                            request.tag,
                            _json(list(request.run_indices)),
                            None if request.matchup is None else request.matchup.opponent_id,
                            None if request.matchup is None else request.matchup.side,
                        ),
                    )
            self._insert_checkpoint(db, step, states)

    def register_candidate(
        self, candidate: SearchCandidate, origin: Origin, *, labels: Sequence[str]
    ) -> str:
        """試行を送らずに、候補を受理済みの提案として登録し、ラベルを付ける。

        検証は呼び出し側が済ませる（違反のある候補をここへ渡さない）。既に登録済みの候補は
        提案を重ねて残さず、ラベルだけ足す。提案の段は直近のチェックポイントの段に揃え、
        手法の状態は変えない。
        """
        cid = candidate.candidate_id
        with self._transaction() as db:
            registered = db.execute(
                "SELECT 1 FROM candidates WHERE candidate_id = ?", (cid,)
            ).fetchone()
            if registered is None:
                row = db.execute(
                    "SELECT step FROM checkpoints ORDER BY checkpoint_number DESC LIMIT 1"
                ).fetchone()
                self._insert_proposal(db, 0 if row is None else row[0], cid, candidate, origin, ())
            self._insert_labels(db, cid, labels, move=False)
        return cid

    def register_instruction(self, instruction_id: str, digest: str) -> str:
        """複数のラウンドに分けて送る指示を、送る前に登録する。

        ラウンドの ID は指示の ID と違うので、同じ ID で中身の違う指示をラウンドだけでは
        見分けられない。登録済みの ID なら上書きせず、先に登録したハッシュを返す。
        """
        with self._transaction() as db:
            db.execute(
                "INSERT OR IGNORE INTO instructions VALUES (?, ?, ?)",
                (instruction_id, digest, _now()),
            )
        return self.instructions()[instruction_id]

    def save_decision(
        self, submission_id: str, submission_digest: str, decision: dict[str, Any]
    ) -> StoredDecision:
        """指示の判断を残す。送るものが無くラウンドを作らなかった指示にも残せる。

        1つの指示の判断は変えない。既にあれば上書きせず、先に残した方を返す。
        """
        with self._transaction() as db:
            db.execute(
                "INSERT OR IGNORE INTO round_decisions VALUES (?, ?, ?, ?)",
                (submission_id, submission_digest, _json(decision), _now()),
            )
        return next(d for d in self.decisions() if d.submission_id == submission_id)

    def add_labels(self, candidate_id: str, labels: Sequence[str]) -> None:
        """ラベルを足す。別の候補に付いているラベルは付け替えずに止める。"""
        with self._transaction() as db:
            self._insert_labels(db, candidate_id, labels, move=False)

    def set_label(self, label: str, candidate_id: str) -> None:
        """ラベルを付ける。別の候補に付いていれば、この候補へ付け替える。"""
        with self._transaction() as db:
            self._insert_labels(db, candidate_id, [label], move=True)

    def _insert_labels(
        self, db: sqlite3.Connection, candidate_id: str, labels: Sequence[str], *, move: bool
    ) -> None:
        if (
            db.execute(
                "SELECT 1 FROM candidates WHERE candidate_id = ?", (candidate_id,)
            ).fetchone()
            is None
        ):
            raise SearchStorageError(f"候補 {candidate_id} は登録されていない")
        for label in labels:
            check_label(label)
            row = db.execute("SELECT candidate_id FROM labels WHERE label = ?", (label,)).fetchone()
            if row is not None and row[0] == candidate_id:
                continue
            if row is not None and not move:
                raise SearchStorageError(f"ラベル {label} は既に候補 {row[0]} に付いている")
            db.execute(
                "INSERT OR REPLACE INTO labels (label, candidate_id, created_at) VALUES (?, ?, ?)",
                (label, candidate_id, _now()),
            )

    def close_round(
        self,
        round_number: int,
        *,
        step: int,
        evaluation_stop_reason: str,
        submitted_runs: int,
        outcomes: Sequence[ClosedRequest],
        estimates: dict[str, dict[str, Any]],
        states: dict[str, Any],
    ) -> None:
        """ラウンドの完了・未完了の番号、推定、観測後の手法の状態を1トランザクションで残す。

        既に閉じたラウンドは閉じ直さない（観測・予算の二重計上を防ぐ）。
        """
        with self._transaction() as db:
            updated = db.execute(
                "UPDATE rounds SET status = 'CLOSED', evaluation_stop_reason = ?,"
                " submitted_runs = ?, closed_at = ? WHERE round_number = ? AND status = 'OPEN'",
                (evaluation_stop_reason, submitted_runs, _now(), round_number),
            ).rowcount
            if updated != 1:
                raise SearchStorageError(f"ラウンド {round_number} は開いていない")
            for outcome in outcomes:
                db.execute(
                    "UPDATE round_requests SET completed_json = ?, incomplete_json = ?"
                    " WHERE round_number = ? AND request_number = ?",
                    (
                        _json(list(outcome.completed)),
                        _json(list(outcome.incomplete)),
                        round_number,
                        outcome.request_number,
                    ),
                )
            for candidate_id, estimate in estimates.items():
                db.execute(
                    "INSERT INTO estimates VALUES (?, ?, ?)",
                    (round_number, candidate_id, _json(estimate)),
                )
            self._insert_checkpoint(db, step, states)

    def _insert_proposal(
        self,
        db: sqlite3.Connection,
        step: int,
        candidate_id: str,
        candidate: SearchCandidate,
        origin: Origin,
        problems: Sequence[str],
    ) -> None:
        candidate_json = _json(dump_candidate(candidate))
        accepted = not problems
        if accepted:
            db.execute(
                "INSERT OR IGNORE INTO candidates VALUES (?, ?, ?)",
                (candidate_id, candidate_json, step),
            )
        db.execute(
            "INSERT INTO proposals (step, candidate_id, candidate_json, origin_json, status,"
            " problems_json) VALUES (?, ?, ?, ?, ?, ?)",
            (
                step,
                candidate_id,
                candidate_json,
                _json(origin.model_dump(mode="json")),
                "ACCEPTED" if accepted else "REJECTED",
                _json(list(problems)),
            ),
        )

    def _insert_checkpoint(self, db: sqlite3.Connection, step: int, states: dict[str, Any]) -> None:
        db.execute(
            "INSERT INTO checkpoints (step, created_at, states_json) VALUES (?, ?, ?)",
            (step, _now(), _json(states)),
        )


def check_label(label: str) -> None:
    """ラベルとして使える名前か。候補IDと取り違える名前・読めない名前を拒む。"""
    if not label or len(label) > MAX_LABEL_LENGTH:
        raise SearchStorageError(f"ラベルは1～{MAX_LABEL_LENGTH}文字で付ける: {label!r}")
    if label != label.strip() or _UNREADABLE.search(label):
        raise SearchStorageError(f"ラベルの前後の空白・制御文字は使えない: {label!r}")
    if label.startswith(_CANDIDATE_ID_PREFIX):
        raise SearchStorageError(
            f"ラベル {label!r} は候補IDと紛れるため使えない（{_CANDIDATE_ID_PREFIX} で始めない）"
        )


def _execute_script(db: sqlite3.Connection, script: str) -> None:
    # `executescript` は暗黙にCOMMITするため、トランザクションの中では文ごとに流す。
    for statement in script.split(";"):
        if statement.strip():
            db.execute(statement)


def _connect(path: Path | str) -> sqlite3.Connection:
    # 自動のトランザクション管理を切り、`BEGIN IMMEDIATE` を明示的に使う。
    connection = sqlite3.connect(path, isolation_level=None)
    connection.execute("PRAGMA foreign_keys = ON")
    return connection
