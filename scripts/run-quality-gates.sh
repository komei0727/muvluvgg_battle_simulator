#!/usr/bin/env bash
# Canonical PR-level quality gate. Runs every check the PR CI
# (.github/workflows/pr.yml) runs. (The CI's changes job only decides which of
# them run; here all of them do.)
# Must be executed from the repository root.
#
#   bash scripts/run-quality-gates.sh            two lanes at the same time
#   bash scripts/run-quality-gates.sh --serial   one step at a time, output shown
#                                                as it comes, for investigation
#
# Prerequisites:
#   - Docker daemon running (test:container builds and smoke-tests the
#     production API image).
#   - Playwright Chromium is installed automatically before the checks
#     (on Linux with --with-deps, same as the PR CI).
#
# Platform note: ui:e2e:visual only runs on Linux — its screenshot
# baselines are Linux-only (apps/ui/e2e/visual-regression.spec.ts), so on
# other platforms the step is skipped here and left to the PR CI.
set -euo pipefail

# Steps are mise tasks, grouped like the CI jobs.
common=(format:check ci:test)
# The CI splits test:coverage into shards and merges their coverage; one run
# here covers the same tests and thresholds.
quality=(typecheck lint test:coverage check:circular check-ui-fixtures)
container=(test:container)
# These share apps/ui's build output and tsbuildinfo, so they stay in one lane.
# edge:smoke builds the UI itself: a local .env.local must not leak into the
# tested files.
ui=(
  ui:typecheck ui:lint ui:openapi:check ui:check:circular ui:test:coverage ui:build
  edge:typecheck edge:lint edge:test:coverage edge:smoke
  ui:e2e
)
if [[ "$(uname -s)" == "Linux" ]]; then
  ui+=(ui:e2e:visual)
  # Same as PR CI: install OS-level browser dependencies too.
  playwright_install=(playwright install --with-deps chromium)
else
  echo "skip: ui:e2e:visual (baselines are Linux-only; verified by the PR CI)" >&2
  playwright_install=(playwright install chromium)
fi

serial=false
case "${1:-}" in
  "") ;;
  --serial) serial=true ;;
  *)
    echo "error: unknown option: $1 (usage: run-quality-gates.sh [--serial])" >&2
    exit 2
    ;;
esac

if ! docker info >/dev/null 2>&1; then
  echo "error: Docker daemon is not available. test:container requires Docker;" >&2
  echo "       start Docker and re-run. (PR CI runs this gate — do not skip it.)" >&2
  exit 2
fi

log_dir="$(mktemp -d "${TMPDIR:-/tmp}/quality-gates.XXXXXX")"
running_pids=""

# run_lane <name> <step>...: runs the steps in order and stops at the first
# failure. Each step's output goes to its own log.
run_lane() {
  local lane="$1" step log started status
  shift
  # Without these, the lane would go on to the next step when the interrupted
  # one handles the signal and exits normally.
  trap 'exit 130' INT
  trap 'exit 143' TERM
  while (($# > 0)); do
    step="$1"
    shift
    log="$log_dir/${step//:/-}.log"
    started=$SECONDS
    status=0
    echo "[$lane] start $step"
    if $serial; then
      mise run "$step" 2>&1 | tee "$log" || status=$?
    else
      mise run "$step" >"$log" 2>&1 || status=$?
    fi
    if ((status != 0)); then
      printf 'FAIL     %4ss  %s (exit %s)\n' "$((SECONDS - started))" "$step" "$status" >>"$log_dir/$lane.summary"
      if (($# > 0)); then
        printf 'not run         %s\n' "$@" >>"$log_dir/$lane.summary"
      fi
      if ! $serial; then
        echo "[$lane] FAIL $step (exit $status), the end of $log:"
        tail -n 100 "$log"
      fi
      return 1
    fi
    printf 'ok       %4ss  %s\n' "$((SECONDS - started))" "$step" >>"$log_dir/$lane.summary"
    echo "[$lane] ok $step ($((SECONDS - started))s)"
  done
}

# Prints the PIDs that belong to what is running (the browser installation or the
# lanes): their process groups, every descendant, and those of the PIDs given as
# arguments. Some steps start servers in a process group of their own, which a
# signal to the lane does not reach.
running_processes() {
  ps -axo pid=,ppid=,pgid=,stat= | awk -v seeds="$running_pids $*" '
    BEGIN { n = split(seeds, list, " "); for (i = 1; i <= n; i++) seed[list[i]] = 1 }
    { pid[NR] = $1; ppid[NR] = $2; pgid[NR] = $3; stat[NR] = $4 }
    END {
      do {
        added = 0
        for (i = 1; i <= NR; i++) {
          if (!(pid[i] in found) && (pid[i] in seed || pgid[i] in seed || ppid[i] in found)) {
            found[pid[i]] = 1
            added = 1
          }
        }
      } while (added)
      for (i = 1; i <= NR; i++) if (pid[i] in found && stat[i] !~ /^Z/) printf "%s ", pid[i]
    }'
}

# SIGINT first, as with Ctrl-C: the tools and the container smoke test then clean
# up after themselves. The PIDs seen so far are kept, because a process whose
# parent is gone can no longer be found as a descendant.
stop_running() {
  trap '' INT TERM HUP
  [[ -n "$running_pids" ]] || return 0
  local signal attempt pids=""
  for signal in INT TERM KILL; do
    for ((attempt = 0; attempt < 20; attempt++)); do
      # shellcheck disable=SC2086
      pids="$(running_processes $pids)"
      [[ -n "$pids" ]] || return 0
      if ((attempt == 0)); then
        echo "stopping the running steps (SIG$signal)" >&2
        # shellcheck disable=SC2086
        kill -s "$signal" $pids 2>/dev/null || true
      fi
      sleep 0.5
    done
  done
  echo "warning: still running: $pids" >&2
}
trap stop_running EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

# Before the lanes: on Linux it uses apt and may prompt for sudo, which a lane
# cannot answer. It stays in this script's process group and keeps its stdin, so
# that it can use the terminal; waiting for it in the background lets the traps
# above run at once.
mise exec -- pnpm --filter ui exec "${playwright_install[@]}" <&0 &
running_pids=$!
wait "$running_pids"
running_pids=""

# Job control puts each lane in its own process group, named by its PID.
start_lane() {
  set -m
  run_lane "$@" </dev/null &
  lane_pid=$!
  set +m
  running_pids="$running_pids $lane_pid"
}

failed=false
if $serial; then
  start_lane all "${common[@]}" "${quality[@]}" "${container[@]}" "${ui[@]}"
  wait "$lane_pid" || failed=true
else
  # Vitest starts about as many workers as there are CPUs, and the two suites
  # run at the same time. The API suite takes longer, so it gets the larger share.
  # Asking Node, as Vitest does, counts only the CPUs this process may use;
  # getconf ignores CPU affinity.
  cpus="$(mise exec -- node -p 'os.availableParallelism()')"
  api_workers=$((cpus * 6 / 10 > 0 ? cpus * 6 / 10 : 1))
  ui_workers=$((cpus - api_workers > 0 ? cpus - api_workers : 1))
  # test:coverage and test:container must not overlap: the container build slows
  # the API tests down until they time out. Being in one lane guarantees it.
  VITEST_MAX_WORKERS=$api_workers start_lane api "${quality[@]}" "${container[@]}"
  api_pid=$lane_pid
  VITEST_MAX_WORKERS=$ui_workers start_lane ui "${common[@]}" "${ui[@]}"
  ui_pid=$lane_pid
  wait "$api_pid" || failed=true
  wait "$ui_pid" || failed=true
fi
running_pids=""

echo
for summary in "$log_dir"/*.summary; do
  echo "== $(basename "$summary" .summary)"
  cat "$summary"
done
echo "total ${SECONDS}s, logs: $log_dir"
if $failed; then
  echo "quality gates FAILED" >&2
  exit 1
fi
echo "quality gates passed"
