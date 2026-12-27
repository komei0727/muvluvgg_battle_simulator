#!/usr/bin/env bash
# 公開URLでhealth・Catalog・OpenAPI・Swagger・認証・CORSを確認する。次の環境変数を
# 渡すと、その項目も確認する。
#
#   SMOKE_SIMULATION_BODY_FILE  最小の戦闘のrequest body
#   SMOKE_EVALUATION_BODY_FILE  少ない試行数の統計実行のrequest body
#   EXPECTED_ENGINE_REVISION    `GET /api/v1/evaluation-environment`が返すべき値
set -euo pipefail

source "$(cd "$(dirname "$0")" && pwd)/common.sh"
require_command curl
require_command gcloud
require_command grep
require_command jq

SERVICE_URL="${SERVICE_URL:-$(gcloud run services describe "$SERVICE" \
  --region="$REGION" \
  --project="$PROJECT_ID" \
  --format='value(status.url)')}"

if [ -z "$SERVICE_URL" ]; then
  echo "ERROR: Cloud Run service URL could not be resolved" >&2
  exit 1
fi

# `/api/v1/*`はアクセスキーを要求する（10_API設計.md「認証」）。CIは
# REQUIRE_API_ACCESS_KEY=trueを渡し、secret未登録のまま「キーなしで401」を
# 素通りさせない。手動実行で認証有効化前のrevisionを見る場合は未設定のまま使える。
if [ "${REQUIRE_API_ACCESS_KEY:-false}" = "true" ] && [ -z "${API_ACCESS_KEY:-}" ]; then
  echo "ERROR: API_ACCESS_KEY is required (REQUIRE_API_ACCESS_KEY=true) but is empty" >&2
  exit 1
fi
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/muvluvgg-smoke.XXXXXX")"
trap 'rm -rf "$WORK_DIR"' EXIT
CORS_PREFLIGHT_HEADERS="$WORK_DIR/cors-preflight-headers"
CORS_GET_HEADERS="$WORK_DIR/cors-get-headers"
API_AUTH_ARGS=()
if [ -n "${API_ACCESS_KEY:-}" ]; then
  API_AUTH_ARGS=(-H "Authorization: Bearer ${API_ACCESS_KEY}")
fi

expect_status() {
  local label="$1"
  local url="$2"
  local expected="$3"
  local actual
  actual="$(curl -sS -o /dev/null -w '%{http_code}' ${API_AUTH_ARGS[@]+"${API_AUTH_ARGS[@]}"} "$url")"
  if [ "$actual" != "$expected" ]; then
    echo "ERROR: $label expected HTTP $expected, got $actual ($url)" >&2
    exit 1
  fi
  echo "OK: $label -> HTTP $actual"
}

echo "SERVICE_URL=$SERVICE_URL"
echo "== public endpoint smoke tests =="
expect_status "GET /health/live" "$SERVICE_URL/health/live" 200
expect_status "GET /health/ready" "$SERVICE_URL/health/ready" 200
expect_status "GET Catalog" "$SERVICE_URL/api/v1/battle-simulation-catalog" 200
expect_status "GET OpenAPI" "$SERVICE_URL/openapi.json" 200
expect_status "Swagger UI is disabled" "$SERVICE_URL/docs" 404

if [ -n "${API_ACCESS_KEY:-}" ]; then
  echo "== access key smoke test =="
  # キーを付けたrequestの成功だけでは、認証が無効なrevision（secret未注入）でも
  # 通ってしまう。キーなしで401になることを直接確かめる。
  UNAUTHENTICATED_STATUS="$(curl -sS -o /dev/null -w '%{http_code}' \
    "$SERVICE_URL/api/v1/battle-simulation-catalog")"
  if [ "$UNAUTHENTICATED_STATUS" != "401" ]; then
    echo "ERROR: GET Catalog without an access key expected HTTP 401, got $UNAUTHENTICATED_STATUS" >&2
    exit 1
  fi
  echo "OK: GET Catalog without an access key -> HTTP 401"
fi

if [ -n "${EXPECTED_ENGINE_REVISION:-}" ]; then
  echo "== engine revision smoke test =="
  # 別のimageを配置していないこと、`ENGINE_REVISION`がimageに入っていることを確かめる。
  # 値が変わると、分析ツールの探索を途中から再開できなくなる。
  ENVIRONMENT_STATUS="$(curl -sS -o "$WORK_DIR/environment.json" -w '%{http_code}' \
    ${API_AUTH_ARGS[@]+"${API_AUTH_ARGS[@]}"} "$SERVICE_URL/api/v1/evaluation-environment")"
  ENGINE_REVISION="$(jq -r '.engineRevision // empty' "$WORK_DIR/environment.json" 2>/dev/null || true)"
  if [ "$ENVIRONMENT_STATUS" != "200" ] || [ "$ENGINE_REVISION" != "$EXPECTED_ENGINE_REVISION" ]; then
    echo "ERROR: engineRevision expected $EXPECTED_ENGINE_REVISION, got '$ENGINE_REVISION' (HTTP $ENVIRONMENT_STATUS)" >&2
    exit 1
  fi
  echo "OK: engineRevision -> $ENGINE_REVISION"
else
  echo "SKIP: engine revision（EXPECTED_ENGINE_REVISION未指定）"
fi

echo "== CORS preflight smoke test =="
curl -sS -o /dev/null -D "$CORS_PREFLIGHT_HEADERS" -X OPTIONS \
  "$SERVICE_URL/api/v1/battle-simulations" \
  -H 'Origin: https://komei0727.github.io' \
  -H 'Access-Control-Request-Method: POST' \
  -H 'Access-Control-Request-Headers: Content-Type, Authorization'

if ! grep -Eiq '^access-control-allow-origin:[[:space:]]*https://komei0727\.github\.io[[:space:]]*$' "$CORS_PREFLIGHT_HEADERS"; then
  echo "ERROR: expected GitHub Pages Access-Control-Allow-Origin header on preflight" >&2
  cat "$CORS_PREFLIGHT_HEADERS" >&2
  exit 1
fi
echo "OK: CORS preflight (OPTIONS) allows https://komei0727.github.io"

# preflightだけでなく、実際のcross-origin GETでもAccess-Control-Allow-Origin
# が付くことを確認する（preflightはbrowserが送るrequestそのものではない）。
curl -sS -o /dev/null -D "$CORS_GET_HEADERS" ${API_AUTH_ARGS[@]+"${API_AUTH_ARGS[@]}"} \
  "$SERVICE_URL/api/v1/battle-simulation-catalog" \
  -H 'Origin: https://komei0727.github.io'

if ! grep -Eiq '^access-control-allow-origin:[[:space:]]*https://komei0727\.github\.io[[:space:]]*$' "$CORS_GET_HEADERS"; then
  echo "ERROR: expected GitHub Pages Access-Control-Allow-Origin header on an actual GET" >&2
  cat "$CORS_GET_HEADERS" >&2
  exit 1
fi
echo "OK: CORS actual GET (Catalog) allows https://komei0727.github.io"

if [ -n "${SMOKE_SIMULATION_BODY_FILE:-}" ]; then
  if [ ! -f "$SMOKE_SIMULATION_BODY_FILE" ]; then
    echo "ERROR: SMOKE_SIMULATION_BODY_FILE does not exist: $SMOKE_SIMULATION_BODY_FILE" >&2
    exit 1
  fi
  echo "== battle simulation smoke test (with GitHub Pages Origin, actual cross-origin POST) =="
  CORS_POST_HEADERS="$WORK_DIR/cors-post-headers"
  SIMULATION_STATUS="$(curl -sS -o "$WORK_DIR/simulation.json" -D "$CORS_POST_HEADERS" -w '%{http_code}' \
    -X POST "$SERVICE_URL/api/v1/battle-simulations" \
    ${API_AUTH_ARGS[@]+"${API_AUTH_ARGS[@]}"} \
    -H 'Content-Type: application/json' \
    -H 'Origin: https://komei0727.github.io' \
    --data-binary "@$SMOKE_SIMULATION_BODY_FILE")"
  if [ "$SIMULATION_STATUS" != "200" ]; then
    echo "ERROR: simulation expected HTTP 200, got $SIMULATION_STATUS" >&2
    cat "$WORK_DIR/simulation.json" >&2
    exit 1
  fi
  if ! grep -Eiq '^access-control-allow-origin:[[:space:]]*https://komei0727\.github\.io[[:space:]]*$' "$CORS_POST_HEADERS"; then
    echo "ERROR: expected GitHub Pages Access-Control-Allow-Origin header on the actual POST" >&2
    cat "$CORS_POST_HEADERS" >&2
    exit 1
  fi
  echo "OK: battle simulation -> HTTP 200, CORS allows https://komei0727.github.io"
else
  echo "SKIP: battle simulation（SMOKE_SIMULATION_BODY_FILE未指定）"
fi

if [ -n "${SMOKE_EVALUATION_BODY_FILE:-}" ]; then
  if [ ! -f "$SMOKE_EVALUATION_BODY_FILE" ]; then
    echo "ERROR: SMOKE_EVALUATION_BODY_FILE does not exist: $SMOKE_EVALUATION_BODY_FILE" >&2
    exit 1
  fi
  echo "== battle evaluation smoke test =="
  EVALUATION_STATUS="$(curl -sS -o "$WORK_DIR/evaluation.json" -w '%{http_code}' \
    -X POST "$SERVICE_URL/api/v1/battle-evaluations" \
    ${API_AUTH_ARGS[@]+"${API_AUTH_ARGS[@]}"} \
    -H 'Content-Type: application/json' \
    --data-binary "@$SMOKE_EVALUATION_BODY_FILE")"
  # 期限に達しても200で部分結果を返すため、全試行が終わったことも確かめる。
  if [ "$EVALUATION_STATUS" != "200" ] || ! jq -e '.partial == false' "$WORK_DIR/evaluation.json" >/dev/null; then
    echo "ERROR: evaluation expected HTTP 200 with every run completed, got $EVALUATION_STATUS" >&2
    cat "$WORK_DIR/evaluation.json" >&2
    exit 1
  fi
  echo "OK: battle evaluation -> HTTP 200, every run completed"
else
  echo "SKIP: battle evaluation（SMOKE_EVALUATION_BODY_FILE未指定）"
fi
