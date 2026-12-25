# Stat-based target selectors

Some skills choose their target by a stat (`selector.order` in `apps/api/catalog-src`). When a
buff or debuff lands on the wrong ally, changing that stat with gears can move it. This list
was generated from the catalog; regenerate it when units are added (search `"order"` in
`catalog-src` for the keys below).

`side` is relative to the skill's owner. In an exercise there is one enemy, so:

- An ally's `ALLY` selector picks among our units: we can steer it.
- An ally's `ENEMY` selector always hits the single enemy: nothing to steer.
- The exercise enemy's `ENEMY` selector picks among our units: we can steer who it hits.

## Easy to steer with gears

The stat is a fixed value apart from buffs, and gears move it directly.

| Order                              | Stat           | Ally-side users (steer within our team)                                                           | Exercise enemies that pick our unit by it  |
| ---------------------------------- | -------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `HIGHEST_ATTACK`                   | current attack | エレーナ (`UNIT_ELENA_MOODMAKER`), める (`UNIT_MERU_BESIDE`), `UNIT_MAIA_LAZY`, `UNIT_URUU_TIMID` | `UNIT_FEE_ORGANIZER_TEX`                   |
| `LOWEST_ATTACK`                    | current attack | エレーナ (`UNIT_ELENA_MOODMAKER`)                                                                 | —                                          |
| `FASTEST` / `SLOWEST`              | action speed   | 世界は今、新たな道を描いて (memory, slowest ally +150)                                            | —                                          |
| `HIGHEST_CRITICAL_RATE`            | critical rate  | —                                                                                                 | (`UNIT_YIFEI_STORM`, playable only)        |
| `LOWEST_DEFENSE`                   | defense        | —                                                                                                 | (`UNIT_YURIA_JOKER`, playable only)        |
| `HIGHEST_MAX_HP` / `LOWEST_MAX_HP` | maximum HP     | —                                                                                                 | `UNIT_LYDIA_SUMMER_TEX` (`HIGHEST_MAX_HP`) |

- The selector compares the value at selection time, buffs included.
- Read the opening target with `search show` before spending trials: its `能力値で対象を選ぶ指定の付与先`
  table lists, for every stat-ordered selector, who it picks. Compare the parent and the candidate there.
  The `時点` column says which value you are reading:
  - `開始時に発動済み`: the selector already fired at battle start or turn-1 start (an opening memory
    such as the slowest-ally speed +150, a turn-start PS), and the unit shown is the one the engine
    actually chose. Trust this one. Do not re-derive it from the speeds in the table: those already
    include the buff, so the slowest there is often a different ally.
  - `最初の行動の直前`: the selector has not fired yet; the unit shown is who it would pick on the board
    right before the first action (after the opening effects).
  - In the JSON each time point has its own object: `openingSelections[]` (what fired at the opening)
    and `beforeFirstAction` (the re-pick right before the first action). `shownSelection` names the
    one the table shows. Never read `beforeFirstAction`, nor the top-level `selected` /
    `selectedUnitIds` (kept for older readers, always the same re-pick), as the opening target.
  - `candidateValues` lists the compared stat (`candidateValueKey`) in candidate order. The gap
    between the first two is the margin only when `precedingOrderKeys` is empty. When it is not
    (e.g. `SELF_LOWEST_PRIORITY` puts the user last whatever its stat), those keys decide the order
    first and the values do not tell you how far a stat must move to flip the pick.
- A selector whose target depends on the trigger is not resolved at the start: `search show`
  lists it as `契機しだい（開始時点では解決しない）` and adds a `CONTEXT_DEPENDENT` note (`なし`
  means the selector was resolved and found nobody, e.g. no ally below half HP). Count those with
  `search target-rate` after a round. The same applies to a selection later in the battle, after buffs
  have moved the stats (see "Check the target during the battle").
- `search stat-plans` finds the gears that move the pick for a required `targeting` constraint
  whose selector is in the table above. It says so when no gear in stock is enough.
- Leave a margin: a buff that arrives just before the selection can flip a small gap.

## Write the target as a constraint

Put the wish into the config's `constraints.targeting`; `search propose` then rejects a candidate
whose buff lands elsewhere at the opening. Take `skill` and `binding` from the `スキル` and `指定`
columns of `search show`, or from the catalog; `binding` may be left out when the skill has only one
stat-ordered selector.

| The user says                                        | `targeting` entry                                                                                                                |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 「めるのバフは沙耶に」                               | `{ owner: UNIT_MERU_BESIDE, skill: SKL_MERU_BESIDE_PS2, to: [UNIT_SAYA_BUNNY] }`                                                 |
| 「エレーナのEXの攻撃バフは沙耶か純夏ならどちらでも」 | `{ owner: UNIT_ELENA_MOODMAKER, skill: SKL_ELENA_MOODMAKER_EX, binding: TGT_HIGH, to: [UNIT_SAYA_BUNNY, UNIT_JUNKA_CHILDHOOD] }` |
| 「新たな道の速度+150は翠蘭に」 (a memory: no skill)  | `{ owner: MEM_NEW_PATH_FOR_THE_WORLD, binding: TGT_SLOWEST_ALLY, to: [UNIT_SUIRAN_CHAOS] }`                                      |
| 「敵フィーの攻撃はタンクに受けさせたい」             | `{ owner: UNIT_FEE_ORGANIZER_TEX, side: ENEMY, skill: SKL_FEE_ORGANIZER_TEX_AS1, to: [<our tanks>] }`                            |
| 「ギリギリは避けて」                                 | add `margin: 5%` (of the rival's value) or an absolute number                                                                    |
| 「できれば」                                         | add `required: false`: the result is shown, and a candidate that misses is still registered                                      |

- The entry also needs an `id`. An owner outside the formation makes it `対象外`, not a violation.
- A selector decided by its trigger can only be written with `required: false`; it is not judged at
  the opening. Count those with `search target-rate`.
- `search init` warns when the selector is one of the "hard to steer" ones below.
- `margin` needs a selector ordered by the stat alone. With an earlier key such as
  `SELF_LOWEST_PRIORITY`, keep it at 0.

## Check the target during the battle

The constraint and `search show` only see the opening. `search target-rate` replays finished trials and
counts who each selector really picked; run it on the top candidates and the baseline (SKILL.md, section 8).

- `一致率` = selections that picked someone in `to` / selections that picked anyone. `相手ごとの回数` says
  who took the rest. `不明` (activated but picked nobody) and `相手なし` (nobody to pick) are left out.
- A memory with nobody to pick leaves nothing in the log. Its `相手なし` is only a lower bound (`0以上`), and
  `発動なしか相手なし` means the two cannot be told apart: do not report it as "never triggered".
- `--binding <skill or memory ID>[:<selector>]` counts a selector the config does not list, e.g. in a search
  made without constraints: it shows who was picked, without a rate.
- Rule of thumb: 90% or more is on target. Below that, look at who took the misses:
  1. Find how far the wanted unit fell short: `inspect --candidate <label> --run-index <n> --unit <owner>` lists
     `targetSelections` with every ally's attack at each selection (`allyAttackAtSelection`; attack only).
  2. Copy the config, set the constraint's `margin` a little above the largest shortfall plus the opening
     margin shown by `search show`, and make it `required: true` if its selector allows it. Constraints
     cannot be changed after `search init`, so this starts a new search: evaluate the baseline again there.
  3. Run `search stat-plans` in the new search, evaluate the plans, and count them again.
- When no plan reaches the margin, or the miss comes from a buff that only the rival gets, gears cannot fix it:
  say so, and propose changing the memory, the unit, or the speed order instead.
- A higher rate is not the goal by itself. Keep the candidate with the better score, and report its rate.

## Hard to steer with gears

These depend on battle state, not on a stat that gears set.

| Order                                      | Why it is hard                     | Examples                                                                                                                                                    |
| ------------------------------------------ | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LOWEST_HP_RATIO` / `HIGHEST_HP_RATIO`     | depends on damage taken            | most heals (`LOWEST_HP_RATIO`, ally side); exercise enemies `UNIT_ELENA_SAUNA_TEX`, `UNIT_LAYLA_NURSE_TEX`, `UNIT_MERU_BESIDE_TEX`, `UNIT_SHOUKA_BEACH_TEX` |
| `LOWEST_CURRENT_HP` / `HIGHEST_CURRENT_HP` | depends on damage taken and max HP | `UNIT_HIIRO_FREEWOLF(_TEX)`, `UNIT_OLGA_NADYA_BOND(_TEX)`                                                                                                   |
| `HIGHEST_EX_GAUGE_RATIO`                   | depends on actions so far          | `UNIT_CLARA_SANTA`                                                                                                                                          |
| `HIGHEST_CUMULATIVE_DAMAGE_DEALT`          | depends on damage dealt so far     | める (`UNIT_MERU_BESIDE`, ally side), `UNIT_KOTOHA_DAILY`                                                                                                   |

`search target-rate` still counts whom they picked. To change these targets, change the formation (who takes or deals damage), not the gears.
`search stat-plans` keeps the pick of the ratio, gauge and cumulative-damage orders as it is and
reports a constraint on them as `満たせない` when it does not already hold. The current-HP orders are
planned as maximum HP, which is only right at the opening.
