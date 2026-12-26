---
name: muvluvgg-combined-exercise-search
description: Search and compare combined tactical-exercise (複合戦術演習) formations, one to three formations sent out in order against a fixed enemy group, for the muvluvgg_battle_simulator repository with exercise-lab. Use when the user asks to search, compare, or improve 複合戦術演習 formations, e.g. "複合戦術演習の編成を探索して", "複合演習の出撃順を比べて", "3編成へのユニットの分け方を調べて". For ordinary 戦術演習 (one formation against one enemy) use muvluvgg-exercise-search.
---

# Search combined tactical-exercise formations

Run a search over one to three formations with the exercise-lab CLI, judge it by the total score with
paired trials, and report it. Write every message to the user in Japanese; this file is in English
only for the agent.

Follow [workflow.md](../muvluvgg-exercise-search/references/workflow.md), shared with 戦術演習: the seven
stages, what to settle with the user before `search init`, when to drop, combine, confirm, and report. The sections below
have the same numbers and only add what is specific to 複合戦術演習. Read before the first command:

- [workflow.md](../muvluvgg-exercise-search/references/workflow.md): the procedure.
- [running-trials.md](../muvluvgg-exercise-search/references/running-trials.md): servers and the local
  API, labels, budget, rounds, `compare`, `inspect`, `notes.md`, environment changes.
- [statistics.md](../muvluvgg-exercise-search/references/statistics.md): `EXPECTED_DAILY_BEST`, intervals,
  when to drop, confirm, or skip confirmation.

Read when a step points to them:

- [references/config-template.md](references/config-template.md): the search config.
- [references/report-template.md](references/report-template.md): the user report.
- [domain-rules.md](../muvluvgg-exercise-search/references/domain-rules.md): only "Opening speed bonuses" and
  "Units without a player-data record" apply here.

The command reference is `tools/exercise-lab/README.md` (「複合戦術演習の探索」); the battle rules are
R-CEX-01 to R-CEX-07 in `docs/ddd/07_戦闘ルール詳細.md`.

**Axis order:** sortie order → unit → placement → memory.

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

## 1. 前提確認

Do workflow.md, stage 1, including the pool and the training, before the `search init` below.

- Read the active encounter (`"active": true` under `apps/api/catalog-src/encounters/`; no command lists it) and the
  formation library (`exercise-lab formations`) before asking. Defaults: nothing is fixed, units may reappear, and the
  server is the config's `defaultTarget`.
- **Count the recorded gears** before choosing units: the `gears` column of `exercise-lab units --player-data`
  (workflow.md, stage 1).

  A unit with few gears scores lower than it would once equipped, and gears are fixed here. Leave it out of the pool
  unless the user wants it or a start uses it. When one is in, tell the user, and never conclude from its score that the
  unit itself is weak.

### Choose two or three starts

Build the starts from formations the user already has. Make them differ in the sortie order or in how the main attackers are split, and prefer
three formations: an added last formation costs the earlier ones nothing.

- Put units that no other formation uses into at least one start. A formation made only of second and third
  appearances is usually defeated at once and scores almost nothing.
- When the library has too few formations, write a new file in `tools/data/inputs/formations/` from units of the
  confirmed pool that are still free, and tell the user.

### Write the config and initialize

Write `tools/exercise-lab/configs/combined.<encounter>_<topic>.yaml` from config-template.md, then format it
(the file is gitignored, so Prettier needs `--ignore-path /dev/null`) and create the search:

```bash
mise exec -- pnpm exec prettier --write --ignore-path /dev/null tools/exercise-lab/configs/<file>.yaml   # repository root
mise exec -- uv run exercise-lab search init configs/<file>.yaml                                         # tools/exercise-lab
```

Each start is labelled with its `id`. `warnings` also lists units with few gears and gears taken from a start.

## 2. 起点の分析

The columns 編成1, 編成2, 編成3 of the `compare` table say which formation gained and which lost against the baseline.
For the reason, read the per-formation table below it: 平均スコア, ブレイク, 生存ターン, 全滅. A formation that is defeated early or
scores close to nothing is the first place to improve. Replay one formation at a time with `--formation <n>`.

## 3. 候補作り

`search candidates --parent` is not available, so write the proposals by hand, one stage per axis. To try every memory
in one slot, write one entry per memory of the pool.

### Sortie order

```bash
mise exec -- uv run exercise-lab search combine "$search_dir" --base <start> --formation-orders all \
  --proposals-out "$search_dir/work/orders.json"
```

- Do this before anything else: the order alone moved the expected best by more than 10% in a real search, and units and
  memories depend on it. The labels are `順321` and so on, numbered by the formations of `--base`.
- The command only writes the file. Test the orders with `search try` and `--baseline <start>`.
- Do not judge an order by the first formation alone. A strong first formation raises the boss's breaks for the
  ones behind it.
- When the second best order cannot be separated from the best, keep it for stage 6.

### Units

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

When several slots of a formation change, write the formation as it should be instead of counting slots. Only the
formations that change are listed, each with all its units and memories, as many as the parent has:

```json
[
  {
    "parent": "順321",
    "label": "2を組み直す",
    "note": "編成2を沙耶中心に",
    "formations": [
      {
        "formationNumber": 2,
        "units": [
          { "unitDefinitionId": "UNIT_SAYA_BUNNY", "position": { "column": 1, "row": "REAR" } },
          { "unitDefinitionId": "UNIT_SHIRANA_LUCKY", "position": { "column": 0, "row": "FRONT" } }
        ],
        "memoryDefinitionIds": ["MEM_KOI", "MEM_HEART_COLOR"]
      }
    ]
  }
]
```

- In `operations`, `formationNumber` starts at 1 and `index` at 0; both count in the parent. The unit field is `unitId`, not
  `unitDefinitionId`.
- Try in this order: a strong unit that no formation uses yet, a swap between formations, then a reappearance.
  Before a reappearance, count the appearances in sortie order: a copy into an **earlier** formation weakens the unit in
  the formation where it was strong.
- Check `proposals[].diff.unitMoves` of `search try --dry-run --format json`: `MOVED`, `REAPPEARED`, or `WITHDRAWN` must match the intent.

### Placement, then memories, from the front formation back

Two axes: placement first, then memories. In each, work on formation 1, then 2, then 3, because a change in front
changes everything behind it. Use `swapPositions`, `moveUnit`, and `replaceMemory` with `formationNumber`:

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
  last formation. When the gain you expect is below it, raise `runs` before you send that round, or test fewer candidates; do not
  adopt a `判別不能` gain.
- A change in the last formation needs few trials, one in the first formation needs many.

## 4. 事前確認

`search try --dry-run` checks the budget, `appearances`, `formationSpaces`, the pools, and `unitMoves`. Nothing shows the opening
order before a battle: when an order matters, read it from the first trials with
`inspect --view opening-order --formation <n>`, and replace a candidate whose order misses its aim.

## 5. ふるい分け

Look at the formation where the per-formation table shows the difference:

```bash
mise exec -- uv run exercise-lab inspect "$search_dir" --baseline <baseline> --candidate <candidate> \
  --run-index 0 --run-index 1 --formation 2 --view damage-by-unit
```

`--view skill-uses`, `critical`, and `effects` take `--formation` too, and show why the damage moved (running-trials.md).

`UNIT_A@3#2` is the unit in formation 3 on its second appearance. A warning `評価の環境が混ざった可能性がある` in `compare` means that
trials of different environments may be mixed: stop and check `search status` before you judge.

## 6. 組み合わせと確認

Combine also when only one change survived but the sortie order left one that could not be separated:

```bash
mise exec -- uv run exercise-lab search combine "$search_dir" --base 1に沙耶 \
  --axis 1に沙耶,1沙耶を後衛 --axis "1に沙耶,1メモ幸運→こい" --formation-orders 123,132 \
  --proposals-out "$search_dir/work/combine.json"
```

- The numbers of `--formation-orders` count in `--base`, not in the start that the labels of stage 3 count in: here
  `123` keeps the order of the base. Check `出撃順` in the table. Leave the option out when no other order survived.
- `UNREPAIRABLE` means that the combination breaks `appearances` or `formationSpaces`; nothing is repaired because
  gears are fixed.

## 7. 報告と記録

- Report with references/report-template.md.
- In the generated part of `notes.md`, the formation numbers in 「起点からの変更」 are those of the start, so they differ
  from the numbers in your labels once the order changed; the table 「出撃順の編成」 uses the candidate's own order.
- `search export-formation` writes `<id>-1.yaml` to `<id>-3.yaml` in sortie order. `start` in the output can be pasted into
  the `starts` of the next config.
- **Leave out** gear changes. When the battle log suggests one, mention it under 注意 as something this search did not test.

## Servers and time

One trial of three formations takes about 0.4 seconds on a local server and about 1.6 seconds in production, so a
whole search (about 800 trials) takes about 5 minutes locally and over 20 minutes in production. Prefer `--target local`
for long rounds when a local API runs the same versions, and tell the user.

- Keep `maxRunsPerRequest: 10` for production. It cuts a request off after 30 seconds, which 20 trials exceed: the
  finished trials are kept, but the rest are sent again and count against the budget.
- The lab sends one request at a time. Do not run two rounds of one search at once.
- When a round stops with `ENVIRONMENT_MISMATCH`, follow running-trials.md, "When the server environment changes".
