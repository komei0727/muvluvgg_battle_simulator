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
# 判定: `GITHUB_TOKEN`で`GET /users/<owner>/packages/container/<name>`を呼び、
# 200で`visibility`が`private`のときだけOK。それ以外の値・`visibility`が無い・
# JSONを読めない・404（存在しない）・401/403（読めない）・その他のエラー・
# 接続の失敗はNG。release jobと同じ権限の`GITHUB_TOKEN`で、両パッケージが
# privateと読め、存在しない名前は404になることを実際のworkflowで確かめてある。
# 匿名でのregistryへの照会は判定に使わない（GHCRは存在しない名前にも拒否を
# 返し、Privateでは401 UNAUTHORIZEDを返すため、「存在しない」「Private」
# 「認証の失敗」を区別できない）。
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
    404)
      record "NG \`${image}\`: パッケージAPIがHTTP 404を返した（パッケージが存在しないか、このリポジトリに権限が無い）"
      return 1
      ;;
    401 | 403)
      record "NG \`${image}\`: パッケージAPIがHTTP ${code}を返した（\`GITHUB_TOKEN\`でパッケージを読めない）"
      return 1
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
