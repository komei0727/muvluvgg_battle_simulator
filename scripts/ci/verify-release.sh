#!/usr/bin/env bash
# release.jsonが記録したAPI・UIのdigestが、いまregistryにある
# `<image>:<commit SHA>`のdigestと一致するかを確かめる（運用手順「パッケージの
# 公開範囲の確認」の再登録で、古い試行のrelease.jsonを使わないため）。
#
# fileの読み取り・JSONの解釈・registryへの照会のどれかが失敗するか、値が
# 有効なsha256 digestでなければ、OKを出さずに非0で終わる。両方のimageが
# 一致したときだけ`OK <name> <digest>`を出して0で終わる。
# registryへの照会には、`read:packages`のtokenで`docker login ghcr.io`しておく。
#
# usage: verify-release.sh <release.json>
set -euo pipefail

if [ "$#" -ne 1 ]; then
  echo "usage: $0 <release.json>" >&2
  exit 2
fi
release_file="$1"
image_prefix="ghcr.io/komei0727/muvluvgg-battle-simulator"
digest_pattern='^sha256:[0-9a-f]{64}$'

fail() {
  echo "NG: $1" >&2
  exit 1
}

[ -s "$release_file" ] || fail "${release_file} does not exist or is empty"
commit=$(jq -er '.commit' "$release_file") || fail "cannot read .commit from ${release_file}"
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || fail "commit is not a full SHA: ${commit}"

for name in api ui; do
  image="${image_prefix}-${name}"
  ref=$(jq -er ".images.${name}" "$release_file") || fail "cannot read .images.${name} from ${release_file}"
  [ "${ref%@*}" = "$image" ] || fail "${name}: unexpected image in release.json: ${ref}"
  want="${ref#*@}"
  [[ "$want" =~ $digest_pattern ]] || fail "${name}: release.json has no sha256 digest: ${ref}"

  got=$(docker buildx imagetools inspect "${image}:${commit}" --format '{{json .Manifest}}' | jq -er '.digest') \
    || fail "${name}: cannot resolve ${image}:${commit} in the registry"
  [[ "$got" =~ $digest_pattern ]] || fail "${name}: registry returned no sha256 digest: ${got}"

  [ "$want" = "$got" ] || fail "${name}: release.json=${want} but registry=${got} (stale release.json?)"
  echo "OK ${name} ${got}"
done
