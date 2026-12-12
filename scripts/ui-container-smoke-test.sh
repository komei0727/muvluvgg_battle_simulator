#!/usr/bin/env bash
# `11_インフラストラクチャ設計.md`「Container契約」のUI image（apps/ui/Dockerfile）を
# buildし、Kubernetesで動かす前提（non-root、読み取り専用のルートfilesystem、
# `/healthz`）と配信の契約（CSP・Cache-Control・security header・画像を含めない）を
# ローカルのDockerで確かめる。`docker`が必要。
set -euo pipefail

cd "$(dirname "$0")/.."

IMAGE_TAG="muvluvgg-battle-simulator-ui:smoke-test"
CONTAINER="muvluvgg-ui-smoke"
PORT=18090
BASE_URL="http://localhost:${PORT}"
# 実在しないoriginでよい。CSPの`connect-src`へ静的に展開されることだけを確かめる。
API_ORIGIN="https://api.ui-smoke-test.invalid"
BUILD_REVISION="ui-smoke-test"

WORK_DIR="$(mktemp -d)"
cleanup() {
  docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

fail() {
  echo "FAILED: $1" >&2
  exit 1
}

# `curl -D`で取った応答headerから1つ取り出す（header名は大文字小文字を区別しない）。
header_value() {
  local headers_file="$1"
  local name="$2"
  grep -i "^${name}:" "$headers_file" | head -n1 | cut -d' ' -f2- | tr -d '\r'
}

# path へGETし、status・header・本文を `$WORK_DIR/<label>.{headers,body}` へ保存する。
fetch() {
  local label="$1"
  local path="$2"
  curl -sS -o "$WORK_DIR/${label}.body" -D "$WORK_DIR/${label}.headers" -w '%{http_code}' "${BASE_URL}${path}"
}

expect_status() {
  local label="$1"
  local path="$2"
  local expected="$3"
  local actual
  actual=$(fetch "$label" "$path")
  if [ "$actual" != "$expected" ]; then
    fail "GET $path: expected HTTP $expected, got $actual"
  fi
  echo "OK: GET $path -> $actual"
}

expect_header() {
  local label="$1"
  local name="$2"
  local expected="$3"
  local actual
  actual=$(header_value "$WORK_DIR/${label}.headers" "$name")
  if [ "$actual" != "$expected" ]; then
    fail "$label: expected '$name: $expected', got '$name: $actual'"
  fi
}

# 全応答に付けるsecurity headerと、version番号を出さないServer header。
expect_common_headers() {
  local label="$1"
  expect_header "$label" "X-Content-Type-Options" "nosniff"
  expect_header "$label" "Referrer-Policy" "strict-origin-when-cross-origin"
  expect_header "$label" "Server" "nginx"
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

echo "== build (linux/amd64) =="
docker build --platform linux/amd64 -f apps/ui/Dockerfile \
  --build-arg VITE_API_BASE_URL="$API_ORIGIN" \
  --build-arg VITE_BUILD_REVISION="$BUILD_REVISION" \
  -t "$IMAGE_TAG" .

echo "== image contains no unit/memory images =="
# 画像を含めない方針（手元のassets原本は.dockerignoreで除外する）。
# image全体を走査し、base imageを含めて.webpが1つも無いことを確かめる。
docker create --platform linux/amd64 --name "$CONTAINER" "$IMAGE_TAG" >/dev/null
WEBP_FILES=$(docker export "$CONTAINER" | tar -tf - | grep -i '\.webp$' || true)
docker rm "$CONTAINER" >/dev/null
if [ -n "$WEBP_FILES" ]; then
  fail "image must not contain .webp files: $WEBP_FILES"
fi
echo "OK: no .webp files in the image"

echo "== run: read-only root filesystem, writable /tmp only =="
docker run -d --platform linux/amd64 --name "$CONTAINER" --read-only --tmpfs /tmp -p "${PORT}:8080" "$IMAGE_TAG" >/dev/null
wait_for_http "${BASE_URL}/healthz"

RUN_UID=$(docker exec "$CONTAINER" id -u)
if [ "$RUN_UID" = "0" ]; then
  fail "container must not run as root (uid 0)"
fi
echo "OK: container runs as non-root uid $RUN_UID"

expect_status "healthz" "/healthz" 200
expect_common_headers "healthz"

expect_status "root" "/" 200
expect_common_headers "root"
expect_header "root" "Cache-Control" "no-cache"
if ! grep -q "connect-src 'self' ${API_ORIGIN};" "$WORK_DIR/root.body"; then
  fail "index.html CSP connect-src does not contain the API origin $API_ORIGIN"
fi
echo "OK: index.html CSP connect-src contains $API_ORIGIN"
# CSPはindex.htmlの<meta>を正本にし、nginxからは重ねて送らない。
if [ -n "$(header_value "$WORK_DIR/root.headers" "Content-Security-Policy")" ]; then
  fail "nginx must not send a Content-Security-Policy header (index.html <meta> is the source of truth)"
fi

expect_status "index" "/index.html" 200
expect_header "index" "Cache-Control" "no-cache"

ASSET_PATH=$(grep -o '/assets/[^"]*\.js' "$WORK_DIR/root.body" | head -n1)
if [ -z "$ASSET_PATH" ]; then
  fail "index.html references no hashed /assets/*.js bundle"
fi
expect_status "asset" "$ASSET_PATH" 200
expect_common_headers "asset"
expect_header "asset" "Cache-Control" "public, max-age=31536000, immutable"
echo "OK: hashed asset $ASSET_PATH is cached as immutable"

# 存在しないassetを長期cacheさせない。security headerはerror応答にも付ける。
expect_status "missing-asset" "/assets/does-not-exist.js" 404
expect_common_headers "missing-asset"
if [ -n "$(header_value "$WORK_DIR/missing-asset.headers" "Cache-Control")" ]; then
  fail "a missing asset must not be sent with Cache-Control"
fi

if docker logs "$CONTAINER" 2>&1 | grep -qi "read-only file system"; then
  fail "nginx tried to write outside /tmp: $(docker logs "$CONTAINER" 2>&1 | grep -i 'read-only file system')"
fi

echo "== all UI container smoke checks passed =="
