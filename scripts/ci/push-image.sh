#!/usr/bin/env bash
# release-images.ymlから、build・smoke test済みのlocal imageをpushする。
#
# - pushしたら`$GITHUB_STEP_SUMMARY`へすぐ記録する。後の処理が失敗しても、registryに
#   残ったタグがsummaryから分かるようにするため。digestを照会できなければ
#   「digest未確認」と記録して止める。
# - 配備はdigestで行うため、digestが分かったときだけ`digest=sha256:...`を
#   stdoutへ書く（$GITHUB_OUTPUTへそのまま追記できる形）。
#
# usage: push-image.sh <image>:<tag>
set -euo pipefail

if [ "$#" -ne 1 ]; then
  echo "usage: $0 <image>:<tag>" >&2
  exit 2
fi
ref="$1"
summary_file="${GITHUB_STEP_SUMMARY:-/dev/null}"

docker push "$ref" >&2
if ! digest=$(docker buildx imagetools inspect "$ref" --format '{{json .Manifest}}' | jq -r '.digest'); then
  digest=""
fi
case "$digest" in
  sha256:*) ;;
  *)
    echo "- pushed \`${ref}\` → digest未確認（registryへの照会に失敗）" >> "$summary_file"
    echo "could not resolve the pushed digest of ${ref} (got: ${digest})" >&2
    exit 1
    ;;
esac
echo "- pushed \`${ref}\` → \`${digest}\`" >> "$summary_file"
echo "digest=${digest}"
