---
name: muvluvgg-total-war-planning
description: Plan formations for the next total-war (総力戦) match, one to three formations sent out in order against a predicted opponent, for the muvluvgg_battle_simulator repository with total-war-lab. Use when the user hands over an opponent's record or asks for total-war formations, e.g. "次の試合の編成を考えて", "総力戦の作戦を立てて", "この相手に勝てる3編成を探して", or wants a request text for an AI that cannot run commands, e.g. "ChatGPTに渡す総力戦の依頼文を作って". Not for tactical exercises (戦術演習・複合戦術演習); use muvluvgg-exercise-search or muvluvgg-combined-exercise-search for those.
---

# Plan formations for a total-war match

Predict the opponent, write several plans that win in different ways, let the lab fight them, and report the
one to submit. Write every message to the user in Japanese; this file is in English only for the agent.

Read before the first command:

- [references/workflow.md](references/workflow.md): the stages and the commands of each.

Read when a stage points to them, **not earlier**:

- [references/strategies/](references/strategies/): one file per strategy, in Japanese.
- [references/knowledge.md](references/knowledge.md): what is known about total war, in Japanese. Stage 3 asks for one plan
  that does not use it, so do not open it before that plan is written.
- [references/outside-ai.md](references/outside-ai.md): the request text for an AI that cannot run commands, and its answer.
- [references/report-template.md](references/report-template.md): the user report.

The command reference is `tools/total-war-lab/README.md`; the battle rules are R-TWR-01 to R-TWR-06 in
`docs/ddd/07_戦闘ルール詳細.md`.

## Rules that hold in every stage

- **You propose, the commands judge.** Never estimate a win rate, a damage, or who acts first yourself, and never adopt
  a plan because it reads well. Every number in a message to the user comes from a command of this search.
- **A strategy or a line of the knowledge is a reason to try a plan, never a reason to adopt one.**
- **Keep the opponent private.** Names, records, and predicted formations of other participants stay in `tools/data/` and in
  the conversation with this user. Never put them in a commit, an Issue, a pull request, a file outside
  `tools/data/`, or a request to another service. `search brief` leaves the opponent out unless you pass `--include-opponents`;
  pass it only after the user agreed to that in this conversation.
- **Keep the access key private.** It reaches the CLI as `MLGG_LAB_ACCESS_KEY` from `mise.local.toml`. Never put it in a
  command or a message, never pass `--access-key`, and never read or print `mise.local.toml`.
- **Say what is assumed.** The opponent's gears and modules are never visible, and an unseen unit is "unknown", not
  "not owned". Pass the `warnings` of the commands on to the user.
- **Gears are fixed.** Every unit wears its recorded gears. Do not propose gear changes.
- **Look for a command first.** Before you write a script or read a search database directly, check `--help` and the README.
  When there is none, go ahead and list it under 足りなかった機能 in the report.
- `tools/data/` and `configs/*.yaml` (except the examples) are gitignored personal data. Do not commit them. A new git
  worktree does not have them, nor `raw/`.

## Stages

| Stage         | What it does                                                           |
| ------------- | ---------------------------------------------------------------------- |
| 1. 前提確認   | The deadline, the own pool and training, what is known of the opponent |
| 2. 相手の予測 | Record what was seen, and turn it into several weighted opponents      |
| 3. 案作り     | One plan without the knowledge, then one per strategy                  |
| 4. 事前確認   | Every plan is legal and fits the budget                                |
| 5. ふるい分け | Fight all plans, see where the best ones lose                          |
| 6. 周辺の探索 | Sortie order, one unit, placement, memories around the best plans      |
| 7. 確認       | The finalists on another seed                                          |
| 8. 報告と記録 | What to submit, against whom it is weak, what was assumed              |
| 9. 試合の後   | Check the prediction, and correct the knowledge                        |

With little time before the deadline, shorten stage 6 first. Never skip stage 7: the rate of the best of many plans is
too high on the seed that chose it.
