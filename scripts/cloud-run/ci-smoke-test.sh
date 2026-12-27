#!/usr/bin/env bash
# CI: SERVICE_URLのCatalogから最小の戦闘のrequestを組み立て、04-smoke-test.shを実行する。
# requestを組み立てられないときは失敗させ、戦闘の確認を黙ってskipしない。
#
#   SMOKE_EVALUATION=true  少ない試行数の統計実行も確認する
set -euo pipefail

source "$(cd "$(dirname "$0")" && pwd)/common.sh"
require_command curl
require_command mise

: "${SERVICE_URL:?SERVICE_URLを設定してください}"
: "${API_ACCESS_KEY:?API_ACCESS_KEYを設定してください（production environmentのsecret）}"

REQUEST_DIR="$(mktemp -d "${TMPDIR:-/tmp}/muvluvgg-smoke-request.XXXXXX")"
trap 'rm -rf "$REQUEST_DIR"' EXIT

build_request() {
  mise exec -- pnpm --filter api exec tsx \
    "$REPO_ROOT/apps/api/src/infrastructure/deploy/build-simulation-smoke-request-cli.ts" "$@" \
    < "$REQUEST_DIR/catalog.json"
}

curl -fsS -o "$REQUEST_DIR/catalog.json" -H "Authorization: Bearer $API_ACCESS_KEY" \
  "$SERVICE_URL/api/v1/battle-simulation-catalog"
build_request > "$REQUEST_DIR/simulation.json"
export SMOKE_SIMULATION_BODY_FILE="$REQUEST_DIR/simulation.json"
if [ "${SMOKE_EVALUATION:-false}" = "true" ]; then
  build_request --evaluation > "$REQUEST_DIR/evaluation.json"
  export SMOKE_EVALUATION_BODY_FILE="$REQUEST_DIR/evaluation.json"
fi

REQUIRE_API_ACCESS_KEY=true "$SCRIPT_DIR/04-smoke-test.sh"

if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "catalog_revision=$(jq -r '.catalogRevision' "$REQUEST_DIR/catalog.json")" >> "$GITHUB_OUTPUT"
fi
