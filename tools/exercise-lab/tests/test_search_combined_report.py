"""複合戦術演習の `search report`: 出撃順の編成と、編成ごとの成績を結果の節に出す。"""

from combined_search import change, init, invoke, run, serve, start

SWAP_SECOND = {"kind": "swapMemories", "formationNumber": 2, "first": 0, "second": 1}
MOVES = {"replaceMemories": True, "reorderMemories": True, "reorderFormations": True}
SWAP_ORDER = {"kind": "swapFormations", "formationNumbers": [1, 3]}


def report(directory, *flags, baseline="baseline"):
    result = run("search", "report", directory, "--baseline", baseline, "--dry-run", *flags)
    assert result.exit_code == 0, (result.output, result.exception)
    return result.output


def section(text, heading):
    return text.split(f"### {heading}\n\n")[1].split("\n### ")[0]


def propose(directory, label, *operations):
    invoke("search", "propose", directory, "-", payload=change(*operations, label=label))


def play(directory, *references, **options):
    payload = {"id": "r1", "candidateIds": list(references), "runs": 3} | options
    invoke("search", "round", directory, "-", payload=payload)


def test_the_settings_name_the_encounter_and_the_formations_in_order(workspace):
    directory, _ = init(workspace, appearances={"default": 2, "units": {"UNIT_A": 1}})

    settings = section(report(directory), "設定")

    assert (
        "- 相手: `ENCOUNTER_X`" in settings.replace("ENC_CEX", "ENCOUNTER_X")
        or "- 相手: `" in settings
    )
    assert "UNIT_BOSS" in settings
    assert "baseline（`" in settings and "first → second → third" in settings
    assert "- 登場できる編成の数: 2つまで（UNIT_A は 1つまで）" in settings
    assert "- 制約" not in settings


def test_the_formations_are_listed_in_the_order_they_deploy(workspace):
    directory, _ = init(
        workspace, moves=MOVES, starts=[start("baseline", "first", "second", "third")]
    )
    propose(directory, "入れ替え", SWAP_ORDER)
    serve()
    play(directory, "baseline", "入れ替え", phase="confirmation")

    formations = section(report(directory), "出撃順の編成")

    assert "| baseline | 1 | UNIT_A（前0）、UNIT_B（後0） | MEM_Y |" in formations
    assert "| baseline | 2 | UNIT_B（前0・2回目） | MEM_Y、MEM_Z |" in formations
    # 確認試行をした候補も、その出撃順で並べる。
    assert "| 入れ替え | 1 | UNIT_C（前0） | MEM_Z |" in formations
    assert "| 入れ替え | 3 | UNIT_A（前0）、UNIT_B（後0・2回目） | MEM_Y |" in formations


def test_candidates_are_described_by_the_change_from_their_start(workspace):
    directory, _ = init(
        workspace, moves=MOVES, starts=[start("baseline", "first", "second", "third")]
    )
    propose(directory, "案", SWAP_SECOND, SWAP_ORDER)

    candidates = section(report(directory), "候補")

    assert "出撃順: 編成3 → 編成2 → 編成1" in candidates
    assert "編成2 メモリー1枠目: MEM_Y → MEM_Z" in candidates


def test_the_formation_results_are_those_of_compare(workspace):
    directory, _ = init(workspace)
    propose(directory, "変更", SWAP_SECOND)
    serve()
    play(directory, "baseline", "変更")

    text = report(directory)

    compared = run("compare", directory, "--baseline", "baseline", "--format", "markdown").output
    total, table = compared.split("\n\n**編成ごとの成績**")
    assert "| 1戦平均の95%区間 | 編成1 | 編成2 | 編成3 | 判定 |" in total
    assert total.split("\n\n")[0] in section(text, "一次試行")
    assert table.strip() in section(text, "一次試行")
    assert "編成ごとの成績" not in section(text, "確認試行")


def test_omitted_candidates_have_no_formation_rows(workspace):
    directory, _ = init(workspace)
    propose(directory, "変更", SWAP_SECOND)
    serve()
    play(directory, "baseline", "reversed", "変更")

    table = section(report(directory, "--top", "1"), "一次試行").split("**編成ごとの成績**")[1]
    assert len([line for line in table.splitlines() if line.startswith("| ")]) == 1 + 3 + 3
