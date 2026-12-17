# syntax=docker/dockerfile:1.7

ARG UBUNTU_VERSION=24.04
ARG DISTROLESS_IMAGE=gcr.io/distroless/nodejs26-debian13:nonroot@sha256:077050cf9333a4f9e51239fa2d51edb4cb1d31047eb23bfc428a2b33218ddb98
ARG RUNTIME_FLAVOR=distroless

FROM node:22.23.4-alpine AS leyna
ARG TARGETARCH
RUN set -eu; case "$TARGETARCH" in \
      amd64) sha=25375cafb4cbeb757bc67af292fb5310decc3fae9deb964dbb083e6939c3dc59 ;; \
      arm64) sha=be83d47e7c65a28c5a7fcb0ee8a940d8aa6ab0dc005af6fdc603ae85b975edce ;; \
      *) exit 1 ;; \
    esac; \
    wget -qO /leyna "https://github.com/CreafexLab/leyna/releases/download/v0.2.2/leyna_v0.2.2_linux_${TARGETARCH}"; \
    echo "$sha  /leyna" | sha256sum -c -; chmod 755 /leyna

# Use the official patched binaries until the Node images include the JSON.parse fix.
FROM scratch AS archive-amd64
ADD --checksum=sha256:1866b4e5a0116e006cdffd40c32980429760613406df18fa5e8900efd0a662cd https://nodejs.org/dist/v26.15.1/node-v26.15.1-linux-x64.tar.gz /node.tar.gz
FROM scratch AS archive-arm64
ADD --checksum=sha256:445cbe20f8dd106dabd470c81bcb0f7758684dac81dc2b68dffcb8af6de927b5 https://nodejs.org/dist/v26.15.1/node-v26.15.1-linux-arm64.tar.gz /node.tar.gz
FROM archive-${TARGETARCH} AS node-archive
FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS patched-node
ENV NODE_VERSION=26.15.1
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libatomic1 libstdc++6 && rm -rf /var/lib/apt/lists/*
RUN --mount=from=node-archive,source=/node.tar.gz,target=/node.tar.gz \
    tar -xzf /node.tar.gz -C /usr/local --strip-components=1 --no-same-owner \
    && test "$(node -v)" = "v$NODE_VERSION" && npm -v

FROM patched-node AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm install --global corepack@0.36.0 && corepack enable
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates openssl \
  && rm -rf /var/lib/apt/lists/*

# Use Debian's security-maintained FFmpeg, not an abandoned npm binary bundle.
# Copy ffprobe and its complete linked runtime into the distroless image.
FROM base AS media-runtime
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg \
  && mkdir -p /ffprobe-root/usr/lib \
  && cp -L --parents /usr/bin/ffprobe /ffprobe-root \
  && ldd /usr/bin/ffprobe | awk '$2 == "=>" && $3 ~ /^\// {print $3}' | xargs -r cp -L -t /ffprobe-root/usr/lib/ \
  && mkdir -p /ffprobe-root/usr/share/doc \
  && cp -a /usr/share/doc/ffmpeg /ffprobe-root/usr/share/doc/ \
  && rm -rf /var/lib/apt/lists/*

FROM base AS deps
ENV NODE_ENV=development
COPY . .
RUN test -f package.json \
  && test -f yarn.lock \
  && test -f .yarnrc.yml \
  && test -d .yarn \
  && test -d sdk \
  && test -d scheduler \
  && grep -q '"name": "@simple-post/core"' package.json \
  || ( \
    echo "ERROR: Docker build context must be the repository root (it must contain sdk/, scheduler/, yarn.lock, and .yarn/)." >&2; \
    echo "Coolify fix: set Base Directory to '/' and keep Dockerfile path as 'scheduler/Dockerfile'." >&2; \
    exit 1 \
  )
RUN yarn install --immutable

FROM deps AS builder
ENV NODE_ENV=production
RUN yarn workspace @simple-post/sdk build
# Next imports the OAuth page during compilation. Generate a build-only secret.
RUN BETTER_AUTH_SECRET="$(node -p "require('node:crypto').randomBytes(32).toString('hex')")" \
    NODE_OPTIONS=--max-old-space-size=4096 yarn workspace @simple-post/scheduler build --webpack

FROM ${DISTROLESS_IMAGE} AS runtime-distroless
COPY --from=patched-node /usr/local/bin/node /nodejs/bin/node
RUN ["/nodejs/bin/node", "-e", "if(process.version!=='v26.15.1')process.exit(1)"]
ENV PATH="/nodejs/bin:${PATH}"
COPY --from=media-runtime /ffprobe-root/ /
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV HOSTNAME=0.0.0.0
ENV PORT=3000
COPY --from=deps --chown=nonroot:nonroot /app/node_modules ./node_modules
COPY --from=deps --chown=nonroot:nonroot /app/scheduler/node_modules ./scheduler/node_modules
COPY --from=builder --chown=nonroot:nonroot /app/package.json ./package.json
COPY --from=builder --chown=nonroot:nonroot /app/sdk/package.json ./sdk/package.json
COPY --from=builder --chown=nonroot:nonroot /app/sdk/dist ./sdk/dist
COPY --from=builder --chown=nonroot:nonroot /app/scheduler/package.json ./scheduler/package.json
COPY --from=builder --chown=nonroot:nonroot /app/scheduler/next.config.mjs ./scheduler/next.config.mjs
COPY --from=builder --chown=nonroot:nonroot /app/scheduler/public ./scheduler/public
COPY --from=builder --chown=nonroot:nonroot /app/scheduler/.next ./scheduler/.next
COPY --from=builder --chown=nonroot:nonroot /app/scheduler/scripts/docker-entrypoint.mjs ./scheduler/docker-entrypoint.mjs
COPY --from=builder --chown=nonroot:nonroot /app/scheduler/prisma ./scheduler/prisma
COPY --from=builder --chown=nonroot:nonroot /app/scheduler/scripts/prune-experiments.mjs ./scheduler/scripts/prune-experiments.mjs
COPY --from=builder --chown=nonroot:nonroot /app/scheduler/scripts/verify-openai-ads.mjs ./scheduler/scripts/verify-openai-ads.mjs
COPY --from=builder --chown=nonroot:nonroot /app/scheduler/scripts/relay-openai-ads.mjs ./scheduler/scripts/relay-openai-ads.mjs
USER nonroot:nonroot
COPY scheduler/lib/config/startup.cjs scheduler/lib/config/storage.json ./scheduler/
WORKDIR /app/scheduler
EXPOSE 3000
COPY --from=leyna /leyna /usr/local/bin/leyna
USER 65532:21032
ENTRYPOINT ["/usr/local/bin/leyna", "exec-file", "/run/secrets/bundle.json", "--wait", "30s", "--required", "YOUTUBE_CLIENT_SECRET,GOOGLE_CLIENT_SECRET,TIKTOK_CLIENT_SECRET,X_CLIENT_SECRET,SCHEDULED_POST_DISPATCH_SECRET,FACEBOOK_CLIENT_SECRET,LINKEDIN_CLIENT_SECRET,INSTAGRAM_CLIENT_SECRET,THREADS_CLIENT_SECRET,PINTEREST_CLIENT_SECRET,STRIPE_SECRET_KEY,STRIPE_WEBHOOK_SECRET,RESEND_API_KEY,DATABASE_URL,SCHEDULER_ENCRYPTION_KEY,S3_STORAGE_ACCESS_KEY_ID,S3_STORAGE_SECRET_ACCESS_KEY,BETTER_AUTH_SECRET,BLUESKY_CLIENT_PRIVATE_JWK,PARTNER_LINK_SECRET,VIDEO_DEPTH_URL,VIDEO_DEPTH_TOKEN,APPLE_SIGN_IN_TEAM_ID,APPLE_SIGN_IN_KEY_ID,APPLE_SIGN_IN_PRIVATE_KEY", "--"]
CMD ["/nodejs/bin/node", "docker-entrypoint.mjs"]

FROM ubuntu:${UBUNTU_VERSION} AS runtime-ubuntu
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl gnupg tini ffmpeg \
  && mkdir -p /etc/apt/keyrings \
  && curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key \
    | gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg \
  && echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" \
    > /etc/apt/sources.list.d/nodesource.list \
  && apt-get update \
  && apt-get install -y --no-install-recommends nodejs \
  && node -e "const [M,m,p]=process.versions.node.split('.').map(Number); if(M!==22 || m<23 || (m===23 && p<4)) process.exit(1)" \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
RUN groupadd --system --gid 1001 nodejs \
  && useradd --system --uid 1001 --gid nodejs --create-home --home-dir /home/nextjs nextjs
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV HOSTNAME=0.0.0.0
ENV PORT=3000
COPY --from=deps --chown=nextjs:nodejs /app/node_modules ./node_modules
COPY --from=deps --chown=nextjs:nodejs /app/scheduler/node_modules ./scheduler/node_modules
COPY --from=builder --chown=nextjs:nodejs /app/package.json ./package.json
COPY --from=builder --chown=nextjs:nodejs /app/sdk/package.json ./sdk/package.json
COPY --from=builder --chown=nextjs:nodejs /app/sdk/dist ./sdk/dist
COPY --from=builder --chown=nextjs:nodejs /app/scheduler/package.json ./scheduler/package.json
COPY --from=builder --chown=nextjs:nodejs /app/scheduler/next.config.mjs ./scheduler/next.config.mjs
COPY --from=builder --chown=nextjs:nodejs /app/scheduler/public ./scheduler/public
COPY --from=builder --chown=nextjs:nodejs /app/scheduler/.next ./scheduler/.next
COPY --from=builder --chown=nextjs:nodejs /app/scheduler/scripts/docker-entrypoint.mjs ./scheduler/docker-entrypoint.mjs
COPY --from=builder --chown=nextjs:nodejs /app/scheduler/prisma ./scheduler/prisma
COPY --from=builder --chown=nextjs:nodejs /app/scheduler/scripts/prune-experiments.mjs ./scheduler/scripts/prune-experiments.mjs
COPY --from=builder --chown=nextjs:nodejs /app/scheduler/scripts/verify-openai-ads.mjs ./scheduler/scripts/verify-openai-ads.mjs
COPY --from=builder --chown=nextjs:nodejs /app/scheduler/scripts/relay-openai-ads.mjs ./scheduler/scripts/relay-openai-ads.mjs
USER nextjs
COPY scheduler/lib/config/startup.cjs scheduler/lib/config/storage.json ./scheduler/
WORKDIR /app/scheduler
EXPOSE 3000
ENTRYPOINT ["/usr/bin/tini", "--", "node"]
CMD ["docker-entrypoint.mjs"]

FROM runtime-${RUNTIME_FLAVOR:-distroless} AS runtime
# The entrypoint finishes migrations before starting Next. Wait for it to serve traffic.
HEALTHCHECK --interval=10s --timeout=4s --start-period=5s --retries=12 CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/favicon.ico', { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(2500) }).then(r => process.exit(r.status === 200 ? 0 : 1), () => process.exit(1))"]

# Coolify selects hosted-prod on Hetzner. Each host has a separate Leyna reader group.
FROM runtime AS hosted-prod
COPY scheduler/lib/config/hosted-production.cjs /opt/hosted-production.cjs
USER 65532:21025
ENTRYPOINT ["/usr/local/bin/leyna", "exec-file", "/run/secrets/bundle.json", "--wait", "30s", "--required", "STRIPE_SECRET_KEY,POST_MEDIA_SECRET,BILLING_EMAIL_MONITOR_BCC,BETTER_AUTH_SECRET,HOMEPAGE_EXPERIMENT_SECRET,YOUTUBE_CLIENT_SECRET,S3_STORAGE_ACCESS_KEY_ID,S3_STORAGE_SECRET_ACCESS_KEY,DATABASE_URL,RESEND_API_KEY,X_CLIENT_SECRET,GOOGLE_CLIENT_SECRET,TIKTOK_CLIENT_SECRET,SCHEDULER_ENCRYPTION_KEY,SCHEDULED_POST_DISPATCH_SECRET,FACEBOOK_CLIENT_SECRET,LINKEDIN_CLIENT_SECRET,PINTEREST_CLIENT_SECRET,THREADS_CLIENT_SECRET,INSTAGRAM_CLIENT_SECRET,STRIPE_WEBHOOK_SECRET,LOG_TELEGRAM_BOT_TOKEN,BLUESKY_CLIENT_PRIVATE_JWK,MUSE_REVIEW_LOGIN_PASSWORD,PARTNER_LINK_SECRET,OPENAI_CONVERSIONS_API_KEY,VIDEO_DEPTH_TOKEN,LOG_TELEGRAM_CHAT_ID,APPLE_SIGN_IN_PRIVATE_KEY,S3_STORAGE_ENDPOINT,S3_STORAGE_BUCKET,OTEL_EXPORTER_OTLP_ENDPOINT,VIDEO_DEPTH_URL,APPLE_SIGN_IN_TEAM_ID,APPLE_SIGN_IN_KEY_ID,STRIPE_BILLING_PORTAL_CONFIGURATION_ID", "--"]
CMD ["/nodejs/bin/node", "--require", "/opt/hosted-production.cjs", "docker-entrypoint.mjs"]

# Default target used on Dashserv and by existing image tests.
FROM runtime AS hosted-dev
