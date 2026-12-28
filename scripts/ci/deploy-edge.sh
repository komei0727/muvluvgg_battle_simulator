#!/usr/bin/env bash
# release-images.ymlから、smoke test済みの`apps/ui/dist`とWorker（`apps/edge`）を
# Cloudflareへデプロイする。
#
# 公開リポジトリのActionsのログは誰でも読めるため、APIの接続先と、アカウントの
# `workers.dev`のsubdomainをログへ出さない。
#
# `url`と`version_id`を$GITHUB_OUTPUTへ書く。
set -euo pipefail

: "${GITHUB_OUTPUT:?GITHUB_OUTPUTが必要です}"
: "${GITHUB_SHA:?GITHUB_SHAが必要です}"
for name in API_ORIGIN CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID; do
  if [ -z "${!name:-}" ]; then
    echo "ERROR: $name is not set in the production environment" >&2
    exit 1
  fi
done
# Workerはパスをそのままつなぐため、末尾の`/`やパスがあると全要求の宛先がずれる。
if ! [[ "$API_ORIGIN" =~ ^https://[A-Za-z0-9.-]+$ ]]; then
  echo "ERROR: API_ORIGIN must be https://<host> without a path or a trailing slash" >&2
  exit 1
fi

# 接続エラーにはhost名だけが出るため、schemeのない形も伏せる。
echo "::add-mask::${API_ORIGIN#https://}"

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/muvluvgg-deploy-edge.XXXXXX")"
trap 'rm -rf "$WORK_DIR"' EXIT
export WRANGLER_OUTPUT_FILE_PATH="$WORK_DIR/output.ndjson"

pnpm --filter edge exec wrangler deploy \
  --var "API_ORIGIN:${API_ORIGIN}" \
  --tag "${GITHUB_SHA:0:12}" \
  --message "commit ${GITHUB_SHA}" 2>&1 \
  | sed -E 's#(https://)?[A-Za-z0-9.-]+\.workers\.dev#<workers.dev>#g'

# Custom Domainは、`<host> (custom domain)`の形で返る。
host="$(jq -r 'select(.type == "deploy") | .targets[]?
    | capture("^(?<host>[A-Za-z0-9.-]+) \\(custom domain") | .host' \
  "$WRANGLER_OUTPUT_FILE_PATH" | head -n1)"
version_id="$(jq -r 'select(.type == "deploy") | .version_id' "$WRANGLER_OUTPUT_FILE_PATH")"
if [ -z "$host" ]; then
  echo "ERROR: deployed, but wrangler reported no custom domain to smoke-test" >&2
  exit 1
fi
{
  echo "url=https://${host}"
  echo "version_id=${version_id}"
} >> "$GITHUB_OUTPUT"
