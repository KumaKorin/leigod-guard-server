# Stage 1: Build frontend SPA and compile standalone Bun binary
FROM oven/bun:1-debian AS builder

WORKDIR /app

COPY package.json package-lock.json ./
COPY web/package.json web/package-lock.json ./web/

RUN bun install --omit=optional && bun --cwd web install

COPY tsconfig.json ./
COPY scripts ./scripts
COPY web ./web
COPY src ./src

RUN bun --cwd web run build \
  && bun scripts/embed-ui.mjs \
  && bun build --compile src/index.ts --outfile /app/leigod-guard-server

# Stage 2: Minimal runtime containing only the single compiled binary
FROM debian:bookworm-slim AS runtime

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates tzdata curl \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=builder /app/leigod-guard-server /app/leigod-guard-server

ENV PORT=9178 \
    DATA_DIR=/app/data \
    TZ=Asia/Shanghai

RUN mkdir -p /app/data

EXPOSE 9178
VOLUME ["/app/data"]

ENTRYPOINT ["/app/leigod-guard-server"]
