#!/usr/bin/env bash
# このリリースより新しいリリースが、すでに本番を変えていたら失敗する。
#
# 本番を変えるjobは1つの待ち行列（concurrency group `production-deploy`）で1つずつ
# 動くが、並ぶ順は待ち始めた順で、commitの順とは限らない。また、古いrunの失敗したjobは
# いつでも再実行できる。どちらの場合も、古い版で上書きする前にここで止める。
#
# 新旧はrun番号で比べる（mainへのpushごとに増え、再実行しても変わらない）。
# GitHubへ問い合わせられないときも失敗し、デプロイしない。
set -euo pipefail

: "${GH_TOKEN:?GH_TOKENが必要です}"
: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORYが必要です}"
: "${GITHUB_RUN_NUMBER:?GITHUB_RUN_NUMBERが必要です}"

# 本番を変えるstepの名前。workflowの側と一致することをテストで確かめている。
CHANGING_STEPS='["Promote candidate revision to 100% traffic", "Deploy UI and Worker to Cloudflare"]'
PAGE_SIZE=100

runs="$(gh api "repos/${GITHUB_REPOSITORY}/actions/workflows/release-images.yml/runs?branch=main&event=push&per_page=${PAGE_SIZE}")"

# 一覧は新しい順。自分の番号まで届かないなら、確かめられないrunが残っている。
reached="$(jq --argjson me "$GITHUB_RUN_NUMBER" 'any(.workflow_runs[]; .run_number <= $me)' <<<"$runs")"
if [ "$reached" != "true" ]; then
  echo "ERROR: more than ${PAGE_SIZE} newer releases exist; this one is too old to deploy" >&2
  exit 1
fi

newer="$(jq -r --argjson me "$GITHUB_RUN_NUMBER" \
  '.workflow_runs[] | select(.run_number > $me) | "\(.id) \(.run_number)"' <<<"$runs")"

while read -r id number; do
  [ -n "$id" ] || continue
  # filter=all: 再実行で置き換わる前の回に本番を変えていても見落とさない。
  jobs="$(gh api "repos/${GITHUB_REPOSITORY}/actions/runs/${id}/jobs?filter=all&per_page=${PAGE_SIZE}")"
  # 失敗・取り消しで終わったstepも、本番を変えた後かもしれないので数える。
  changed="$(jq --argjson names "$CHANGING_STEPS" '
    any(.jobs[].steps[]?;
      (.name | IN($names[]))
      and (.status == "in_progress" or (.conclusion != null and .conclusion != "skipped")))' <<<"$jobs")"
  if [ "$changed" = "true" ]; then
    echo "ERROR: release run #${number} is newer and has already changed production." >&2
    echo "Nothing was deployed. To go back to an older version, use the rollback in docs/運用手順.md." >&2
    exit 1
  fi
done <<<"$newer"

echo "No newer release has changed production"
