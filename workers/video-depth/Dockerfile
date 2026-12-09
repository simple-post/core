FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg fonts-dejavu-core && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV ONNXRUNTIME_NODE_INSTALL=skip \
    VIDEO_DEPTH_BIND=0.0.0.0 \
    VIDEO_DEPTH_CACHE=/cache/worker \
    SIMPLE_VIDEO_HOME=/cache/models
COPY package.json yarn.lock .yarnrc.yml ./
COPY .yarn/patches ./.yarn/patches
RUN corepack enable && yarn install --immutable && mkdir /cache && chown node:node /cache
COPY server.mjs render.mjs ./
USER node
EXPOSE 4300
CMD ["node", "server.mjs"]
