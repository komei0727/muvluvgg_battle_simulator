#!/usr/bin/env bash
# `11_インフラストラクチャ設計.md`「Container契約」のUI image（apps/ui/Dockerfile）を
# buildし、Kubernetesで動かす前提（non-root、読み取り専用のルートfilesystem、
# `/healthz`）と配信の契約（CSP・埋め込み禁止・Cache-Control・security header・画像を含めない・
# 利用マニュアルの同梱）を
# ローカルのDockerで確かめる。`docker`が必要。
#
# `SMOKE_IMAGE`を渡すとbuildを省き、そのimageを検証する（release-images.ymlが
# pushする前のimageをそのまま検証するため）。
set -euo pipefail

cd "$(dirname "$0")/.."

IMAGE_TAG="${SMOKE_IMAGE:-muvluvgg-battle-simulator-ui:smoke-test}"
CONTAINER="muvluvgg-ui-smoke"
PORT=18090
BASE_URL="http://localhost:${PORT}"

# buildに時間がかかるため、必要なcommandが無ければ先に止める。EXIT trapの登録より
# 前に行い、container作成前の失敗で同名の（別の実行の）containerを消さないようにする。
for required_command in docker curl python3; do
  if ! command -v "$required_command" >/dev/null 2>&1; then
    echo "FAILED: required command not found: $required_command" >&2
    exit 1
  fi
done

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
# headerが無ければ空文字を返す。grepの不一致をそのまま返すと、pipefailとset -eで
# 理由を出さずにscriptが止まるため。
header_value() {
  local headers_file="$1"
  local name="$2"
  { grep -i "^${name}:" "$headers_file" || true; } | head -n1 | cut -d' ' -f2- | tr -d '\r'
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
  expect_header "$label" "X-Frame-Options" "DENY"
  # <meta>のCSPでは効かないframe-ancestorsだけをheaderで送る。他のdirectiveが
  # header側へ紛れ込んだら、<meta>が正本という方針が崩れるので失敗させる。
  expect_header "$label" "Content-Security-Policy" "frame-ancestors 'none'"
  local csp_count
  csp_count=$(grep -ci "^Content-Security-Policy:" "$WORK_DIR/${label}.headers" || true)
  if [ "$csp_count" != "1" ]; then
    fail "$label: expected exactly one Content-Security-Policy header, got $csp_count"
  fi
  expect_header "$label" "Server" "nginx"
}

# 文書のCSP <meta>を解析し、directiveを1行に1つ「小文字のdirective名 値…」の形で
# `$WORK_DIR/<label>.csp`へ書き出す。CSPの検査はすべてこの結果に対して行う。
# コメント内の<meta>を数えないよう、正規表現ではなくHTML parserで実際の要素を読む。
# directiveはCSPの構文解析（https://www.w3.org/TR/CSP3/#parse-serialized-policy）と
# 同じく`;`だけで区切り、改行を含む空白で分けた先頭語を小文字にしてdirective名とする。
# CSP <meta>が無い、またはcontentが空・欠落した<meta>があれば失敗させる。
parse_meta_csp() {
  local label="$1"
  local output
  if ! output=$(python3 -I - "$WORK_DIR/${label}.body" 2>&1 <<'PY'
import sys
from html.parser import HTMLParser

class MetaCsp(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.policies = []

    def handle_starttag(self, tag, attrs):
        if tag != "meta":
            return
        values = {name: value for name, value in attrs}
        if (values.get("http-equiv") or "").strip().lower() == "content-security-policy":
            self.policies.append(values.get("content"))

    handle_startendtag = handle_starttag

parser = MetaCsp()
with open(sys.argv[1], encoding="utf-8") as body:
    parser.feed(body.read())
parser.close()

if not parser.policies:
    print("no Content-Security-Policy <meta> found")
    sys.exit(1)
for policy in parser.policies:
    directives = [d.split() for d in (policy or "").split(";")]
    directives = [tokens for tokens in directives if tokens]
    if not directives:
        print("a Content-Security-Policy <meta> has an empty or missing content")
        sys.exit(1)
    for tokens in directives:
        print(" ".join([tokens[0].lower()] + tokens[1:]))
PY
  ); then
    fail "$label: $output"
  fi
  printf '%s\n' "$output" > "$WORK_DIR/${label}.csp"
}

# 解析したCSP <meta>に、`expected`と完全に一致するdirectiveがあることを確かめる。
expect_meta_csp_directive() {
  local label="$1"
  local expected="$2"
  if ! grep -qxF "$expected" "$WORK_DIR/${label}.csp"; then
    fail "$label: <meta> CSP must carry \"$expected\": $(tr '\n' ';' < "$WORK_DIR/${label}.csp")"
  fi
}

# <meta>のframe-ancestorsはブラウザに無視されるため、nginxのheaderだけで送る。
expect_meta_csp_without_frame_ancestors() {
  local label="$1"
  if grep -qE '^frame-ancestors( |$)' "$WORK_DIR/${label}.csp"; then
    fail "$label: <meta> CSP must not carry frame-ancestors (it is ignored in <meta>; nginx sends it)"
  fi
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

if [ -z "${SMOKE_IMAGE:-}" ]; then
  echo "== build (linux/amd64) =="
  docker build --platform linux/amd64 -f apps/ui/Dockerfile \
    --build-arg VITE_BUILD_REVISION=ui-smoke-test \
    -t "$IMAGE_TAG" .
else
  echo "== using prebuilt image $IMAGE_TAG =="
fi

echo "== image contains no unit/memory images =="
# 画像を含めない方針（手元のassets原本は.dockerignoreで除外する）。
# image全体を走査し、base imageを含めて.webpが1つも無いことを確かめる。
# 読み出しに失敗したまま「.webpなし」と判定しないよう、exportと一覧化を
# grepと別の段にし、どちらの失敗もそのままscriptを止める。
docker create --platform linux/amd64 --name "$CONTAINER" "$IMAGE_TAG" >/dev/null
docker export -o "$WORK_DIR/rootfs.tar" "$CONTAINER"
docker rm "$CONTAINER" >/dev/null
tar -tf "$WORK_DIR/rootfs.tar" > "$WORK_DIR/rootfs.list"
rm -f "$WORK_DIR/rootfs.tar"
if [ ! -s "$WORK_DIR/rootfs.list" ]; then
  fail "could not list the image filesystem"
fi
WEBP_FILES=$(grep -i '\.webp$' "$WORK_DIR/rootfs.list" || true)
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
# APIは同一オリジンの`/api/v1/*`で呼ぶため、`connect-src`は'self'だけになる。
parse_meta_csp "root"
expect_meta_csp_directive "root" "connect-src 'self'"
echo "OK: index.html CSP connect-src is 'self' only"
# frame-ancestors以外のCSPはindex.htmlの<meta>を正本にする（header側の中身は
# expect_common_headersが`frame-ancestors 'none'`だけであることを検査する）。
expect_meta_csp_without_frame_ancestors "root"

expect_status "index" "/index.html" 200
expect_common_headers "index"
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

# 利用マニュアルは`public/manual/`の静的ページとして同梱し、index.htmlと同じく
# 毎回再検証させる。アプリ本体のCSPは及ばないため、マニュアル自身が<meta>で持つ。
expect_status "manual" "/manual/index.html" 200
expect_common_headers "manual"
expect_header "manual" "Cache-Control" "no-cache"
if ! grep -q "利用マニュアル" "$WORK_DIR/manual.body"; then
  fail "/manual/index.html does not look like the user manual"
fi
parse_meta_csp "manual"
expect_meta_csp_directive "manual" "default-src 'none'"
expect_meta_csp_without_frame_ancestors "manual"
expect_status "manual-image" "/manual/images/02-overview.png" 200
expect_common_headers "manual-image"
echo "OK: the user manual and its screenshots are served under /manual/"

# 入口scriptの情報ログ（例: IPv6化のためconfを書き換えられない旨の`info:`）は
# 起動を妨げないので対象にしない。nginx自身のerror以上のlogだけを失敗とする。
# arm64機でamd64をQEMUで模擬するとLinux AIOのsyscallが無く`io_setup() failed`が
# 出るが、nginxはAIOなしで動き続け、native amd64（CI）では出ないため除く。
NGINX_ERRORS=$(docker logs "$CONTAINER" 2>&1 | grep -E '\[(emerg|alert|crit|error)\]' | grep -v 'io_setup() failed' || true)
if [ -n "$NGINX_ERRORS" ]; then
  fail "nginx logged errors: $NGINX_ERRORS"
fi

echo "== all UI container smoke checks passed =="
