#!/usr/bin/env bash
# release-images.ymlから、imageをpushする前に、pushする先のGHCRパッケージが
# 既に存在し、公開範囲がPrivateであることを確かめる。
#
# 公開リポジトリのworkflowが存在しないパッケージへpushすると、パッケージが
# Publicで作られる。そのため、パッケージは手元で先にPrivateで作っておき
# （運用手順「パッケージの初回作成」）、workflowには作らせない。Privateと
# 確かめられないとき（存在しない・Public・照会の失敗・応答を読めない）は
# pushさせずに非0で終わる。API・UIの片方だけがpushされないよう、両方を
# まとめて検査してから終わる。
#
# 判定:
# 1. `GITHUB_TOKEN`で`GET /users/<owner>/packages/container/<name>`を呼び、
#    `visibility`が`private`ならOK。それ以外の値・`visibility`が無い・JSONを
#    読めない・401/403/404以外のエラーはNG。
# 2. 1が401/403/404（`GITHUB_TOKEN`でこのAPIを呼べない）のときだけ、次の両方で
#    判定する。匿名の問い合わせだけでは「存在しない」と「Private」を区別できない
#    ため、認証した取得を必ず組み合わせる。
#    - `docker login`済みの認証で`<image>:placeholder`のmanifestを取得できる。
#    - 認証なしでは、GHCRが対象パッケージへのアクセスを拒否する（匿名tokenの発行か
#      manifestの取得が403で、エラーcodeがDENIEDだけ）。401・UNAUTHORIZED（認証の
#      失敗と区別できない）・レート制限・サーバーエラー・不正なtoken応答・Bearer
#      tokenの形でないtoken・`invalid_token`・拒否理由を読めない応答ではNG。
#
# 理由は`$GITHUB_STEP_SUMMARY`と`$PACKAGE_CHECK_REPORT`（あれば）へ書く。
#
# usage: check-package-private.sh <image> [<image>...]
#   image: ghcr.io/<owner>/<name>
set -euo pipefail

if [ "$#" -lt 1 ]; then
  echo "usage: $0 <image> [<image>...]" >&2
  exit 2
fi
: "${GITHUB_TOKEN:?GITHUB_TOKEN is required}"
summary_file="${GITHUB_STEP_SUMMARY:-/dev/null}"
report_file="${PACKAGE_CHECK_REPORT:-/dev/null}"
api_url="${GITHUB_API_URL:-https://api.github.com}"
placeholder_tag="placeholder"
manifest_accept="application/vnd.oci.image.index.v1+json,application/vnd.oci.image.manifest.v1+json,application/vnd.docker.distribution.manifest.list.v2+json,application/vnd.docker.distribution.manifest.v2+json"

work_dir=$(mktemp -d)
trap 'rm -rf "$work_dir"' EXIT

record() {
  echo "- $1" >> "$summary_file"
  echo "- $1" >> "$report_file"
  echo "$1" >&2
}

# HTTPのstatusだけを返す。接続できなかったときは000。
http_status() {
  local out="$1"
  shift
  local code
  if ! code=$(curl -sS -o "$out" -w '%{http_code}' "$@"); then
    code="000"
  fi
  case "$code" in
    [0-9][0-9][0-9]) echo "$code" ;;
    *) echo "000" ;;
  esac
}

# 401/403の応答が、この対象パッケージへのアクセスの拒否だと読み取れるかを
# 確かめる。拒否とみなすのは、403で、registryのエラーcodeが1つ以上あり、すべて
# `DENIED`のときだけ。
# - 401と`UNAUTHORIZED`は、クライアントの認証に失敗したことしか示さない
#   （Registry API仕様「Errors」）。匿名tokenの不備と区別できないので使わない。
# - `WWW-Authenticate`が`error="invalid_token"`／`"invalid_request"`を示す応答は、
#   tokenそのものの不備（RFC 6750 §3.1）なので使わない。
# - 拒否理由（エラーcode）が無い・読めない・他のcodeが混じる応答も使わない。
# 結果は理由の文字列をstdoutへ出し、拒否と読み取れたときだけ0で終わる。
explicit_denial() {
  local code="$1" headers="$2" body="$3"
  local challenge
  challenge=$(grep -i '^www-authenticate:' "$headers" 2> /dev/null || true)
  if [[ "$challenge" =~ error=\"?(invalid_token|invalid_request) ]]; then
    echo "HTTP ${code}、${BASH_REMATCH[1]}"
    return 1
  fi
  case "$code" in
    403) ;;
    401)
      echo "HTTP 401、認証の失敗と区別できない"
      return 1
      ;;
    *)
      echo "HTTP ${code}"
      return 1
      ;;
  esac
  if jq -e 'any(.errors[]?; .code == "UNAUTHORIZED")' "$body" > /dev/null 2>&1; then
    echo "HTTP ${code}、UNAUTHORIZEDは認証の失敗と区別できない"
    return 1
  fi
  if ! jq -e '(.errors | type == "array" and length > 0)
      and all(.errors[]; .code == "DENIED")' "$body" > /dev/null 2>&1; then
    echo "HTTP ${code}、拒否理由を確認できない"
    return 1
  fi
  echo "HTTP ${code} DENIED"
}

# 認証あり・なしのmanifest取得で判定する（APIを呼べないときの代替）。
check_by_manifest() {
  local image="$1" owner="$2" name="$3"
  local ref="${image}:${placeholder_tag}"
  if ! docker buildx imagetools inspect "$ref" > /dev/null 2>&1; then
    record "NG \`${image}\`: パッケージAPIを呼べず、認証しても\`${ref}\`を取得できない（パッケージが存在しないか、\`${placeholder_tag}\`タグが無い）"
    return 1
  fi

  # 認証なしの取得は、GHCRが明示的に拒否した（401/403）ときだけ「取得できない」と
  # みなす。レート制限・サーバーエラー・不正なtoken応答は、公開範囲を判定できて
  # いないのでNGにする。tokenなしのmanifest照会はPublicでも401になるため行わない。
  local token_body="${work_dir}/${name}.token.json" token_headers="${work_dir}/${name}.token.headers"
  local token_code anon_token reason
  token_code=$(http_status "$token_body" -D "$token_headers" \
    "https://ghcr.io/token?scope=repository:${owner}/${name}:pull&service=ghcr.io")
  case "$token_code" in
    200) ;;
    401 | 403)
      if ! reason=$(explicit_denial "$token_code" "$token_headers" "$token_body"); then
        record "NG \`${image}\`: 認証なしの取得を確かめられない（tokenの発行が${reason}）"
        return 1
      fi
      record "OK \`${image}\`: 認証すれば取得でき、認証なしではtokenの発行を拒否される（${reason}）"
      return 0
      ;;
    000)
      record "NG \`${image}\`: 認証なしの取得を確かめられない（tokenの取得に接続できない）"
      return 1
      ;;
    *)
      record "NG \`${image}\`: 認証なしの取得を確かめられない（tokenの取得がHTTP ${token_code}）"
      return 1
      ;;
  esac
  if ! anon_token=$(jq -er '.token | strings' "$token_body" 2> /dev/null); then
    record "NG \`${image}\`: 認証なしの取得を確かめられない（tokenの応答を読めない）"
    return 1
  fi
  # RFC 6750 §2.1のb64token。空白だけ・区切り文字入りの値は送らない。
  if [[ ! "$anon_token" =~ ^[A-Za-z0-9._~+/-]+=*$ ]]; then
    record "NG \`${image}\`: 認証なしの取得を確かめられない（tokenがBearer tokenの形ではない）"
    return 1
  fi

  local manifest_body="${work_dir}/${name}.manifest" manifest_headers="${work_dir}/${name}.manifest.headers"
  local manifest_code
  manifest_code=$(http_status "$manifest_body" -D "$manifest_headers" -H "Accept: ${manifest_accept}" \
    -H "Authorization: Bearer ${anon_token}" \
    "https://ghcr.io/v2/${owner}/${name}/manifests/${placeholder_tag}")
  case "$manifest_code" in
    401 | 403)
      if ! reason=$(explicit_denial "$manifest_code" "$manifest_headers" "$manifest_body"); then
        record "NG \`${image}\`: 認証なしの取得を確かめられない（manifestの取得が${reason}）"
        return 1
      fi
      record "OK \`${image}\`: 認証すれば取得でき、認証なしでは取得を拒否される（${reason}）"
      ;;
    200)
      record "NG \`${image}\`: 認証なしで\`${ref}\`を取得できる（Publicの可能性）"
      return 1
      ;;
    000)
      record "NG \`${image}\`: 認証なしの取得を確かめられない（registryに接続できない）"
      return 1
      ;;
    *)
      record "NG \`${image}\`: 認証なしの取得を確かめられない（manifestの取得がHTTP ${manifest_code}）"
      return 1
      ;;
  esac
}

check_image() {
  local image="$1"
  local path="${image#ghcr.io/}"
  if [ "$path" = "$image" ] || [[ ! "$path" =~ ^[^/]+/[^/:@]+$ ]]; then
    record "NG \`${image}\`: ghcr.io/<owner>/<name>の形ではない"
    return 1
  fi
  local owner="${path%%/*}" name="${path#*/}"

  local body="${work_dir}/${name}.package.json" code
  code=$(http_status "$body" \
    -H "Accept: application/vnd.github+json" \
    -H "Authorization: Bearer ${GITHUB_TOKEN}" \
    -H "X-GitHub-Api-Version: 2022-11-28" \
    "${api_url}/users/${owner}/packages/container/${name}")

  case "$code" in
    200) ;;
    401 | 403 | 404)
      echo "package API returned HTTP ${code} for ${image}; falling back to manifest checks" >&2
      check_by_manifest "$image" "$owner" "$name"
      return
      ;;
    000)
      record "NG \`${image}\`: パッケージAPIに接続できない"
      return 1
      ;;
    *)
      record "NG \`${image}\`: パッケージAPIがHTTP ${code}を返した"
      return 1
      ;;
  esac

  local visibility
  if ! visibility=$(jq -er 'if type == "object" then .visibility else error("not an object") end | strings' "$body" 2> /dev/null); then
    record "NG \`${image}\`: パッケージAPIの応答から\`visibility\`を読めない"
    return 1
  fi
  if [ "$visibility" != "private" ]; then
    record "NG \`${image}\`: 公開範囲が\`${visibility}\`（privateではない）"
    return 1
  fi
  record "OK \`${image}\`: 公開範囲はprivate"
}

echo "### GHCR package visibility" >> "$summary_file"
failed=0
for image in "$@"; do
  check_image "$image" || failed=1
done
exit "$failed"
