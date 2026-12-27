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

# push: リリース。IMAGE_DIGESTのimageを、mainのservice.jsonの設定で配置する。
# redeploy: 手動再デプロイ。稼働中の版を複製する。imageも設定も入力では受け取らない。
DEPLOY_TRIGGER="${DEPLOY_TRIGGER:-push}"
export DEPLOY_TRIGGER
case "$DEPLOY_TRIGGER" in
  push)
    # tagは後から別のimageへ動かせる。smoke testを通ったimageそのものを配置するため、
    # digest以外は受け付けない。
    if [[ ! "${IMAGE_DIGEST:-}" =~ ^sha256:[0-9a-f]{64}$ ]]; then
      echo "ERROR: IMAGE_DIGESTにsha256:<64桁>を設定してください（受け取った値: '${IMAGE_DIGEST:-}'）" >&2
      exit 1
    fi
    : "${ENGINE_REVISION:?ENGINE_REVISIONを設定してください}"
    ;;
  redeploy) ;;
  *)
    echo "ERROR: DEPLOY_TRIGGERはpushかredeployにしてください（受け取った値: '$DEPLOY_TRIGGER'）" >&2
    exit 1
    ;;
esac

DEPLOY_SRC="$REPO_ROOT/apps/api/src/infrastructure/deploy"
run_deploy_cli() {
  local cli="$1"
  shift
  mise exec -- pnpm --filter api exec tsx "$DEPLOY_SRC/$cli" "$@"
}
describe_service() {
  gcloud run services describe "$SERVICE" --region="$REGION" --project="$PROJECT_ID" --format=json
}
describe_revision() {
  gcloud run revisions describe "$1" --region="$REGION" --project="$PROJECT_ID" --format=json
}

MANIFEST_TEMPLATE="$REPO_ROOT/deploy/cloud-run/service.json"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/muvluvgg-cloud-run-candidate.XXXXXX")"
trap 'rm -rf "$WORK_DIR"' EXIT
RENDERED_MANIFEST="$WORK_DIR/manifest.json"
CURRENT_SERVICE_JSON="$WORK_DIR/current-service.json"
CURRENT_REVISION_JSON="$WORK_DIR/current-revision.json"
CANDIDATE_SERVICE_JSON="$WORK_DIR/candidate-service.json"
CANDIDATE_REVISION_JSON="$WORK_DIR/candidate-revision.json"
DESCRIBE_STDERR="$WORK_DIR/describe-stderr"

TRAFFIC_TAG="${TRAFFIC_TAG:-candidate}"

print_deploy_context
echo "DEPLOY_TRIGGER=$DEPLOY_TRIGGER"

if ! describe_service > "$CURRENT_SERVICE_JSON" 2>"$DESCRIBE_STDERR"; then
  echo '{}' > "$CURRENT_SERVICE_JSON"
  echo "WARNING: gcloud run services describe failed for service '$SERVICE':" >&2
  cat "$DESCRIBE_STDERR" >&2
fi

echo "== resolve current production revision =="
# `status.latestReadyRevisionName`は使わない——失敗して一度もpromoteされて
# いないcandidateもReadyになり得るため、次回deployでそれへtraffic 100%を
# 誤って固定してしまう。`status.traffic`の
# percent===100 revisionだけを正とする（`resolveCurrentRevisionName`）。
PREVIOUS_REVISION_NAME="$(run_deploy_cli resolve-current-revision-cli.ts < "$CURRENT_SERVICE_JSON")"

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

if [ "$DEPLOY_TRIGGER" = "redeploy" ]; then
  echo "== read the serving revision to clone =="
  # 稼働中のURLへは問い合わせない。アクセスキーの更新中は、起動済みのinstanceが古いキーを
  # 持ったままなので、GitHubに登録した新しいキーでは401になる。
  describe_revision "$PREVIOUS_REVISION_NAME" > "$CURRENT_REVISION_JSON"
  # 設定に書かれたimageではなく、実際に動いているimageを使う。
  IMAGE="$(jq -r '.status.imageDigest // empty' "$CURRENT_REVISION_JSON")"
  IMAGE_DIGEST="${IMAGE##*@}"
  if [[ ! "$IMAGE_DIGEST" =~ ^sha256:[0-9a-f]{64}$ ]]; then
    echo "ERROR: 稼働中の版のimageのdigestが分かりません（受け取った値: '$IMAGE'）" >&2
    exit 1
  fi
else
  IMAGE="${API_IMAGE}@${IMAGE_DIGEST}"
fi
echo "IMAGE=$IMAGE"

# 再実行（-a<回数>）と手動再deploy（-r<実行番号>）では必ず別の名前にする。名前が同じだと
# Cloud Runは既存の（起動に失敗したものを含む）revisionを返すだけで、更新したsecretを
# 読み直さない（revision-name.ts）。
REVISION_NAME="$(COMMIT_SHA="${COMMIT_SHA:-${GITHUB_SHA:-}}" SERVICE="$SERVICE" \
  IMAGE_DIGEST="$IMAGE_DIGEST" run_deploy_cli resolve-revision-name-cli.ts)"
echo "REVISION_NAME=$REVISION_NAME"

echo "== resolve current stable-previous tag (preserved across this deploy attempt) =="
# `services replace`はspec.traffic全体をこのdeployの新しいdesired stateとして
# 適用するため、既存のstable-previous tagをmanifestへ明示的に含めないと、
# deploy attempt（成功・失敗いずれでも）ごとに失われてしまう。
STABLE_PREVIOUS_REVISION_NAME="$(TAG_NAME=stable-previous \
  run_deploy_cli resolve-tagged-revision-cli.ts < "$CURRENT_SERVICE_JSON")"
echo "STABLE_PREVIOUS_REVISION_NAME=${STABLE_PREVIOUS_REVISION_NAME:-<none>}"

echo "== render Cloud Run manifest (candidate at 0% traffic) =="
export REVISION_NAME PREVIOUS_REVISION_NAME STABLE_PREVIOUS_REVISION_NAME TRAFFIC_TAG \
  RUNTIME_SERVICE_ACCOUNT_EMAIL
if [ "$DEPLOY_TRIGGER" = "redeploy" ]; then
  SERVICE_PATH="$CURRENT_SERVICE_JSON" REVISION_PATH="$CURRENT_REVISION_JSON" \
    run_deploy_cli clone-serving-revision-cli.ts > "$RENDERED_MANIFEST"
  # 古い版のimageは保持数を超えると消える。新しいrevisionを作る前に確かめる。
  gcloud artifacts docker images describe "$IMAGE" --project="$PROJECT_ID" >/dev/null
else
  MANIFEST_TEMPLATE_PATH="$MANIFEST_TEMPLATE" IMAGE="$IMAGE" ENGINE_REVISION="$ENGINE_REVISION" \
    run_deploy_cli render-cloud-run-manifest-cli.ts > "$RENDERED_MANIFEST"
fi

echo "== deploy candidate revision =="
# unauthenticated invocation (allUsers -> roles/run.invoker) はservice単位のIAM
# policyであり、revisionをまたいで維持される。設定済みなのでここでは繰り返さない
# （deploy用service accountへrun.services.setIamPolicyを与えずに済む）。
gcloud run services replace "$RENDERED_MANIFEST" \
  --region="$REGION" \
  --project="$PROJECT_ID"
describe_service > "$CANDIDATE_SERVICE_JSON"

if [ "$DEPLOY_TRIGGER" = "redeploy" ]; then
  echo "== verify the candidate is an exact copy of the serving revision =="
  describe_revision "$REVISION_NAME" > "$CANDIDATE_REVISION_JSON"
  run_deploy_cli verify-cloned-revision-cli.ts "$CURRENT_SERVICE_JSON" "$CURRENT_REVISION_JSON" \
    "$CANDIDATE_SERVICE_JSON" "$CANDIDATE_REVISION_JSON"
  echo "OK: image・設定とも稼働中の版と同じです"
fi

CANDIDATE_URL="$(jq -r --arg tag "$TRAFFIC_TAG" \
  'first(.status.traffic[]? | select(.tag == $tag) | .url) // empty' "$CANDIDATE_SERVICE_JSON")"
if [ -z "$CANDIDATE_URL" ]; then
  echo "ERROR: could not resolve candidate URL for tag '$TRAFFIC_TAG'" >&2
  exit 1
fi

# smoke testは、配置した版が提供する機能だけを確かめる。自動デプロイを始める前の版には
# engineRevisionのラベルがなく、統計実行も閉じている。
CANDIDATE_ENGINE_REVISION="$(jq -r \
  '.spec.template.metadata.labels["engine-revision"] // empty' "$RENDERED_MANIFEST")"
EVALUATION_ENABLED="$(jq -r 'any(.spec.template.spec.containers[0].env[]?;
  .name == "EVALUATION_ENDPOINT_ENABLED" and .value == "true")' "$RENDERED_MANIFEST")"

print_outputs() {
  echo "revision_name=$REVISION_NAME"
  echo "previous_revision_name=$PREVIOUS_REVISION_NAME"
  echo "candidate_url=$CANDIDATE_URL"
  echo "image_digest=$IMAGE_DIGEST"
  echo "engine_revision=$CANDIDATE_ENGINE_REVISION"
  echo "evaluation_enabled=$EVALUATION_ENABLED"
}
echo
print_outputs
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  print_outputs >> "$GITHUB_OUTPUT"
fi

echo "NEXT: candidate URLへsmoke testを実行し、成功したらci-promote-traffic.shでtrafficを切り替えてください。"
