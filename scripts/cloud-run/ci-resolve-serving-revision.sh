#!/usr/bin/env bash
# CI: 今100% trafficを受けているrevisionと、そのimageのdigest・engineRevisionを調べる。
# 手動再deploy（redeploy-cloud-run.yml）は、このdigestから新revisionを作る。
# mainの最新には進めないため、rollback中にキーを更新しても、戻す前の版は復活しない。
#
# 稼働中のURLへは問い合わせない。アクセスキーの更新中は、起動済みのinstanceが古いキーを
# 持ったままなので、GitHubに登録した新しいキーでは401になる。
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
REVISION_JSON="$(gcloud run revisions describe "$REVISION_NAME" \
  --region="$REGION" \
  --project="$PROJECT_ID" \
  --format=json)"
RESOLVED_IMAGE="$(jq -r '.status.imageDigest // empty' <<< "$REVISION_JSON")"
IMAGE_DIGEST="${RESOLVED_IMAGE##*@}"
if [[ ! "$IMAGE_DIGEST" =~ ^sha256:[0-9a-f]{64}$ ]]; then
  echo "ERROR: revision '$REVISION_NAME' のimage digestを特定できませんでした（受け取った値: '$RESOLVED_IMAGE'）" >&2
  exit 1
fi
# ラベルは配備のときに付ける（cloud-run-manifest.ts）。無い版はこの仕組みより前のもので、
# imageもengineRevisionを返さない。そのときは値を比べず、同じdigestのimageが動いたことを
# ci-deploy-candidate.shが確かめる。
ENGINE_REVISION="$(jq -r '.metadata.labels["engine-revision"] // empty' <<< "$REVISION_JSON")"
if [ -z "$ENGINE_REVISION" ]; then
  echo "NOTE: revision '$REVISION_NAME' にengineRevisionのラベルがないため、imageのdigestで一致を確かめます。" >&2
fi
# 再デプロイは設定も引き継ぐ。統計実行を閉じて配備した版では、smoke testでも呼ばない。
EVALUATION_ENABLED="$(jq -r 'any(.spec.containers[0].env[]?;
  .name == "EVALUATION_ENDPOINT_ENABLED" and .value == "true")' <<< "$REVISION_JSON")"

echo "REVISION_NAME=$REVISION_NAME"
echo "IMAGE_DIGEST=$IMAGE_DIGEST"
echo "ENGINE_REVISION=$ENGINE_REVISION"
echo "EVALUATION_ENABLED=$EVALUATION_ENABLED"
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  {
    echo "revision_name=$REVISION_NAME"
    echo "image_digest=$IMAGE_DIGEST"
    echo "engine_revision=$ENGINE_REVISION"
    echo "evaluation_enabled=$EVALUATION_ENABLED"
  } >> "$GITHUB_OUTPUT"
fi
