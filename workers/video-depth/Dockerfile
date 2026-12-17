FROM node:26.15.1-bookworm-slim@sha256:f0998f07e1c8e9b5a537a36d4ca451c4a396716763543034a03d417f437af702
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg fonts-dejavu-core && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV ONNXRUNTIME_NODE_INSTALL=skip \
    VIDEO_DEPTH_BIND=0.0.0.0 \
    VIDEO_DEPTH_CACHE=/cache/worker \
    SIMPLE_VIDEO_HOME=/cache/models
COPY package.json yarn.lock .yarnrc.yml ./
RUN npm install --global corepack@0.36.0 && corepack enable && yarn install --immutable && mkdir /cache && chown node:node /cache
COPY server.mjs render.mjs ./
USER node
EXPOSE 4300
CMD ["node", "server.mjs"]
