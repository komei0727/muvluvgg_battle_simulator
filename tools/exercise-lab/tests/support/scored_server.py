"""探索のテストが共有する、スコアを狙って決められる偽の評価API。"""

from mlgg_lab_common.testing import FakeEvaluationServer

BASE = 1_000_000


class ScoredServer(FakeEvaluationServer):
    """スコアがメモリーと試行番号だけで決まる評価API。

    `deltas` は、メモリーごとの起点とのスコア差（試行番号 → 差）。
    """

    def __init__(self, deltas, **options):
        super().__init__(**options)
        self.deltas = deltas

    def _observe(self, path, seed, case, match, run_index):
        run = super()._observe(path, seed, case, match, run_index)
        [memory] = match["allyFormation"]["memoryDefinitionIds"]
        # 試行ごとに起点のスコアも動かし、対応のある差だけが揃っているようにする。
        score = BASE + run_index * 7_919 % 100_000 + self.deltas[memory](run_index)
        return run | {"totalScore": score}

    def sent(self):
        return sum(len(case["runIndices"]) for r in self.requests for case in r["cases"])
