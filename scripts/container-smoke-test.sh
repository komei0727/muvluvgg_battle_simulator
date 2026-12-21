#!/usr/bin/env bash
# `11_インフラストラクチャ設計.md`「Container契約」
# 「production imageはローカルcontainer testで、`PORT`の上書き、Catalog読込、
# Worker file解決、SIGTERM、non-root実行を検証する」を満たすlocal smoke test。
# `docker`が必要。`mise exec -- pnpm run validate-catalog`などと同様、
# CIやローカルから明示的に実行する（`mise run check`には含めない——
# Dockerを要求する`test:integration`/`test:e2e`/`test:load`と同じ扱い）。
#
# `SMOKE_IMAGE`を渡すとbuildを省き、そのimageを検証する（release-images.ymlが
# pushする前のimageをそのまま検証するため）。そのときは、imageへ注入した
# `ENGINE_REVISION`を`SMOKE_ENGINE_REVISION`で渡す。
set -euo pipefail

cd "$(dirname "$0")/.."

IMAGE_TAG="${SMOKE_IMAGE:-muvluvgg-battle-simulator-api:smoke-test}"
PROD_CONTAINER="muvluvgg-smoke-prod-catalog"
FIXTURE_CONTAINER="muvluvgg-smoke-fixture-catalog"
CANCEL_CONTAINER="muvluvgg-smoke-cancel"
REVISION_CONTAINER="muvluvgg-smoke-engine-revision"
PROD_PORT=18080
FIXTURE_PORT=18081
CANCEL_PORT=18082
REVISION_PORT=18083
FIXTURE_CATALOG_DIR="$(pwd)/apps/api/src/infrastructure/catalog/__fixtures__/runtime/valid/minimal"

# `11_インフラストラクチャ設計.md`「同一ユニット重複と最大編成人数を受理する」
# （`12_テスト戦略.md`End-to-Endテスト#5）。5対5・99ターン・DETAILEDは
# CANCEL_CONTAINERで複数件同時に投げるための「computeに数百msかかる」戦闘
# として使う（fixture Catalogの`UNIT_001`だけで構成できる。詳細は後段の
# `CANCEL_CONCURRENCY`まわりのコメント参照）。
LARGE_BATTLE_BODY='{
  "allyFormation": {
    "units": [
      { "unitDefinitionId": "UNIT_001", "position": { "column": 0, "row": "FRONT" } },
      { "unitDefinitionId": "UNIT_001", "position": { "column": 1, "row": "FRONT" } },
      { "unitDefinitionId": "UNIT_001", "position": { "column": 2, "row": "FRONT" } },
      { "unitDefinitionId": "UNIT_001", "position": { "column": 0, "row": "REAR" } },
      { "unitDefinitionId": "UNIT_001", "position": { "column": 1, "row": "REAR" } }
    ],
    "memoryDefinitionIds": []
  },
  "enemyFormation": {
    "units": [
      { "unitDefinitionId": "UNIT_001", "position": { "column": 0, "row": "FRONT" } },
      { "unitDefinitionId": "UNIT_001", "position": { "column": 1, "row": "FRONT" } },
      { "unitDefinitionId": "UNIT_001", "position": { "column": 2, "row": "FRONT" } },
      { "unitDefinitionId": "UNIT_001", "position": { "column": 0, "row": "REAR" } },
      { "unitDefinitionId": "UNIT_001", "position": { "column": 1, "row": "REAR" } }
    ],
    "memoryDefinitionIds": []
  },
  "turnLimit": 99,
  "options": { "logLevel": "DETAILED" }
}'

cleanup() {
  docker rm -f "$PROD_CONTAINER" "$FIXTURE_CONTAINER" "$CANCEL_CONTAINER" "$REVISION_CONTAINER" >/dev/null 2>&1 || true
}
trap cleanup EXIT

fail() {
  echo "FAILED: $1" >&2
  exit 1
}

wait_for_http() {
  local url="$1"
  local attempts=0
  until curl -sS -o /dev/null "$url" 2>/dev/null; do
    attempts=$((attempts + 1))
    if [ "$attempts" -ge 60 ]; then
      fail "timed out waiting for $url"
    fi
    sleep 0.5
  done
}

expect_status() {
  local label="$1"
  local url="$2"
  local expected="$3"
  local method="${4:-GET}"
  local actual
  actual=$(curl -sS -o /dev/null -X "$method" -w '%{http_code}' "$url")
  if [ "$actual" != "$expected" ]; then
    fail "$label: expected HTTP $expected, got $actual ($url)"
  fi
  echo "OK: $label -> $actual"
}

# ミリ秒精度のUnix epoch時刻を返す。macOS標準の`date`は`%N`（ナノ秒）を
# サポートせず秒精度しか取れないため、`mise exec -- node`の`Date.now()`を
# 使う（`CLAUDE.md`「node/pnpmはmise exec --を前置」——`docker`と並ぶ
# 既存の必須依存であり、新規の外部依存を追加しない）。
now_ms() {
  mise exec -- node -e 'process.stdout.write(String(Date.now()))'
}

# `docker inspect -f '{{.State.Running}}'`をpollし、`start_ms`（`docker kill`
# 直前に`now_ms`で取得した時刻）からの経過ミリ秒を返す。呼び出し時点を起点に
# すると、SIGTERM送信後の他の検証に費やした時間が計測から漏れるため、
# 呼び出し側が明示的に起点を渡す。pollループ自体は`safety_timeout_iterations`
# （0.1s刻み）で無限ループを防ぐだけの安全網であり、実際の合否判定は
# 呼び出し側が返り値のミリ秒を`SHUTDOWN_GRACE_MS`と突き合わせて行う。
wait_for_stop_ms() {
  local container="$1"
  local start_ms="$2"
  local safety_timeout_iterations="$3"
  local iterations=0
  until [ "$(docker inspect -f '{{.State.Running}}' "$container" 2>/dev/null)" = "false" ]; do
    iterations=$((iterations + 1))
    if [ "$iterations" -ge "$safety_timeout_iterations" ]; then
      fail "$container did not stop within a reasonable time of SIGTERM (safety timeout)"
    fi
    sleep 0.1
  done
  echo $(( $(now_ms) - start_ms ))
}

# `docker logs -f --tail 0`で新規ログだけを非同期にwatchし始め、
# `LOG_WATCHER_PID`（グローバル）へwatcherのPIDを設定する（呼び出し側は
# `wait_for_log_match`でこのPIDを待つ）。`$(...)`コマンド置換でPIDを返すと
# 置換自体がsubshellを作り、その中で背景化したjobは呼び出し元shellの子で
# なくなって`wait`できなくなるため、あえてグローバル変数で受け渡す。
# 「backgroundで投げたPOSTが実際にFastifyへ到達した」ことを観測してから
# SIGTERMを送るための同期点として使う——同期なしでは、schedulerの都合で
# SIGTERMがPOSTのTCP acceptより先行し、接続拒否/resetで`set -e`ごとテストを
# 偶発的に落とす可能性がある。呼び出し側は、このwatcherがattachし終わる
# （`--tail 0`が「これ以降のログだけ」を意味するため、attach前に出たログは
# 拾えない）のを確実に待ってから対象のrequestを送ること。
start_log_watch() {
  local container="$1"
  local pattern="$2"
  # timeoutを使わずに実装するにあたり、`( docker logs -f | grep
  # -q -m1 )`を本shellの子subshellとして直接pipeすると（`set -euo pipefail`
  # 環境下）matchが一切通知されない現象を実機で確認した——`bash -c "..."`で
  # 新しいbashへ切り出すと安定して動く。原因を厳密に切り分けるより、動作
  # 確認済みの構成を維持する。
  ( bash -c "docker logs -f --tail 0 '$container' 2>&1 | grep -q -m1 '$pattern'" ) &
  LOG_WATCHER_PID=$!
}

# `timeout`（GNU coreutils）はmacOS標準に含まれないため使わず、`kill -0`
# によるpollだけでタイムアウトを実装する。マッチ成立時はwatcherの
# subshellが自然終了するため`kill -0`が失敗し、ループを抜けて`wait`で
# 終了コード（`grep -q -m1`の成否）を回収する。
wait_for_log_match() {
  local watcher_pid="$1"
  local description="$2"
  local timeout_seconds="$3"
  local iterations=0
  local max_iterations=$((timeout_seconds * 5))
  while kill -0 "$watcher_pid" 2>/dev/null; do
    iterations=$((iterations + 1))
    if [ "$iterations" -ge "$max_iterations" ]; then
      fail "did not observe $description within ${timeout_seconds}s"
    fi
    sleep 0.2
  done
  if ! wait "$watcher_pid"; then
    fail "did not observe $description in time"
  fi
}

# `GET /api/v1/evaluation-environment`の`engineRevision`を返す。大量試行APIと同じ設定で
# 開閉するため、`EVALUATION_ENDPOINT_ENABLED=true`で起動したcontainerに対して呼ぶ。
fetch_engine_revision() {
  local port="$1"
  local body
  body=$(curl -sS -f "http://localhost:${port}/api/v1/evaluation-environment") \
    || fail "GET /api/v1/evaluation-environment did not return 2xx on port $port"
  printf '%s' "$body" \
    | mise exec -- node -e 'let s="";process.stdin.on("data",(c)=>{s+=c}).on("end",()=>{process.stdout.write(JSON.parse(s).engineRevision??"")})'
}

# `engineRevision`を確かめるcontainerを起動し、readyになるまで待つ。
start_revision_container() {
  local image="$1"
  docker rm -f "$REVISION_CONTAINER" >/dev/null 2>&1 || true
  docker run -d --name "$REVISION_CONTAINER" -p "${REVISION_PORT}:8080" \
    -e PORT=8080 \
    -e CATALOG_PATH=/fixtures/catalog \
    -e EVALUATION_ENDPOINT_ENABLED=true \
    -v "${FIXTURE_CATALOG_DIR}:/fixtures/catalog:ro" \
    "$image" >/dev/null
  wait_for_http "http://localhost:${REVISION_PORT}/health/ready"
}

restart_revision_container() {
  docker restart "$REVISION_CONTAINER" >/dev/null
  wait_for_http "http://localhost:${REVISION_PORT}/health/ready"
}

if [ -z "${SMOKE_IMAGE:-}" ]; then
  # 注入した版が出ることを確かめるため、固定の値を渡してbuildする。
  EXPECTED_ENGINE_REVISION="smoke-test-engine-revision"
  UNPINNED_IMAGE_TAG="${IMAGE_TAG}-unpinned"
  echo "== build (linux/amd64) =="
  docker build --platform linux/amd64 \
    --build-arg "ENGINE_REVISION=${EXPECTED_ENGINE_REVISION}" -t "$IMAGE_TAG" .
  echo "== build without ENGINE_REVISION (linux/amd64, cached up to the last stage) =="
  docker build --platform linux/amd64 -t "$UNPINNED_IMAGE_TAG" .
else
  EXPECTED_ENGINE_REVISION="${SMOKE_ENGINE_REVISION:-}"
  UNPINNED_IMAGE_TAG=""
  if [ -z "$EXPECTED_ENGINE_REVISION" ]; then
    fail "SMOKE_ENGINE_REVISION must name the ENGINE_REVISION injected into $SMOKE_IMAGE"
  fi
  echo "== using prebuilt image $IMAGE_TAG =="
fi

echo "== run: the injected ENGINE_REVISION is served and survives a restart =="
start_revision_container "$IMAGE_TAG"
REVISION_BEFORE_RESTART=$(fetch_engine_revision "$REVISION_PORT")
if [ "$REVISION_BEFORE_RESTART" != "$EXPECTED_ENGINE_REVISION" ]; then
  fail "engineRevision: expected the injected '$EXPECTED_ENGINE_REVISION', got '$REVISION_BEFORE_RESTART'"
fi
echo "OK: GET /api/v1/evaluation-environment -> engineRevision $REVISION_BEFORE_RESTART"
restart_revision_container
REVISION_AFTER_RESTART=$(fetch_engine_revision "$REVISION_PORT")
if [ "$REVISION_AFTER_RESTART" != "$EXPECTED_ENGINE_REVISION" ]; then
  fail "engineRevision changed across a restart: '$REVISION_BEFORE_RESTART' -> '$REVISION_AFTER_RESTART'"
fi
echo "OK: engineRevision unchanged after a container restart"

if [ -n "$UNPINNED_IMAGE_TAG" ]; then
  # 値を渡さないbuildは空の`ENV`を残さず（残すと起動エラー）、起動ごとの値になる。
  start_revision_container "$UNPINNED_IMAGE_TAG"
  UNPINNED_REVISION=$(fetch_engine_revision "$REVISION_PORT")
  case "$UNPINNED_REVISION" in
    unresolved+boot.*) ;;
    *) fail "engineRevision without ENGINE_REVISION: expected unresolved+boot.<id>, got '$UNPINNED_REVISION'" ;;
  esac
  echo "OK: a build without ENGINE_REVISION starts and serves $UNPINNED_REVISION"
fi
docker rm -f "$REVISION_CONTAINER" >/dev/null

echo "== run: baked-in production Catalog (SHUTDOWN_GRACE_MS=8000, matches the production config) =="
docker run -d --name "$PROD_CONTAINER" -p "${PROD_PORT}:8080" \
  -e PORT=8080 \
  -e WORKER_MAX_QUEUE=1 \
  -e SHUTDOWN_GRACE_MS=8000 \
  -e CORS_ALLOWED_ORIGINS=https://komei0727.github.io \
  "$IMAGE_TAG" >/dev/null

RUN_USER=$(docker exec "$PROD_CONTAINER" whoami)
if [ "$RUN_USER" = "root" ]; then
  fail "container must not run as root (got: $RUN_USER)"
fi
echo "OK: container runs as non-root user ($RUN_USER)"

wait_for_http "http://localhost:${PROD_PORT}/health/live"
expect_status "GET /health/live (injected PORT, 0.0.0.0 bind)" "http://localhost:${PROD_PORT}/health/live" 200
expect_status "GET /health/ready (Catalog + Worker warm-up succeeded)" "http://localhost:${PROD_PORT}/health/ready" 200
expect_status "GET /api/v1/battle-simulation-catalog (baked-in Catalog resolves)" \
  "http://localhost:${PROD_PORT}/api/v1/battle-simulation-catalog" 200
expect_status "GET /openapi.json (always public)" "http://localhost:${PROD_PORT}/openapi.json" 200
expect_status "GET /docs (Swagger UI disabled in production)" "http://localhost:${PROD_PORT}/docs" 404

echo "== SIGTERM: readiness stops serving immediately, total stop time <= SHUTDOWN_GRACE_MS(8s) + margin =="
# `shutdown.ts`「ステップ3」はapp.close()を即座に呼び、Fastify(Node 18.2+)は
# 既定でidle keep-alive接続も強制close対象にする。そのため、SIGTERM後に
# 「新しいTCP接続」で`GET /health/ready`や`POST`を送ると、
# アプリケーションの`shutdownGate.isShuttingDown()`（503 CAPACITY_EXCEEDED、
# `build-server.test.ts`「API-CONTRACT-022」が`app.inject()`で決定的に検証
# 済み）へ到達する前に、listening socket自体のtear-downと競合して
# 接続拒否／resetになり得る——これは不具合ではなく「新しいリクエストを
# 受け付けない」ことの別の現れ方である。よってcontainer境界のsmoke testでは
# 「非200 or 接続失敗のどちらかに確実になる」ことだけを検証し、具体的な
# HTTP statusはアプリケーション層の既存契約テストに委ねる。「実行中だった
# リクエストが不完全な結果を200として返さない」ことは、後段の
# `CANCEL_CONTAINER`（実際に処理中の接続で検証、socket tear-downと競合しない）
# で確認する。
# 総停止時間はSIGTERM送信の直前から計測する（後続のreadiness確認に
# 費やした時間を漏らさないため——`wait_for_stop_ms`へ渡す）。
PROD_SIGTERM_SENT_AT_MS=$(now_ms)
docker kill --signal=SIGTERM "$PROD_CONTAINER" >/dev/null

READY_FAIL_ATTEMPTS=0
READY_STATUS=200
while [ "$READY_STATUS" = "200" ]; do
  READY_FAIL_ATTEMPTS=$((READY_FAIL_ATTEMPTS + 1))
  if [ "$READY_FAIL_ATTEMPTS" -gt 20 ]; then
    fail "GET /health/ready still returned 200 after SIGTERM (readiness did not stop serving immediately)"
  fi
  READY_STATUS=$(curl -sS -o /dev/null -w '%{http_code}' "http://localhost:${PROD_PORT}/health/ready" 2>/dev/null) || READY_STATUS="000"
done
echo "OK: GET /health/ready -> $READY_STATUS (not 200) within $READY_FAIL_ATTEMPTS attempt(s) of SIGTERM"

# 受け入れ条件は「SIGTERM後8秒以内」（`SHUTDOWN_GRACE_MS=8000`と一致）。
# 500msは`now_ms`自体の呼び出しコスト（`mise exec -- node`の起動）と
# pollループの粒度（0.1s）による計測誤差だけを許容する幅であり、
# 実際のgrace期間へ追加の猶予を与えるものではない。
PROD_STOP_BUDGET_MS=8500
SIGTERM_ELAPSED_MS=$(wait_for_stop_ms "$PROD_CONTAINER" "$PROD_SIGTERM_SENT_AT_MS" 150)
if [ "$SIGTERM_ELAPSED_MS" -gt "$PROD_STOP_BUDGET_MS" ]; then
  fail "container took ${SIGTERM_ELAPSED_MS}ms to stop after SIGTERM (budget: ${PROD_STOP_BUDGET_MS}ms = SHUTDOWN_GRACE_MS 8000ms + 500ms measurement margin)"
fi
EXIT_CODE=$(docker inspect -f '{{.State.ExitCode}}' "$PROD_CONTAINER")
if [ "$EXIT_CODE" != "0" ]; then
  fail "container exited with code $EXIT_CODE after SIGTERM (expected 0)"
fi
echo "OK: SIGTERM -> graceful exit 0 in ${SIGTERM_ELAPSED_MS}ms (budget: ${PROD_STOP_BUDGET_MS}ms)"

echo "== run: bind-mounted minimal Catalog fixture (selectable units) for an end-to-end simulation =="
docker run -d --name "$FIXTURE_CONTAINER" -p "${FIXTURE_PORT}:8080" \
  -e PORT=8080 \
  -e CATALOG_PATH=/fixtures/catalog \
  -e WORKER_MAX_QUEUE=1 \
  -v "${FIXTURE_CATALOG_DIR}:/fixtures/catalog:ro" \
  "$IMAGE_TAG" >/dev/null

wait_for_http "http://localhost:${FIXTURE_PORT}/health/ready"
expect_status "GET /health/ready (mounted Catalog resolves)" "http://localhost:${FIXTURE_PORT}/health/ready" 200

SIMULATION_STATUS=$(curl -sS -o /tmp/muvluvgg-smoke-simulation.json -w '%{http_code}' \
  -X POST "http://localhost:${FIXTURE_PORT}/api/v1/battle-simulations" \
  -H 'Content-Type: application/json' \
  -d '{
    "allyFormation": { "units": [{ "unitDefinitionId": "UNIT_001", "position": { "column": 0, "row": "FRONT" } }], "memoryDefinitionIds": [] },
    "enemyFormation": { "units": [{ "unitDefinitionId": "UNIT_001", "position": { "column": 0, "row": "FRONT" } }], "memoryDefinitionIds": [] },
    "turnLimit": 3
  }')
if [ "$SIMULATION_STATUS" != "200" ]; then
  fail "POST /api/v1/battle-simulations: expected HTTP 200, got $SIMULATION_STATUS ($(cat /tmp/muvluvgg-smoke-simulation.json))"
fi
echo "OK: POST /api/v1/battle-simulations -> 200 (compiled Worker resolved and executed a minimal battle)"
rm -f /tmp/muvluvgg-smoke-simulation.json

echo "== run: SHUTDOWN_GRACE_MS=0 + concurrent in-flight battles, to prove incomplete results are never returned as success =="
# `--cpuset-cpus=0`でNode/Piscinaの`os.availableParallelism()`を1に固定する
# （実測: single vCPUのcontainerでは`availableParallelism()`が1を返す）。
# `piscina`の既定`maxThreads`は`availableParallelism * 1.5`のため、これで
# 同時実行中Workerが高々1〜2本に制限される。5対5・99ターン・DETAILEDの
# 実戦闘を$CANCEL_CONCURRENCY件同時に投げれば、SIGTERM到達時点で残りは
# 確実にPiscinaのtask queueで「未開始」のまま待たされる——`shutdown.ts`
# 「ステップ4」の「未開始タスクを即座にキャンセルする」は計算速度と無関係に
# 常に成立するため、`grace=0`と組み合わせても「まだ実行中の1件」対「速い
# 計算がSIGTERM到達より先に終わる」という競合（実際に発生を確認済み）を
# 避け、「不完全な結果が200として返らない」ことを決定的に検証できる
# （`INT-WORKER-SHUTDOWN-001`のqueued-task assertionと同じ考え方を
# container境界で再現する）。
docker run -d --name "$CANCEL_CONTAINER" --cpuset-cpus="0" -p "${CANCEL_PORT}:8080" \
  -e PORT=8080 \
  -e CATALOG_PATH=/fixtures/catalog \
  -e SHUTDOWN_GRACE_MS=0 \
  -v "${FIXTURE_CATALOG_DIR}:/fixtures/catalog:ro" \
  "$IMAGE_TAG" >/dev/null
wait_for_http "http://localhost:${CANCEL_PORT}/health/ready"

CANCEL_CONCURRENCY=6
CANCEL_CURL_PIDS=()

# `--tail 0`は「watcher attach以降のログだけ」を意味するため、必ずPOSTを
# 送る前にwatcherを起動し、attachが完了するのを待ってからPOSTを送る
# （逆順だと、attach前にログ出力まで終わってしまい、watcherが恒久的に
# matchできずtimeoutまで無駄に待つ）。1件目の`incoming request`ログが
# 見えた時点で、残りも含めて既にFastifyへ到達している可能性が高いため、
# それ以上待たずただちにSIGTERMを送る。
start_log_watch "$CANCEL_CONTAINER" '"url":"/api/v1/battle-simulations"'
CANCEL_LOG_WATCHER_PID="$LOG_WATCHER_PID"
sleep 0.5

for i in $(seq 1 "$CANCEL_CONCURRENCY"); do
  curl -sS -o "/tmp/muvluvgg-smoke-cancelled-${i}.json" -w '%{http_code}' \
    -X POST "http://localhost:${CANCEL_PORT}/api/v1/battle-simulations" \
    -H 'Content-Type: application/json' \
    -d "$LARGE_BATTLE_BODY" > "/tmp/muvluvgg-smoke-cancelled-${i}.status" &
  CANCEL_CURL_PIDS+=("$!")
done

wait_for_log_match "$CANCEL_LOG_WATCHER_PID" "an in-flight battle request reaching Fastify" 10
CANCEL_SIGTERM_SENT_AT_MS=$(now_ms)
docker kill --signal=SIGTERM "$CANCEL_CONTAINER" >/dev/null

CANCEL_TRANSPORT_FAILURES=0
for pid in "${CANCEL_CURL_PIDS[@]}"; do
  wait "$pid" || CANCEL_TRANSPORT_FAILURES=$((CANCEL_TRANSPORT_FAILURES + 1))
done

CANCEL_EXECUTION_CANCELLED_COUNT=0
for i in $(seq 1 "$CANCEL_CONCURRENCY"); do
  status_file="/tmp/muvluvgg-smoke-cancelled-${i}.status"
  body_file="/tmp/muvluvgg-smoke-cancelled-${i}.json"
  status=$(cat "$status_file" 2>/dev/null || echo "")
  case "$status" in
    200)
      if ! grep -q '"result"' "$body_file" 2>/dev/null; then
        fail "battle #$i returned HTTP 200 without a complete result body (an incomplete result must never be reported as success): $(cat "$body_file" 2>/dev/null)"
      fi
      ;;
    503)
      if grep -q '"code":"EXECUTION_CANCELLED"' "$body_file" 2>/dev/null; then
        CANCEL_EXECUTION_CANCELLED_COUNT=$((CANCEL_EXECUTION_CANCELLED_COUNT + 1))
      fi
      ;;
    "" | 000)
      : # transport-level failure (connection reset/refused) — never a false
        # success either; already counted via CANCEL_TRANSPORT_FAILURES
      ;;
    *)
      fail "battle #$i: unexpected HTTP $status ($(cat "$body_file" 2>/dev/null))"
      ;;
  esac
  rm -f "$status_file" "$body_file"
done

# transport failure（接続拒否/reset）だけでは「Poolが未開始タスクを
# キャンセルした」ことを一度も観測できていない——`200`と誤認されない証跡には
# なるが、目的の検証としては不十分なため、少なくとも1件の明示的な
# `503 EXECUTION_CANCELLED`を必須とする。transport failureは補足情報として
# 件数だけ報告する。
if [ "$CANCEL_EXECUTION_CANCELLED_COUNT" -lt 1 ]; then
  fail "none of the $CANCEL_CONCURRENCY concurrent in-flight battles was explicitly force-cancelled as 503 EXECUTION_CANCELLED (expected at least one still-queued task to be rejected once SIGTERM arrived; got $CANCEL_TRANSPORT_FAILURES transport-level failure(s) only)"
fi
echo "OK: $CANCEL_EXECUTION_CANCELLED_COUNT/$CANCEL_CONCURRENCY concurrent in-flight battles -> 503 EXECUTION_CANCELLED at SIGTERM, none returned an incomplete result as 200 ($CANCEL_TRANSPORT_FAILURES transport-level failure(s), informational only)"

CANCEL_ELAPSED_MS=$(wait_for_stop_ms "$CANCEL_CONTAINER" "$CANCEL_SIGTERM_SENT_AT_MS" 100)
CANCEL_EXIT_CODE=$(docker inspect -f '{{.State.ExitCode}}' "$CANCEL_CONTAINER")
if [ "$CANCEL_EXIT_CODE" != "0" ]; then
  fail "container exited with code $CANCEL_EXIT_CODE after forced cancellation (expected 0)"
fi
echo "OK: SHUTDOWN_GRACE_MS=0 -> graceful exit 0 in ${CANCEL_ELAPSED_MS}ms"

echo "== all container smoke checks passed =="
