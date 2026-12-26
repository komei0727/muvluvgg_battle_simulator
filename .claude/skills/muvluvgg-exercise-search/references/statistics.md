# Statistics and decisions

## Objective

Use `objective.metric: EXPECTED_DAILY_BEST` with `bestOf: 5` unless the user asks for the mean.
The exercise allows 5 attempts a day and keeps the best, so the expected best of 5 draws is the
score that matters. It is an unbiased weighted sum of order statistics
(`tools/exercise-lab/src/exercise_lab/statistics/daily_best.py`):

```
E[best of k] = Σ_i C(i-1, k-1) / C(n, k) · x_(i)
```

- The weights sit on the top samples, so the effective sample size is about `n(2k-1)/k²`
  (36% of n for k = 5): 32 trials act like about 12, 96 like about 35.
- Never compare values computed from different numbers of trials; compare only on the same
  paired trial numbers. `compare` does this for you.
- With `objective.metric: MEAN_SCORE`, every rule below (drop, rank, confirm, adopt) applies to
  1戦平均の差 and 1戦平均の95%区間 of the `compare` table, not to 差・95%区間・判定, which always
  describe the expected best. When rounding hides which side of zero or which order it is, use the
  unrounded JSON values (see running-trials.md, "Read the comparison").
- `compare` also shows the mean score difference and its interval (`1戦平均の差`, `1戦平均の95%区間`;
  `meanScore` in JSON). Report it
  next to the objective: a gain in the mean with an interval above zero supports a candidate
  whose best-of-5 interval still crosses zero.

## Intervals

`compare` uses a paired bootstrap (1000 resamples of the shared trial numbers) and reports the
95% interval of the difference from the baseline (`95%区間`; `confidenceInterval95` in JSON).
Read the paired trial count (`試行`; `pairedRuns`) first: when it is below `bestOf`, the objective
is empty (`null`); add trials. `判定` reads the interval for you: `上` above zero, `下` below,
`判別不能` across it.

## Screening (first pass)

- 32 trials per candidate (`trials.screeningRuns`), the baseline on the same numbers.
- Drop a candidate whose whole interval of the objective difference is below zero.
- Rank the rest by the objective difference. Expect the 32-trial gains to shrink on confirmation
  (Olga: +1,115万 at 16 trials, +349万 at 32, +142万 at 96).

### Stopping clearly worse candidates early (`--until-separated`)

- Looking several times makes it easier to see a difference that is not there. On Olga's data with the
  difference removed, dropping at 8 and 16 trials by the 95% interval lost 10.5% of the equal candidates;
  by the 99% interval, 3.7%. That is why the early drop uses 99%, only two checkpoints, and no other setting.
- It never stops a good candidate early: a large gain at few trials shrinks with more (see above), and the
  survivors must be compared on the same number of trials.
- Use it for wide first passes. With a few candidates expected to be close to the baseline it saves
  almost nothing. Do not repeat the judgement by hand at other trial counts.
- A stopped candidate counts as dropped. Give its difference with the number of trials it had, and add
  trials with an ordinary round only when there is a reason to doubt the drop.

## Confirmation

- Take the top three (`trials.finalists`) and the baseline; run the same paired trials with the confirmation
  seed (`phase: confirmation`).
- **Decide the number of trials before sending.** Name the smallest gain worth adopting, then read 確認試行 under
  `見分けられる差の目安` of `search plan` for the finalists. The default is 96 (`trials.confirmationRuns`); when the guide at 96
  is larger than that gain, try more with `--confirmation-runs <n>` until it is smaller or the budget ends, and send
  that number as `runs`. Screening gains shrink, so do not take the screening difference itself as the gain to find.
- **Do not add trials after seeing the result to judge again:** looking repeatedly finds differences that are not
  there. An interval across zero is the result. Finishing trials that an interrupted round left out is not
  adding trials.
- Adopt the candidate with the largest objective difference whose interval is above zero. If
  none is above zero, say that no candidate was shown to beat the baseline and report the best
  one with its interval.
- A candidate built from confirmation results needs a new, unused confirmation seed.

## Skipping confirmation

Skip confirmation only when the screening interval leaves no doubt about the direction and the
size: the end of the interval closest to zero is itself large (for example at least about 10% of
the baseline objective). Evie: −2,800万 with an interval of −3,094万 to −2,371万
against a baseline of 1億1,580万, so confirmation was skipped. Always state the skip and the reason
in the report.

## Candidates that cannot be separated

When two candidates overlap so that neither is clearly better, keep the one with fewer changes
from the start (fewer gear edits, no extra memory swap) and report the other as equivalent.
