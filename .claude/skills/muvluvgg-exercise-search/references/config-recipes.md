# Config recipes

Save configs as `tools/exercise-lab/configs/evaluation.<exercise>_<topic>.yaml` (gitignored).
Paths are relative to the config. The schema is `exercise.search.schema.json` (generate it with
`mise exec -- uv run exercise-lab schema`); the full field list is in
`tools/exercise-lab/configs/evaluation.example.yaml` and the exercise-lab README.

Fill in, for every recipe:

- `enemy`: the exercise enemy (`exercise-lab units --category EXERCISE_ENEMY --base-url
https://muvluvgg-battle-simulator.com`) and its position. Use the position the user plays; it
  changes the result.
- `starts`: formation IDs from `tools/data/inputs/formations/` (file name without `.yaml`). The
  first one is the usual baseline. A unit may carry `gears` there (`search export-formation` writes
  them); they replace the gears of its player-data record.
- Seeds: `<exercise>-<topic>-screening-1`, `-confirmation-1`, `-candidates-1`. Keep them unique
  per search.
- Budget: screening `32 × (candidates + baseline)` per round, plus the confirmation reserve
  `96 × (finalists + starts)`. Ask the user before setting a budget above about 4000.
- `space.unitPool`, `space.memoryPool`: only what the user confirmed as usable (workflow.md, stage 1), those of the starts
  included. Note the date of the confirmation in a comment. When a move is off, its pool may be left out; keep the
  confirmed list as a comment for the next config.
- `constraints`: the rules every candidate must satisfy (section E).

## A. Fixed members: memories and speed order (Olga)

```yaml
# yaml-language-server: $schema=../../.schema/exercise.search.schema.json
# <Exercise enemy>. Members and placement fixed; search memories and the speed order.
enemy:
  unitDefinitionId: UNIT_OLGA_ONSEN_TEX
  position: { column: 1, row: FRONT }
starts:
  - saya-carry-manners
inputs:
  formationsDir: ../../data/inputs/formations
  playerData: ../../data/inputs/player-data/player-data.json
moves:
  replaceUnits: false
  moveUnits: false
  replaceMemories: true
  reorderMemories: false
space:
  memoryPool: # confirmed with the user on <date>
    # The start's six memories, then the candidates, each with a one-line reason.
    - MEM_DONT_SCORCH_ME
    - MEM_KOI # 中央列後衛の物理与ダメージ+10.5%
  minMemories: 6
  maxMemories: 6
gear:
  mode: ADJUSTABLE
  # Change only speed gears; the units keep their other gears (see domain-rules.md).
  allowedStats: [ACTION_SPEED]
  appliesTo: CHANGED
  adjustableUnitIds: # leave out the units whose gears are fixed
    - UNIT_ELENA_MOODMAKER
    - UNIT_MERU_BESIDE
constraints:
  statOrder:
    - id: suiran-before-saya
      stat: ACTION_SPEED
      sequence: # one of these runs must appear in the opening order
        - [UNIT_SUIRAN_CHAOS, UNIT_SAYA_BUNNY]
        - [UNIT_SUIRAN_CHAOS, UNIT_MERU_BESIDE, UNIT_SAYA_BUNNY]
objective:
  metric: EXPECTED_DAILY_BEST
  bestOf: 5
trials:
  screeningRuns: 32
  finalists: 3
  confirmationRuns: 96
  confirmationSeed: olga-onsen-confirmation-1
execution:
  candidateSeed: olga-onsen-candidates-1
  battleSeed: olga-onsen-screening-1
  budget: { maxSubmittedRuns: 4000 }
  api:
    # The target used without --target. Add `--target local` to a command to use the dev server.
    defaultTarget: production
    targets:
      local: { baseUrl: "http://localhost:3000" }
      production:
        baseUrl: "https://muvluvgg-battle-simulator.com"
        maxRunsPerRequest: 20
        sendAccessKey: true
output:
  searchesDir: ../../data/searches
```

## B. Compare existing formations, gears adjustable (Evie)

Same as A, with several `starts` and every move off:

```yaml
starts:
  - saya-evie-carry # baseline
  - evie-carry
moves:
  replaceUnits: false
  moveUnits: false
  replaceMemories: false
  reorderMemories: false
gear:
  mode: ADJUSTABLE
  adjustableUnitIds: [UNIT_SHIRANA_SORA, UNIT_FEE_ACTOR, UNIT_EVIE_KYONSHI]
execution:
  budget: { maxSubmittedRuns: 1000 }
```

Use `gear.mode: FIXED` when only the formations are compared.

Gears have no stock, so a candidate may use more gears of a kind than the player data holds. There is
nothing to write for it.

## C. Units and placement

Same as A, with the unit moves on and a unit pool that includes every start's units:

```yaml
moves:
  replaceUnits: true
  moveUnits: true
  replaceMemories: false
  reorderMemories: false
space:
  unitPool: # confirmed with the user on <date>
    - UNIT_SAYA_BUNNY
    - UNIT_JUNKA_CHILDHOOD
    - UNIT_EVIE_ECO # candidate, with a one-line reason
  minUnits: 5
  maxUnits: 5
gear:
  mode: FIXED
```

A replacement unit brings its own player-data record (or the no-record defaults; see
domain-rules.md).

## D. Fill in a unit without a record (`trainingOverrides`)

Add to any recipe. Only the written items (`level`, `rank`, `gears`, `module`) replace the
player data; the rest stays as recorded (or the API defaults). Always ask the user for the real
training before writing it (workflow.md, stage 1).

```yaml
trainingOverrides:
  UNIT_SHIRANA_SORA: # not in the player data; gears as the user has them
    gears:
      - { stat: ACTION_SPEED, tier: III, grade: A }
      - { stat: CRITICAL_RATE, tier: II, grade: S }
```

The unit must be in the unit pool (or a start). `search init` stops on values out of range and
on more than three gears of one stat or an override with no item written, replaces the unit's "not in the player data" warning with
"filled in by the config", and warns when a recorded unit is overridden. `search show` labels
these gears `設定の補い` (`TRAINING_OVERRIDE`). Without `playerData`, the overrides are
evaluated with every academy level at 1.

## E. Constraints

Add to any recipe. Everything written must hold; each entry needs a unique `id`, which the results
and errors use. Keep using `space.fixedUnits`, `fixedMemories` and `allowedPositions` for what they
can express.

```yaml
constraints:
  statOrder: # the board just before the first action, enemy excluded
    - id: suiran-before-saya # "翠蘭の直後に沙耶"
      stat: ACTION_SPEED
      sequence: [[UNIT_SUIRAN_CHAOS, UNIT_SAYA_BUNNY]] # no gap; several runs mean OR
      # wrap: false # the last ally is followed by the first by default
    - id: saya-top-attack # "沙耶の攻撃力を一番高く、余裕を持って"
      stat: ATTACK
      highest: UNIT_SAYA_BUNNY # or lowest
      among: [UNIT_SAYA_BUNNY, UNIT_ELENA_MOODMAKER] # default: every ally
      margin: 5% # of the rival's value; a plain number is absolute
  targeting: # who a stat-ordered selector picks (targeting.md)
    - id: meru-ps2-to-saya
      owner: UNIT_MERU_BESIDE
      skill: SKL_MERU_BESIDE_PS2
      to: [UNIT_SAYA_BUNNY]
  units:
    - { id: one-support, role: SUPPORT, min: 1 } # roles are counted within the unit pool
    - { id: not-together, anyOf: [UNIT_FEE_ACTOR, UNIT_EVIE_KYONSHI], max: 1 }
  placement:
    - { id: saya-rear, unit: UNIT_SAYA_BUNNY, row: REAR } # column is allowed too
  memories:
    - { id: speed-memory, anyOf: [MEM_OJOSAMA_MANNERS, MEM_STRANGERS], min: 1 }
```

- A tie on the floored speed between a unit of the run and any ally breaks the run: the game and
  the engine may order them differently.
- A run needs all of its units in the formation. When several formations are compared, add a run
  for each.
- Only the opening is judged. The order of later cycles and targets during the battle are not.

## Checks before `search init`

```bash
mise exec -- pnpm exec prettier --check --ignore-path /dev/null tools/exercise-lab/configs/<file>.yaml
```

Run it from the repository root. Without `--ignore-path /dev/null` Prettier skips the gitignored
config and reports success.
