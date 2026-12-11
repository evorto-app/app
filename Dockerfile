FROM oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18 AS base

# Remove the upstream image's node-to-Bun symlink so build commands cannot use it.
RUN rm -f /usr/local/bun-node-fallback-bin/node
USER bun
WORKDIR /app

FROM gcr.io/distroless/base-nossl-debian13:nonroot@sha256:a6d287ece9070d33e24682f426e24c95f3ee30ca5a5ffc0826d6be87aba0441b AS distroless-runtime

FROM base AS dependencies
ARG TARGETPLATFORM
ENV NG_BUILD_PARTIAL_SSR=1
ENV NG_BUILD_MAX_WORKERS=2

COPY package.json bun.lock bunfig.toml ./
COPY patches/ ./patches/
COPY ops/scaleway/prime-bun-fontawesome-cache.mjs ops/scaleway/prime-bun-fontawesome-cache.mjs
RUN --mount=type=cache,id=bun-install-cache-${TARGETPLATFORM},target=/home/bun/.bun/install/cache,uid=1000,gid=1000,sharing=locked \
    --mount=type=secret,id=FONT_AWESOME_TOKEN,mode=0444,required=true \
    ! command -v node && ! command -v nodejs \
    && export FONT_AWESOME_TOKEN="$(cat /run/secrets/FONT_AWESOME_TOKEN)" \
    && bun ops/scaleway/prime-bun-fontawesome-cache.mjs bun.lock /home/bun/.bun/install/cache \
    && bun install --frozen-lockfile --cache-dir /home/bun/.bun/install/cache

FROM --platform=$BUILDPLATFORM oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18 AS build-dependencies
ARG BUILDPLATFORM
RUN rm -f /usr/local/bun-node-fallback-bin/node
USER bun
WORKDIR /app
ENV NG_BUILD_PARTIAL_SSR=1
ENV NG_BUILD_MAX_WORKERS=2

COPY package.json bun.lock bunfig.toml ./
COPY patches/ ./patches/
COPY ops/scaleway/prime-bun-fontawesome-cache.mjs ops/scaleway/prime-bun-fontawesome-cache.mjs
RUN --mount=type=cache,id=bun-build-install-cache-${BUILDPLATFORM},target=/home/bun/.bun/install/cache,uid=1000,gid=1000,sharing=locked \
    --mount=type=secret,id=FONT_AWESOME_TOKEN,mode=0444,required=true \
    ! command -v node && ! command -v nodejs \
    && export FONT_AWESOME_TOKEN="$(cat /run/secrets/FONT_AWESOME_TOKEN)" \
    && bun ops/scaleway/prime-bun-fontawesome-cache.mjs bun.lock /home/bun/.bun/install/cache \
    && bun install --frozen-lockfile --cache-dir /home/bun/.bun/install/cache

FROM build-dependencies AS compile
COPY . .
RUN bun run build:app

FROM dependencies AS build
COPY . .
COPY --from=compile /app/dist ./dist

FROM build AS source-map-archive
RUN find dist -type f -name '*.map' -print0 \
    | tar --null --files-from=- --create --gzip --file=/tmp/source-maps.tar.gz

FROM scratch AS source-maps
COPY --from=source-map-archive /tmp/source-maps.tar.gz /source-maps.tar.gz

FROM build AS runtime-artifacts
RUN find dist -type f -name '*.map' -delete \
    && test -z "$(find dist -type f -name '*.map' -print -quit)"

FROM dependencies AS production-dependencies
RUN rm -rf node_modules
RUN --mount=type=cache,id=bun-install-cache-${TARGETPLATFORM},target=/home/bun/.bun/install/cache,uid=1000,gid=1000,sharing=locked \
    bun install --frozen-lockfile --production --offline --cache-dir /home/bun/.bun/install/cache

FROM production-dependencies AS runtime-dependencies
RUN find node_modules -type f -name '*.map' -delete \
    && test -z "$(find node_modules -type f -name '*.map' -print -quit)"

FROM distroless-runtime AS production

WORKDIR /app
ENV BUN_RUNTIME_TRANSPILER_CACHE_PATH=0

COPY --from=base /usr/local/bin/bun /usr/local/bin/bun
COPY --from=runtime-dependencies /app/node_modules ./node_modules
COPY --from=runtime-artifacts /app/dist ./dist
COPY --from=runtime-artifacts /app/ops/drizzle.config.mjs ./ops/drizzle.config.mjs
COPY --from=runtime-artifacts /app/node_modules/drizzle-kit ./ops/drizzle-kit

USER 65532:65532
ENTRYPOINT ["/usr/local/bin/bun"]
CMD ["dist/evorto/server/server.mjs"]
