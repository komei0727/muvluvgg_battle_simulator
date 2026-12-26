---
name: muvluvgg-combined-exercise-search
description: Search and compare combined tactical-exercise (複合戦術演習) formations, one to three formations sent out in order against a fixed enemy group, for the muvluvgg_battle_simulator repository with exercise-lab. Use when the user asks to search, compare, or improve 複合戦術演習 formations, e.g. "複合戦術演習の編成を探索して", "複合演習の出撃順を比べて", "3編成へのユニットの分け方を調べて". For ordinary 戦術演習 (one formation against one enemy) use muvluvgg-exercise-search.
---

# Search combined tactical-exercise formations

Run a search over one to three formations with the exercise-lab CLI, judge it by the total score with
paired trials, and report it. Write every message to the user in Japanese; this file is in English
only for the agent.

Read before the first command:

- [running-trials.md](../muvluvgg-exercise-search/references/running-trials.md): servers and the local
  API, labels, budget, rounds, `compare`, `notes.md`, environment changes. Shared with 戦術演習; the steps
  below only add what is specific to 複合戦術演習.
- [statistics.md](../muvluvgg-exercise-search/references/statistics.md): `EXPECTED_DAILY_BEST`, intervals,
  when to drop, confirm, or skip confirmation. Shared.

Read when the step points to them:

- [references/config-template.md](references/config-template.md): the search config.
- [references/report-template.md](references/report-template.md): the user report.
- [domain-rules.md](../muvluvgg-exercise-search/references/domain-rules.md): only "Opening speed bonuses" and
  "Units without a player-data record" apply here.

The command reference is `tools/exercise-lab/README.md` (「複合戦術演習の探索」); the battle rules are
R-CEX-01 to R-CEX-07 in `docs/ddd/07_戦闘ルール詳細.md`.

## What is different from 戦術演習

- **The total score decides.** The score is the damage to the boss, summed over all formations. The
  per-formation table explains a difference; it never decides one.
- **Changing a formation changes every later one.** The boss keeps its breaks, buffs, and remaining HP. A formation
  that scores more can still lower the total. Formations before the changed one keep exactly the same score
  on the same trials.
- **A unit that appears again is weaker.** HP, attack, and defense base values are ×0.5 the second time and
  ×0.01 the third time, counted in sortie order. Reordering therefore also moves the penalty to another
  formation. The same memory may be used in every formation without a penalty.
- **Each formation fights at most 5 turns.** The scores of the formations are not comparable with each other: the boss is
  stronger after each break.
- **Gears are fixed.** Every unit wears its recorded gears (or those written in a start formation) in
  every formation. Do not propose gear changes; `setGears`, `replaceGear`, and `gear` are input errors.
- **Not supported:** `constraints`, `search show`, `stat-plans`, `repair`, `target-rate`, and
  `search candidates --parent`. Nothing checks the opening order before a battle; read it afterwards with
  `inspect --view opening-order`.

## 1. Restate the request

Restate in one to three lines: the encounter, the units the user wants to use, what is fixed (a formation, a unit
in a formation, a memory), the axes (sortie order, units, placement, memories), and the server.

Do not ask what the files already say. Read the active encounter (`"active": true` under
`apps/api/catalog-src/encounters/`), the formation library (`exercise-lab formations`), and the player data
first. Ask only when an answer would change the search and nothing in the files settles it. Defaults: the
objective is the expected best of 5 attempts, nothing is fixed, units may reappear, and the server is the
config's `defaultTarget`.

## 2. Choose two or three starts

Build the starts from formations the user already has. Make them differ in the sortie order or in how the main attackers are split, and prefer
three formations: an added last formation costs the earlier ones nothing.

- Put units that no other formation uses into at least one start. A formation made only of second and third
  appearances is usually defeated at once and scores almost nothing.
- When the library has too few formations, write a new file in `tools/data/inputs/formations/` from recorded
  units that are still free, and tell the user. Ask before editing an existing file.

Count the recorded gears before choosing units:

```bash
jq -r '.units | to_entries[] | [.key, ([.value.gears[] | select(. != null)] | length)] | @tsv' \
  ../data/inputs/player-data/player-data.json | sort -k2n
```

A unit with no record is evaluated with no gears, and a unit with few gears as it is; both score lower than
they would once equipped. Leave them out of the unit pool unless the user wants them or a start uses them.
When one is in, tell the user, and never conclude from its score that the unit itself is weak.

## 3. Write the config and initialize

Write `tools/exercise-lab/configs/combined.<encounter>_<topic>.yaml` from config-template.md, then format it
(the file is gitignored, so Prettier needs `--ignore-path /dev/null`) and create the search:

```bash
mise exec -- pnpm exec prettier --write --ignore-path /dev/null tools/exercise-lab/configs/<file>.yaml   # repository root
mise exec -- uv run exercise-lab search init configs/<file>.yaml                                         # tools/exercise-lab
```

Record `searchDir`. Each start is labelled with its `id`. Tell the user every entry of `warnings` (units without a
record, units with few gears, gears taken from a start).

## How every stage ends

Steps 5 to 8 only differ in how the proposals are made. Writing a proposal file tests nothing: finish each
stage with all of the following (commands in running-trials.md) before you go to the next one.

1. `search propose --dry-run`, read `problems` and `diff`, then `search propose` without it.
2. `search plan` with the stage's parent and the new candidates.
3. One `search round`, 32 trials, with the parent and every new candidate, `--until-separated --baseline <parent>`.
4. `compare --baseline <parent>`. Drop 判定 `下`. What is left, `上` or `判別不能`, **survives** the stage; the best `上`
   becomes the parent of the next stage. When there is no `上`, the parent stays.

## 4. Evaluate the starts

Send all starts in one round of 32 trials and compare them. The best one is the **baseline** of the final
report; keep it for the whole search even when later stages compare against a better parent.

Read the per-formation table: 平均スコア, ブレイク, 生存ターン, 全滅. A formation that is defeated early or scores close to
nothing is the first place to improve.

## 5. Compare the sortie orders

```bash
mise exec -- uv run exercise-lab search combine "$search_dir" --base <start> --formation-orders all \
  --proposals-out "$search_dir/work/orders.json"
```

- Do this before anything else: the order alone moved the expected best by more than 10% in a real search, and units and memories depend
  on it. The labels are `順321` and so on, numbered by the formations of `--base`.
- The command only writes the file. Register and test the orders as in "How every stage ends", with `<start>` as the parent.
- Do not judge an order by the first formation alone. A strong first formation raises the boss's breaks for the
  ones behind it.
- Take the best order to the next step. When the second best cannot be separated from it, carry both and combine them again in step 8.

## 6. Compare how units are split

Write a few proposals with a reason each, parent = the best candidate so far, then register and test them as in
"How every stage ends":

```json
[
  {
    "parent": "順321",
    "label": "1に沙耶",
    "note": "編成1の亦菲を、どの編成にも出ていない沙耶に",
    "operations": [
      { "kind": "replaceUnit", "formationNumber": 1, "index": 1, "unitId": "UNIT_SAYA_BUNNY" }
    ]
  },
  {
    "parent": "順321",
    "label": "純夏と美琴を交換",
    "note": "編成間の交換",
    "operations": [
      {
        "kind": "swapUnits",
        "first": { "formationNumber": 1, "index": 2 },
        "second": { "formationNumber": 2, "index": 1 }
      }
    ]
  },
  {
    "parent": "順321",
    "label": "1にめる再登場",
    "note": "編成2のめるを編成1の1枠目にも。編成2では2回目の登場になる",
    "operations": [
      {
        "kind": "copyUnit",
        "source": { "formationNumber": 2, "index": 2 },
        "destination": { "formationNumber": 1, "index": 0 }
      }
    ]
  }
]
```

- `formationNumber` starts at 1 and `index` at 0; both count in the parent. The unit field is `unitId`, not
  `unitDefinitionId`.
- Try in this order: a strong unit that no formation uses yet, a swap between formations, then a reappearance.
  Before a reappearance, count the appearances in sortie order: a copy into an **earlier** formation weakens the unit in
  the formation where it was strong.
- Check `unitMoves` in the `--dry-run` result: `MOVED`, `REAPPEARED`, or `WITHDRAWN` must match the intent.

## 7. Tune placement and memories, from the front formation back

Work on formation 1, then 2, then 3, because a change in front changes everything behind it. Use
`replaceMemory`, `swapPositions`, and `moveUnit` with `formationNumber`, and finish as in "How every stage ends":

```json
[
  {
    "parent": "1に沙耶",
    "label": "2メモ友達→心",
    "operations": [
      { "kind": "replaceMemory", "formationNumber": 2, "index": 4, "memoryId": "MEM_HEART_COLOR" }
    ]
  },
  {
    "parent": "1に沙耶",
    "label": "1沙耶を後衛",
    "note": "沙耶とオルガ＆ナージャの配置を入れ替え",
    "operations": [{ "kind": "swapPositions", "formationNumber": 1, "first": 1, "second": 3 }]
  }
]
```

- Choose the number of trials by the first formation that changes. `search plan` lists `見分けられる差の目安` by that number:
  in a real search with 32 trials it was about ±430万 for formation 1 and ±280万 to ±360万 for formation 2, and much smaller for the
  last formation. When the gain you expect is below it, raise `runs` for that round or test fewer candidates; do not adopt a
  `判別不能` gain.
- A change in the last formation needs few trials, one in the first formation needs many.

## 8. Combine what worked

Changes that survived separately were never tested together, and the second-best order was never tested with them.
Do this step when two or more changes survived, or when one survived and step 5 left an order that could not be separated.
Otherwise go on.

1. **Build** the combinations. `--base` is the candidate that the changes have as their parent, one `--axis` holds the
   alternatives for one thing, and the base in an axis means "leave it alone":

   ```bash
   mise exec -- uv run exercise-lab search combine "$search_dir" --base 1に沙耶 \
     --axis 1に沙耶,1沙耶を後衛 --axis "1に沙耶,1メモ幸運→こい" --formation-orders 123,132 \
     --proposals-out "$search_dir/work/combine.json"
   ```

   - The numbers of `--formation-orders` count in `--base`, not in the start that the labels of step 5 count in: here
     `123` keeps the order of the base. Check `出撃順` in the table. Leave the option out when no other order survived.
   - `登録済み` means that the combination is one of the candidates you already have. When every row says so, the base is
     wrong: an earlier candidate than the parent makes each change include the parent's own changes.
   - `UNREPAIRABLE` means that the combination breaks `appearances` or `formationSpaces`; nothing is repaired because
     gears are fixed.

2. **Register** the file, after shortening long labels in it. Nothing was tested or saved until here:

   ```bash
   mise exec -- uv run exercise-lab search propose "$search_dir" "$search_dir/work/combine.json" --dry-run
   mise exec -- uv run exercise-lab search propose "$search_dir" "$search_dir/work/combine.json"
   ```

3. **Check the budget, test, and compare** as in "How every stage ends", with `--base` as the parent. When `search plan` says
   `不足`, keep the combinations of the best survivors.

The combinations that survive are candidates for the confirmation like every other survivor.

## 9. Explain a difference

Look at the formation where the per-formation table shows the difference:

```bash
mise exec -- uv run exercise-lab inspect "$search_dir" --baseline <baseline> --candidate <candidate> \
  --run-index 0 --run-index 1 --formation 2 --view damage-by-unit
```

`UNIT_A@3#2` is the unit in formation 3 on its second appearance. A warning `評価の環境が混ざった可能性がある` in `compare` means that
trials of different environments may be mixed: stop and check `search status` before you judge.

## 10. Confirm

Choose the finalists from one table: `compare --phase screening` with the baseline of step 4 and the survivors of **every**
stage, combinations included. The stages were compared with different parents, so their differences cannot be ranked
against each other. Rank only candidates that finished all 32 trials.

Send the top three and the baseline with `phase: confirmation` (statistics.md). Compare against the baseline of
step 4, and also against the runner-up when the winner has more changes than it:

```bash
mise exec -- uv run exercise-lab compare "$search_dir" --baseline <baseline> \
  --candidate <candidate> --phase confirmation
```

When no candidate has its whole interval above zero, report that nothing was shown to beat the baseline.
When two finalists cannot be separated, keep the one with fewer changes.

## 11. Record and export

Write the results down (running-trials.md). In the generated part, the formation numbers in 「起点からの変更」 are those of
the start, so they differ from the numbers in your labels once the order changed; the table 「出撃順の編成」 uses the
candidate's own order. When a candidate is adopted, offer to export it, show the
`--dry-run` output, and write it once the user agrees:

```bash
mise exec -- uv run exercise-lab search export-formation "$search_dir" <candidate> \
  --as <id> --note "<encounter>の採用案" --dry-run
```

It writes `<id>-1.yaml` to `<id>-3.yaml` in sortie order. `start` in the output can be pasted into the `starts` of
the next config.

## 12. Report

Report in Japanese using references/report-template.md.

## Servers and time

One trial of three formations takes about 0.4 seconds on a local server and about 1.6 seconds in production, so a
whole search (about 800 trials) takes about 5 minutes locally and over 20 minutes in production. Prefer `--target local`
for long rounds when a local API runs the same versions, and tell the user.

- Keep `maxRunsPerRequest: 10` for production. It cuts a request off after 30 seconds, which 20 trials exceed: the
  finished trials are kept, but the rest are sent again and count against the budget.
- The lab sends one request at a time. Do not run two rounds of one search at once.
- When a round stops with `ENVIRONMENT_MISMATCH`, follow running-trials.md, "When the server environment changes".

## Ask or decide

- **Ask the user:** when the budget may run out, before editing an existing formation file, before exporting, and
  before changing a unit or formation they called fixed.
- **Decide yourself:** starts, labels, seeds, how to split rounds, which server to use when both run the same versions,
  and what to do with candidates that cannot be separated (keep the one closer to the baseline and say so).
- **Leave out:** gear changes. When the battle log suggests one, mention it under 注意 as something this search did not test.
