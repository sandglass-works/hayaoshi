# syntax=docker/dockerfile:1
# 3段で作る: 画面のビルド（Node）→ バイナリのビルド（Go）→ 動かすだけの小さなイメージ。
# 起こし方は compose.yaml（アプリ・キューのワーカー・WebSocket のサーバーが同じイメージを使う）。

# 画面。Vite のビルド結果はバイナリに埋め込まれないので、最後の段で public/build/ として隣に置く（docs/laravel-go.md）。
FROM node:26.15.1-bookworm-slim AS assets
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# Node 26 では Corepack が同梱されないので、packageManager で指定した pnpm を入れる。
RUN npm install --global "$(node -p "require('./package.json').packageManager")"
# prepare（husky）は git のフックを入れるだけなので流さない。
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --ignore-scripts
COPY . .
# 画面が繋ぐ WebSocket の鍵・ポート・方式は、ビルドのときに画面へ焼き込まれる（実行時の環境変数では変わらない）。
# ブラウザから見た値を渡す（compose.yaml の build.args）。ホスト名は渡さない: 画面を開いたのと同じホスト名に繋ぐ。
ARG VITE_REVERB_APP_KEY=hayaoshi
ARG VITE_REVERB_PORT=8080
ARG VITE_REVERB_SCHEME=http
ENV VITE_REVERB_APP_KEY=$VITE_REVERB_APP_KEY \
    VITE_REVERB_PORT=$VITE_REVERB_PORT \
    VITE_REVERB_SCHEME=$VITE_REVERB_SCHEME
# `pnpm build` は手元の順番待ち（scripts/with-lock.sh）を挟むので、中身の vp build を直に呼ぶ。
RUN pnpm exec vp build

# バイナリ。SQLite のドライバーは Go だけで書かれているので cgo は要らない。
FROM golang:1.27-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY . .
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o /out/app . && go version /out/app

FROM alpine:3.25
RUN adduser -D -H -u 10001 app && mkdir -p /app/storage /data && chown app:app /app/storage /data
WORKDIR /app
COPY --from=build /out/app ./app
COPY public ./public
COPY --from=assets /src/public/build ./public/build
COPY scripts/docker/entrypoint.sh /usr/local/bin/entrypoint

# コンテナの中の決まった値。外からの届き方（公開ポート）は compose.yaml が決める。
ENV SERVER_HOST=0.0.0.0 \
    SERVER_PORT=8000 \
    REVERB_SERVER_HOST=0.0.0.0 \
    REVERB_SERVER_PORT=8080 \
    DATABASE_URL=sqlite:///data/database.sqlite

USER app
VOLUME /data
EXPOSE 8000 8080
ENTRYPOINT ["entrypoint"]
