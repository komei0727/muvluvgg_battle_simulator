#!/usr/bin/env bash
# release-images.ymlから、build・smoke test済みのlocal imageを2つのタグで
# pushし、registryが返すdigestを`digest=sha256:...`としてstdoutへ書く
# （$GITHUB_OUTPUTへそのまま追記できる形）。2つのタグが別のdigestを指して
# いたら失敗させる——release.jsonへ書くdigestが、pushしたタグのどちらとも
# 一致することを保証するため。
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

docker push "${image}:${sortable_tag}" >&2
docker push "${image}:${sha_tag}" >&2

sortable_digest=$(docker buildx imagetools inspect "${image}:${sortable_tag}" --format '{{json .Manifest}}' | jq -r '.digest')
sha_digest=$(docker buildx imagetools inspect "${image}:${sha_tag}" --format '{{json .Manifest}}' | jq -r '.digest')

case "$sha_digest" in
  sha256:*) ;;
  *)
    echo "could not resolve the pushed digest of ${image}:${sha_tag} (got: ${sha_digest})" >&2
    exit 1
    ;;
esac
if [ "$sortable_digest" != "$sha_digest" ]; then
  echo "${image}: tags ${sortable_tag} (${sortable_digest}) and ${sha_tag} (${sha_digest}) point to different digests" >&2
  exit 1
fi

echo "digest=${sha_digest}"
