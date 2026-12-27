#!/usr/bin/env bash
# CI: 現在稼働中のrevisionへtrafficを100%固定したまま、新revisionを0%traffic・
# `candidate` tag付きで作成する。
# `gcloud run services replace`は`--no-traffic`を持たないため、manifest自体の
# `spec.traffic`で新revisionへ0%を宣言し、traffic切替の隙間を作らない。
set -euo pipefail

source "$(cd "$(dirname "$0")" && pwd)/common.sh"
require_command gcloud
require_command jq
require_command mise

# tagは後から別のimageへ動かせる。smoke testを通ったimageそのものを配置するため、
# digest以外は受け付けない。
if [[ ! "${IMAGE_DIGEST:-}" =~ ^sha256:[0-9a-f]{64}$ ]]; then
  echo "ERROR: IMAGE_DIGESTにsha256:<64桁>を設定してください（受け取った値: '${IMAGE_DIGEST:-}'）" >&2
  exit 1
fi
IMAGE="${API_IMAGE}@${IMAGE_DIGEST}"

# リリースでは値が必ず分かるため、空なら渡し忘れとして止める。再デプロイでは、ラベルを
# 付ける前に配備した版から始めるときだけ空になる。
DEPLOY_TRIGGER="${DEPLOY_TRIGGER:-push}"
export DEPLOY_TRIGGER
ENGINE_REVISION="${ENGINE_REVISION:-}"
if [ "$DEPLOY_TRIGGER" != "redeploy" ] && [ -z "$ENGINE_REVISION" ]; then
  echo "ERROR: ENGINE_REVISIONを設定してください" >&2
  exit 1
fi

MANIFEST_TEMPLATE="$REPO_ROOT/deploy/cloud-run/service.json"
RENDERED_MANIFEST="$(mktemp "${TMPDIR:-/tmp}/muvluvgg-cloud-run-candidate.json.XXXXXX")"
CURRENT_SERVICE_JSON="$(mktemp "${TMPDIR:-/tmp}/muvluvgg-cloud-run-current-service.json.XXXXXX")"
DESCRIBE_STDERR="$(mktemp "${TMPDIR:-/tmp}/muvluvgg-cloud-run-describe-stderr.XXXXXX")"
SERVING_REVISION_JSON="$(mktemp "${TMPDIR:-/tmp}/muvluvgg-cloud-run-serving-revision.json.XXXXXX")"
trap 'rm -f "$RENDERED_MANIFEST" "$CURRENT_SERVICE_JSON" "$DESCRIBE_STDERR" "$SERVING_REVISION_JSON"' EXIT

TRAFFIC_TAG="${TRAFFIC_TAG:-candidate}"

print_deploy_context
echo "IMAGE=$IMAGE"

if ! gcloud run services describe "$SERVICE" \
  --region="$REGION" \
  --project="$PROJECT_ID" \
  --format=json > "$CURRENT_SERVICE_JSON" 2>"$DESCRIBE_STDERR"; then
  echo '{}' > "$CURRENT_SERVICE_JSON"
  echo "WARNING: gcloud run services describe failed for service '$SERVICE':" >&2
  cat "$DESCRIBE_STDERR" >&2
fi

echo "== resolve current production revision =="
# `status.latestReadyRevisionName`は使わない——失敗して一度もpromoteされて
# いないcandidateもReadyになり得るため、次回deployでそれへtraffic 100%を
# 誤って固定してしまう。`status.traffic`の
# percent===100 revisionだけを正とする（`resolveCurrentRevisionName`）。
PREVIOUS_REVISION_NAME="$(mise exec -- pnpm --filter api exec tsx \
  "$REPO_ROOT/apps/api/src/infrastructure/deploy/resolve-current-revision-cli.ts" \
  < "$CURRENT_SERVICE_JSON")"

# serviceは作成済みで、CIは更新だけを行う。describeの失敗（上記WARNING）を
# 「初回deploy」とみなすと、smoke testを通っていない新revisionへ即100% trafficを
# 流してしまうため、fail closedでここを停止する。
if [ -z "$PREVIOUS_REVISION_NAME" ]; then
  echo "ERROR: 現在100% trafficを受けている既存revisionを特定できませんでした。" >&2
  echo "       describe自体が失敗した場合は上記WARNINGを確認してください。成功している場合は、" >&2
  echo "       service '$SERVICE' のtrafficが1つのrevisionへ100%向いているかを確認してください。" >&2
  exit 1
fi
echo "PREVIOUS_REVISION_NAME=$PREVIOUS_REVISION_NAME"

# 再実行（-a<回数>）と手動再deploy（DEPLOY_TRIGGER=redeploy、-r<実行番号>）では
# 必ず別の名前にする。名前が同じだとCloud Runは既存の（起動に失敗したものを
# 含む）revisionを返すだけで、更新したsecretを読み直さない（revision-name.ts）。
REVISION_NAME="$(COMMIT_SHA="${COMMIT_SHA:-${GITHUB_SHA:-}}" SERVICE="$SERVICE" \
  IMAGE_DIGEST="$IMAGE_DIGEST" \
  mise exec -- pnpm --filter api exec tsx \
  "$REPO_ROOT/apps/api/src/infrastructure/deploy/resolve-revision-name-cli.ts")"
echo "REVISION_NAME=$REVISION_NAME"

echo "== resolve current stable-previous tag (preserved across this deploy attempt) =="
# `services replace`はspec.traffic全体をこのdeployの新しいdesired stateとして
# 適用するため、既存のstable-previous tagをmanifestへ明示的に含めないと、
# deploy attempt（成功・失敗いずれでも）ごとに失われてしまう。
STABLE_PREVIOUS_REVISION_NAME="$(TAG_NAME=stable-previous mise exec -- pnpm --filter api exec tsx \
  "$REPO_ROOT/apps/api/src/infrastructure/deploy/resolve-tagged-revision-cli.ts" \
  < "$CURRENT_SERVICE_JSON")"
echo "STABLE_PREVIOUS_REVISION_NAME=${STABLE_PREVIOUS_REVISION_NAME:-<none>}"

# 再デプロイは設定も稼働中の版から引き継ぐ。mainの雛形を使うと、ロールバック中に
# 古いimageと新しい設定という、確かめていない組み合わせを作ってしまう。
SERVING_REVISION_PATH=""
if [ "$DEPLOY_TRIGGER" = "redeploy" ]; then
  gcloud run revisions describe "$PREVIOUS_REVISION_NAME" \
    --region="$REGION" \
    --project="$PROJECT_ID" \
    --format=json > "$SERVING_REVISION_JSON"
  SERVING_REVISION_PATH="$SERVING_REVISION_JSON"
fi

echo "== render Cloud Run manifest (candidate at 0% traffic) =="
MANIFEST_TEMPLATE_PATH="$MANIFEST_TEMPLATE" \
  IMAGE="$IMAGE" \
  REVISION_NAME="$REVISION_NAME" \
  PREVIOUS_REVISION_NAME="$PREVIOUS_REVISION_NAME" \
  STABLE_PREVIOUS_REVISION_NAME="$STABLE_PREVIOUS_REVISION_NAME" \
  TRAFFIC_TAG="$TRAFFIC_TAG" \
  ENGINE_REVISION="$ENGINE_REVISION" \
  SERVING_REVISION_PATH="$SERVING_REVISION_PATH" \
  RUNTIME_SERVICE_ACCOUNT_EMAIL="$RUNTIME_SERVICE_ACCOUNT_EMAIL" \
  mise exec -- pnpm --filter api exec tsx "$REPO_ROOT/apps/api/src/infrastructure/deploy/render-cloud-run-manifest-cli.ts" \
  > "$RENDERED_MANIFEST"

echo "== deploy candidate revision =="
# unauthenticated invocation (allUsers -> roles/run.invoker) はservice単位のIAM
# policyであり、revisionをまたいで維持される。設定済みなのでここでは繰り返さない
# （deploy用service accountへrun.services.setIamPolicyを与えずに済む）。
gcloud run services replace "$RENDERED_MANIFEST" \
  --region="$REGION" \
  --project="$PROJECT_ID"

# 再デプロイは「同じimageを動かし直す」ことが約束なので、実際に動いたimageで確かめる。
# engineRevisionを返さない古いimageでは、これが版の一致を確かめる唯一の手段になる。
if [ "$DEPLOY_TRIGGER" = "redeploy" ]; then
  CANDIDATE_IMAGE="$(gcloud run revisions describe "$REVISION_NAME" \
    --region="$REGION" \
    --project="$PROJECT_ID" \
    --format=json | jq -r '.status.imageDigest // empty')"
  if [ "${CANDIDATE_IMAGE##*@}" != "$IMAGE_DIGEST" ]; then
    echo "ERROR: revision '$REVISION_NAME' のimageが稼働中の版と一致しません（'$CANDIDATE_IMAGE'）" >&2
    exit 1
  fi
  echo "OK: 稼働中の版と同じimageを動かしています"
fi

CANDIDATE_URL="$(gcloud run services describe "$SERVICE" \
  --region="$REGION" \
  --project="$PROJECT_ID" \
  --format=json | TRAFFIC_TAG="$TRAFFIC_TAG" mise exec -- node --input-type=module -e '
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const service = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const target = (service.status?.traffic ?? []).find((t) => t.tag === process.env.TRAFFIC_TAG);
    if (!target?.url) {
      console.error(`ERROR: no traffic target tagged "${process.env.TRAFFIC_TAG}"`);
      process.exit(1);
    }
    process.stdout.write(target.url);
  ')"

if [ -z "$CANDIDATE_URL" ]; then
  echo "ERROR: could not resolve candidate URL for tag '$TRAFFIC_TAG'" >&2
  exit 1
fi

echo
echo "REVISION_NAME=$REVISION_NAME"
echo "PREVIOUS_REVISION_NAME=$PREVIOUS_REVISION_NAME"
echo "CANDIDATE_URL=$CANDIDATE_URL"

if [ -n "${GITHUB_OUTPUT:-}" ]; then
  {
    echo "revision_name=$REVISION_NAME"
    echo "previous_revision_name=$PREVIOUS_REVISION_NAME"
    echo "candidate_url=$CANDIDATE_URL"
  } >> "$GITHUB_OUTPUT"
fi

echo "NEXT: candidate URLへsmoke testを実行し、成功したらci-promote-traffic.shでtrafficを切り替えてください。"
