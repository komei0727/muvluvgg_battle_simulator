#!/usr/bin/env bash
# release-images.ymlから、build・smoke test済みのlocal imageを、渡した
# すべてのタグでpushする。
#
# - タグを1つpushするたびに、`$GITHUB_STEP_SUMMARY`へすぐ記録する。後の処理が
#   失敗しても、registryに残ったタグがsummaryから分かるようにするため。push直後に
#   registryへdigestを照会し、照会に失敗したら「digest未確認」と記録して止める。
# - すべてのタグのpushが成功し、同じdigestを指すときだけ`digest=sha256:...`を
#   stdoutへ書く（$GITHUB_OUTPUTへそのまま追記できる形）。release.jsonは
#   このdigestがあるときだけ作られる。
#
# usage: push-image.sh <image> <tag>...
set -euo pipefail

if [ "$#" -lt 2 ]; then
  echo "usage: $0 <image> <tag>..." >&2
  exit 2
fi
image="$1"
shift
summary_file="${GITHUB_STEP_SUMMARY:-/dev/null}"

# 1つのタグをpushし、registry上のdigestを返す。`$(...)`の中では`set -e`が
# 効かないため、失敗は明示的にreturnし、呼び出し側でも`|| exit 1`で止める。
push_tag() {
  local ref="$1"
  local digest
  docker push "$ref" >&2 || return 1
  if ! digest=$(docker buildx imagetools inspect "$ref" --format '{{json .Manifest}}' | jq -r '.digest'); then
    digest=""
  fi
  case "$digest" in
    sha256:*) ;;
    *)
      echo "- pushed \`${ref}\` → digest未確認（registryへの照会に失敗）" >> "$summary_file"
      echo "could not resolve the pushed digest of ${ref} (got: ${digest})" >&2
      return 1
      ;;
  esac
  echo "- pushed \`${ref}\` → \`${digest}\`" >> "$summary_file"
  echo "$digest"
}

first_tag="$1"
first_digest=""
for tag in "$@"; do
  digest=$(push_tag "${image}:${tag}") || exit 1
  first_digest="${first_digest:-$digest}"
  if [ "$digest" != "$first_digest" ]; then
    echo "${image}: tags ${first_tag} (${first_digest}) and ${tag} (${digest}) point to different digests" >&2
    exit 1
  fi
done

echo "digest=${first_digest}"
