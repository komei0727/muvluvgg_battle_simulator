#!/usr/bin/env bash
# Prints `run_api=true|false` / `run_ui=true|false` for the commits
# BASE_SHA..HEAD_SHA. Which path belongs to which gate is decided in
# classify-changed-paths.mjs; this script only finds the changed paths.
set -euo pipefail

: "${HEAD_SHA:?HEAD_SHA is required}"
: "${MERGE_BASE_DIFF:?MERGE_BASE_DIFF is required}"
BASE_SHA="${BASE_SHA:-}"
ZERO_SHA="0000000000000000000000000000000000000000"

if [ -z "$BASE_SHA" ] || [ "$BASE_SHA" = "$ZERO_SHA" ] || ! git cat-file -e "$BASE_SHA" 2>/dev/null; then
  # New branch or an unresolvable base (force-push, history rewrite): fail
  # safe and run both gates rather than guess.
  echo "run_api=true"
  echo "run_ui=true"
  exit 0
fi

if [ "$MERGE_BASE_DIFF" = "true" ]; then
  range=("$BASE_SHA...$HEAD_SHA")
else
  range=("$BASE_SHA" "$HEAD_SHA")
fi

# quotePath=false: git otherwise quotes non-ASCII paths, and a quoted path
# matches no prefix. --no-renames: a file moved out of a workspace must be
# listed under its old path, too.
#
# Not piped into the classification: a diff that cannot be read must fail here.
# Read as an empty list, it would mean "nothing changed" and skip every gate.
changed_paths="$(git -c core.quotePath=false diff --name-only --no-renames "${range[@]}")"
node "$(dirname "${BASH_SOURCE[0]}")/classify-changed-paths.mjs" <<<"$changed_paths"
