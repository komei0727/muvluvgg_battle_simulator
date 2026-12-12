#!/usr/bin/env bash
# release-images.ymlから、build・smoke test済みのlocal imageを2つのタグで
# pushする。
#
# - タグを1つpushするたびに、`$GITHUB_STEP_SUMMARY`へすぐ記録する。後の処理が
#   失敗しても、registryに残ったタグがsummaryから分かるようにするため。push直後に
#   registryへdigestを照会し、照会に失敗したら「digest未確認」と記録して止める。
# - 両方のタグのpushが成功し、同じdigestを指すときだけ`digest=sha256:...`を
#   stdoutへ書く（$GITHUB_OUTPUTへそのまま追記できる形）。release.jsonは
#   このdigestがあるときだけ作られる。
#
# usage: push-image.sh <image> <sortable-tag> <sha-tag>
set -euo pipefail

if [ "$#" -ne 3 ]; then
  echo "usage: $0 <image> <sortable-tag> <sha-tag>" >&2
  exit 2
fi
image="$1"
sortable_tag="$2"
sha_tag="$3"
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

sortable_digest=$(push_tag "${image}:${sortable_tag}") || exit 1
sha_digest=$(push_tag "${image}:${sha_tag}") || exit 1

if [ "$sortable_digest" != "$sha_digest" ]; then
  echo "${image}: tags ${sortable_tag} (${sortable_digest}) and ${sha_tag} (${sha_digest}) point to different digests" >&2
  exit 1
fi

echo "digest=${sha_digest}"
