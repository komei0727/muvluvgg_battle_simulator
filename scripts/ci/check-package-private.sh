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
#    - 認証なしでは、GHCRが明示的に拒否する（匿名tokenの発行かmanifestの取得が
#      401/403）。レート制限・サーバーエラー・不正なtoken応答ではNG。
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
  local token_body="${work_dir}/${name}.token.json" token_code anon_token
  token_code=$(http_status "$token_body" "https://ghcr.io/token?scope=repository:${owner}/${name}:pull&service=ghcr.io")
  case "$token_code" in
    200) ;;
    401 | 403)
      record "OK \`${image}\`: 認証すれば取得でき、認証なしではtokenの発行を拒否される（HTTP ${token_code}）"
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
  if ! anon_token=$(jq -er '.token | strings | select(length > 0)' "$token_body" 2> /dev/null); then
    record "NG \`${image}\`: 認証なしの取得を確かめられない（tokenの応答を読めない）"
    return 1
  fi

  local manifest_body="${work_dir}/${name}.manifest" manifest_code
  manifest_code=$(http_status "$manifest_body" -H "Accept: ${manifest_accept}" \
    -H "Authorization: Bearer ${anon_token}" \
    "https://ghcr.io/v2/${owner}/${name}/manifests/${placeholder_tag}")
  case "$manifest_code" in
    401 | 403)
      record "OK \`${image}\`: 認証すれば取得でき、認証なしでは取得を拒否される（HTTP ${manifest_code}）"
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
