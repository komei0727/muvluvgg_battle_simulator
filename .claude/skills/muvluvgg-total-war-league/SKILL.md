---
name: muvluvgg-total-war-league
description: Let planning AIs play total-war (総力戦) matches against each other under equal conditions with total-war-lab, to measure whether the planning procedure, its strategies, and its knowledge really work, and to turn lost matches into proposed changes of the knowledge, for the muvluvgg_battle_simulator repository. Use when the user wants to compare strategies or planning procedures, or to review the knowledge, e.g. "作戦どうしを対戦させて", "総力戦の知識が当たっているか確かめて", "手順を変えて良くなったか比べて", "リーグ戦をして". Not for planning the user's own next match; use muvluvgg-total-war-planning for that.
---

# Let planners play each other, and learn from the losses

Several participants plan formations under the same conditions without seeing each other's plans, the lab lets all plans fight on
a seed nobody planned with, and the lost matches become proposals to change the knowledge or a strategy. Write every
message to the user in Japanese; this file is in English only for the agent.

When you were asked to plan **as one participant**, read only [references/participant.md](references/participant.md) and stop here.

The command reference is the section 「立案AI同士の対戦」 of `tools/total-war-lab/README.md`. The guide that this league measures is
`.claude/skills/muvluvgg-total-war-planning/references/` (`knowledge.md` and `strategies/`).

## Rules that hold in every stage

- **The knowledge changes only after the user approved the change.** Write proposals with `league review`. Never edit
  `knowledge.md` or a file in `strategies/` of the planning skill before the user said yes to that very change in this conversation.
- **Nobody sees another plan before the scoring.** One session plans for one participant. Never open `submissions/`, the search of another
  participant, or the output of another session. Start other sessions or subagents only when the user asks for them.
- **The commands judge.** Every number comes from `league show`, `league compare`, `league inspect`, or `league review`. Never
  estimate a win rate, and never call a strategy or a procedure better unless `league compare` says 上, and
  then with the limits in chapter 6. The intervals of `league show` are a
  rough guide with a few rounds.
- **Fix the number of rounds before the start, and keep every result.** Never repeat a comparison or a scoring until it says 上: up to one in twenty
  comparisons of equal procedures does. Report the ones that decided nothing too.
- **Equal conditions decide a change.** Judge a changed guide only by `league compare`: in the same league, against the same
  opponents as the old guide.
- **Keep other people out of it.** The knowledge is public. Never write the name, a record, or a formation of a tournament participant into a
  config id, a review, or a proposal. When the conditions use a predicted opponent, the league stays in `tools/data/`.
- **Keep the access key private.** It reaches the CLI as `MLGG_LAB_ACCESS_KEY`. Never put it in a command, never pass
  `--access-key`, and never read or print `mise.local.toml`.
- `tools/data/` and `configs/*.yaml` (except the examples) are gitignored personal data. Do not commit them.

Run every command from `tools/total-war-lab/`. When something already answers on port 3000, use it and never stop it; otherwise start the API
from the repository root as a background task (`mise run dev`), and stop only that task at the end.

## 1. 条件を決める

Write the conditions of a round as a normal search config after `configs/total-war-search.example.yaml`. Everything in it holds for every
participant:

| Condition                | Where it is written                                                                          |
| ------------------------ | -------------------------------------------------------------------------------------------- |
| 所持                     | `space.unitPool`, `space.memoryPool`, `appearances`                                          |
| 育成                     | `inputs.playerData`, `inputs.academyLevels`, `trainingOverrides`                             |
| 公開する情報             | `opponents` or `opponentsFile` (whom the planners prepare for), `starts` (what they know)    |
| 立案に使ってよい戦闘の数 | `execution.budget.maxSubmittedRuns`: plans × trials × opponents × 2 sides, and the finalists |

To plan with other 所持・育成 than the search config has, make virtual accounts with `total-war-lab account generate` (section 「仮想アカウント」 of the
README) and assign them in the rounds of the league config: `account` for everybody, `accounts` for single participants. The account
replaces the own units, memories, training, and start of the search config. **Give the participants that you will compare the same account in
every round**; change it from round to round, or give the other opponents another one, to try more conditions. The rates in the
example are rough guesses, so say so in the report.

The opponents must be hard enough. When the start already wins all or none of its battles, every plan looks the same to the planners, and the
league measures luck. Take strong formations from `environment show`, or several predicted opponents of different types.

Then write `configs/<league>.yaml` after `configs/total-war-league.example.yaml`:

- One participant per strategy to compare, with the same `guide`, and one without `guide`. The last one shows what the knowledge is worth.
- At least 6 `rounds` when the result has to decide something: with 5 or fewer, `league compare` always says 判別不能. Fewer rounds are fine for
  finding ideas, and every round costs one planning session per participant, so agree on the number with the user. Rounds may use different search configs.
- `planner` names the AI. Compare strategies with the same planner.

Show the user the participants, the pairs to compare, the conditions, and the number of rounds and battles before the start; the conditions cannot be changed
afterwards.

```bash
mise exec -- uv run total-war-lab league init configs/<league>.yaml
mise exec -- uv run total-war-lab league status ../data/leagues/<league>
```

Tell the user the `warnings` of each round. `league init` copies the guide, so a later edit of the skill does not touch a running league.

## 2. 立案させる

For every round and participant, hand this to a **separate** session, with the values of `league status`:

```text
.claude/skills/muvluvgg-total-war-league/references/participant.md を読み、参加者として立案して提出してください。
対戦: <leagueDir>
回: <round>
参加者: <id>
探索: <searchDir>
知識: <knowledge、無ければ「使わない」>
作戦: <strategy、無ければ「使わない」>
```

- Ask the user how to run them: they open the sessions, or they tell you to start subagents. Without either, plan in this session
  one participant after another, the one without a guide first, and say in the report that the plans were not blind.
- In Claude Code, auto memory puts the index of the user's memory, with conclusions of former analyses, into every session, and the planners of an earlier
  league saw it as subagents too. Sessions opened with `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1 claude` in a terminal start without it. Offer this when the
  league measures the knowledge. There is no known switch for a single subagent; `participant.md` only forbids using the index. When the planners could see it,
  name that in the report as something that weakens the result.
- A new round is a new session too. A planner that remembers its last plan is not a second sample.
- For an AI that cannot run commands, follow `references/outside-ai.md` of the planning skill on the search of that participant: `search brief`
  with `--knowledge` and `--strategy` from `league status`, then `search import`, `search try`, the confirmation, and `league submit`.

`league status` shows who has submitted and how many battles each used, never what they submitted.

## 3. 採点する

```bash
mise exec -- uv run total-war-lab league score ../data/leagues/<league> --dry-run
mise exec -- uv run total-war-lab league score ../data/leagues/<league>
mise exec -- uv run total-war-lab league show ../data/leagues/<league>
```

The seed is made when the scoring starts, after the last submission. When it stops in the middle, run the same command again.

`league show` ranks everybody, but does not decide who is better. For that, compare the pairs that you named before the start, for example a
strategy with the participant without a guide:

```bash
mise exec -- uv run total-war-lab league compare ../data/leagues/<league> --before blind --after fast
```

Comparing every pair and reporting only the ones with 上 finds differences that do not exist.

## 4. 負けた試合を読む

Start from 負け越した対戦 of `league show`. For each participant with a guide, replay the most common lost battle:

```bash
mise exec -- uv run total-war-lab league inspect ../data/leagues/<league> --round <round> \
  --participant <loser> --opponent <winner> --result lose
```

Add `--turns 1` (or `--timeline` for all turns) to read the order of actions, the damage, and the defeats of that battle.

Then ask of every item of the guide that the loser followed: did what it promises happen? What
the plan was meant to do is in 案のねらい of `league show`, and its formations are in `plans` of `league show --format json`. Separate three cases:

- **The item is wrong here:** the plan did what the item says, and it lost because of it.
- **The item was not followed or does not apply:** nothing is learned about the item.
- **Something is missing:** the plan lost to something the guide does not mention.

Look at matches that were won too. An item that only looks at losses gets thrown away too early.

## 5. 更新案を書く

Write `../data/leagues/<league>/findings-<participant>.yaml` after `configs/total-war-league-review.example.yaml`, one file per participant whose
guide you judge:

- `checks`: every item you could judge, as `SUPPORTED`, `CONTRADICTED`, or `UNCLEAR`. `quote` is a part of its text.
- `proposals`: `ADD`, `REVISE`, or `REMOVE`. Write the new text as it would stand in the file, with its conditions, and as 仮説 unless
  several leagues support it.
- `evidence`: the matches that show it. The command copies their win rates; do not write numbers yourself.

```bash
mise exec -- uv run total-war-lab league review ../data/leagues/<league> ../data/leagues/<league>/findings-<participant>.yaml
mise exec -- uv run total-war-lab league history --guide ../../.claude/skills/muvluvgg-total-war-planning/references
```

`reviews/<participant>.md` holds the proposals for the user; running the command again for the same participant replaces them. `league history` collects the checks of all leagues: an item that was contradicted more often than
supported is the first candidate for a change. With `--format json`, `unchecked` lists the items no league has tested yet; choose from them what the
next league should test.

Show the user the proposals with their evidence and the `warnings`, and ask which of them to try. One league is weak evidence; say so.

## 6. 変えた手順を、変える前と比べる

Put the change into a copy, not into the skill:

```bash
mkdir -p ../data/guides
cp -R ../../.claude/skills/muvluvgg-total-war-planning/references ../data/guides/<change>
# edit knowledge.md or strategies/ in the copy
```

Run a new league from stage 1 with at least 6 rounds, two participants that differ only in the guide, and at least one common opponent with
another strategy. The change is judged by how both do against the common opponents:

```yaml
participants:
  - {
      id: before,
      guide: ../../../.claude/skills/muvluvgg-total-war-planning/references,
      strategy: speed-first,
    }
  - { id: after, guide: ../../data/guides/<change>, strategy: speed-first }
  - {
      id: rival,
      guide: ../../../.claude/skills/muvluvgg-total-war-planning/references,
      strategy: absorb-and-sweep,
    }
```

```bash
mise exec -- uv run total-war-lab league compare ../data/leagues/<league> --before before --after after
```

Read the line 「ほかの参加者・全部の回」: `上` means that the two procedures hardly are the same and the changed one did better in these rounds, `下` the
opposite. It does not prove a higher average: a change that usually wins a little and rarely loses badly gets `上` too. So before you recommend
a change with `上`, look at the round-by-round differences, ask whether the change makes the plans more of a gamble (everything on the first bout,
one unit, one memory), and tell the user the answer together with the note that `league compare` prints. `判別不能` is no reason to change anything: drop the
change, or plan one new league with more rounds and judge by that league alone. 「互い（直接対決）」 only shows how the two plans match up with each other; tell the user when it says the opposite, and never
use it in place of the first line.

## 7. 反映する

Ask the user for each change, with the result of the comparison and what it does not show; `上` alone is no reason to adopt. After a yes, edit the file in the planning skill, with the conditions and the
date, and check that no participant's name or formation is in it. A change that the user refused, or that did not help, stays out.

## 8. 報告

Report in Japanese: the conditions, the ranking with its intervals, which strategy won against which, what was learned from the losses, the
proposals with their evidence, what the user has to decide, and what weakens the result (few rounds, plans that were not blind, easy
opponents, different versions). List commands that were missing under 足りなかった機能.
