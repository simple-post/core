FROM ghcr.io/astral-sh/uv:0.13.5 AS uv
FROM debian:bookworm-slim AS depthflow
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates g++ libegl-dev \
    && rm -rf /var/lib/apt/lists/*
ENV UV_PYTHON_INSTALL_DIR=/opt/python
RUN --mount=from=uv,source=/uv,target=/usr/local/bin/uv --mount=type=cache,target=/root/.cache/uv \
    uv venv --python 3.12 /opt/depthflow \
    && echo pyaudio > /tmp/depthflow-excludes.txt \
    && uv pip install --no-deps --python /opt/depthflow/bin/python \
        --default-index https://download.pytorch.org/whl/cpu torch==2.7.1 torchvision==0.22.1 \
    && uv pip install --python /opt/depthflow/bin/python --excludes /tmp/depthflow-excludes.txt \
        depthflow==0.9.1 shaderflow==0.9.1 broken-source==0.9.1 torch==2.7.1 torchvision==0.22.1 \
    && /opt/depthflow/bin/python -c 'import depthflow, torch; assert not torch.version.cuda'

FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg fonts-dejavu-core libegl1 libgl1 libgl1-mesa-dri libx11-6 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV ONNXRUNTIME_NODE_INSTALL=skip \
    VIDEO_DEPTH_BIND=0.0.0.0 \
    VIDEO_DEPTH_CACHE=/cache/worker \
    SIMPLE_VIDEO_HOME=/cache/models \
    SIMPLE_VIDEO_DEPTHFLOW=/app/render-depthflow.py \
    LIBGL_ALWAYS_SOFTWARE=1 \
    LP_NUM_THREADS=4 \
    OMP_NUM_THREADS=2
COPY --from=depthflow /opt/python /opt/python
COPY --from=depthflow /opt/depthflow /opt/depthflow
COPY package.json yarn.lock .yarnrc.yml ./
RUN corepack enable && yarn install --immutable && mkdir /cache && chown node:node /cache
COPY server.mjs render.mjs ./
COPY --chmod=755 render-depthflow.py ./
USER node
EXPOSE 4300
CMD ["node", "server.mjs"]
