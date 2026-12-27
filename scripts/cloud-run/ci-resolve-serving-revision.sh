#!/usr/bin/env bash
# CI: 今100% trafficを受けているrevisionと、そのimageのdigestを調べる。
# 手動再deploy（redeploy-cloud-run.yml）は、このdigestから新revisionを作る。
# mainの最新には進めないため、rollback中にキーを更新しても、戻す前の版は復活しない。
set -euo pipefail

source "$(cd "$(dirname "$0")" && pwd)/common.sh"
require_command gcloud
require_command mise
require_command jq

SERVICE_JSON="$(gcloud run services describe "$SERVICE" \
  --region="$REGION" \
  --project="$PROJECT_ID" \
  --format=json)"
REVISION_NAME="$(mise exec -- pnpm --filter api exec tsx \
  "$REPO_ROOT/apps/api/src/infrastructure/deploy/resolve-current-revision-cli.ts" <<< "$SERVICE_JSON")"
if [ -z "$REVISION_NAME" ]; then
  echo "ERROR: 現在100% trafficを受けているrevisionを特定できませんでした。" >&2
  exit 1
fi

# `status.imageDigest`は`<image>@sha256:...`。manifestへtagで書いたrevisionでも、
# 実際に動いているimageを指す。
RESOLVED_IMAGE="$(gcloud run revisions describe "$REVISION_NAME" \
  --region="$REGION" \
  --project="$PROJECT_ID" \
  --format='value(status.imageDigest)')"
IMAGE_DIGEST="${RESOLVED_IMAGE##*@}"
if [[ ! "$IMAGE_DIGEST" =~ ^sha256:[0-9a-f]{64}$ ]]; then
  echo "ERROR: revision '$REVISION_NAME' のimage digestを特定できませんでした（受け取った値: '$RESOLVED_IMAGE'）" >&2
  exit 1
fi
SERVICE_URL="$(jq -er '.status.url' <<< "$SERVICE_JSON")"

echo "REVISION_NAME=$REVISION_NAME"
echo "IMAGE_DIGEST=$IMAGE_DIGEST"
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  {
    echo "revision_name=$REVISION_NAME"
    echo "image_digest=$IMAGE_DIGEST"
    echo "service_url=$SERVICE_URL"
  } >> "$GITHUB_OUTPUT"
fi
