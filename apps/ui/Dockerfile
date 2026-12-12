# syntax=docker/dockerfile:1
#
# `11_インフラストラクチャ設計.md`「Container契約」のUI image。build contextは
# リポジトリのルート（workspaceのlockfileとapps/apiの型を使うため）。
# ユニット・メモリーの画像は含めない: CIのcheckoutには原本が無く、手元の原本は
# `.dockerignore`で除外するため、`definition-image-map.ts`の`import.meta.glob`は空になる。

# node:24.18.0-bookworm-slim（ルートのDockerfile・mise.tomlと同じ）
ARG NODE_IMAGE=node@sha256:6f7b03f7c2c8e2e784dcf9295400527b9b1270fd37b7e9a7285cf83b6951452d
# nginxinc/nginx-unprivileged:1.30-alpine（uid 101で動き、pid・一時fileを/tmpへ書く）
ARG NGINX_IMAGE=nginxinc/nginx-unprivileged@sha256:f5116ed4606f3eb015dd4a8e28cb9b351476dc0ad4bc6e9f93b19cec130cdf03
ARG PNPM_VERSION=11.8.0

FROM --platform=linux/amd64 ${NODE_IMAGE} AS build
ARG PNPM_VERSION
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@${PNPM_VERSION} --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/ui/package.json ./apps/ui/package.json
RUN pnpm install --frozen-lockfile

# `tsc -b`はUIのテストが参照するapps/apiのsourceも型検査する。
COPY apps/api/tsconfig.json apps/api/tsconfig.node.json ./apps/api/
COPY apps/api/src ./apps/api/src
COPY apps/ui ./apps/ui

# CSPの`connect-src`へ静的に展開されるため、build時に必須とする。
ARG VITE_API_BASE_URL
ARG VITE_BUILD_REVISION
RUN test -n "$VITE_API_BASE_URL" || { echo "VITE_API_BASE_URL build-arg is required" >&2; exit 1; }
RUN VITE_BASE_PATH=/ \
  VITE_API_BASE_URL="$VITE_API_BASE_URL" \
  VITE_BUILD_REVISION="$VITE_BUILD_REVISION" \
  pnpm --filter ui run build
RUN if find apps/ui/dist -iname '*.webp' | grep -q .; then \
    echo "unit/memory images must not be bundled into the UI image" >&2; exit 1; \
  fi

FROM --platform=linux/amd64 ${NGINX_IMAGE} AS runtime
# rootが所有するconfは、uid 101の入口scriptから書き換えられない（読み取り専用のroot
# filesystemでも起動が同じになる）。
COPY apps/ui/nginx/default.conf /etc/nginx/conf.d/default.conf
COPY apps/ui/nginx/security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY --from=build /app/apps/ui/dist /usr/share/nginx/html

EXPOSE 8080
