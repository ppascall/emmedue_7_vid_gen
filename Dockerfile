# syntax=docker/dockerfile:1

# ---- 1. physarum renderer (C++, OpenGL compute shaders through EGL) ----
FROM node:22-bookworm-slim AS renderer-build
RUN apt-get update && apt-get install -y --no-install-recommends \
      g++ cmake make pkg-config libepoxy-dev libegl-dev libgl-dev \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY renderer/CMakeLists.txt ./
COPY renderer/src ./src
RUN cmake -S . -B build -DCMAKE_BUILD_TYPE=Release && cmake --build build -j"$(nproc)"

# ---- 2. web frontend (React + Vite) ----
FROM node:22-bookworm-slim AS frontend-build
WORKDIR /app
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

# ---- 3. runtime ----
FROM node:22-bookworm-slim
# Mesa provides the software OpenGL (llvmpipe) used when no GPU is passed through.
# The fonts are the families offered for the title and text (keep in sync with backend/src/fonts.js).
RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg fontconfig \
      fonts-roboto fonts-open-sans fonts-lato fonts-inter fonts-quicksand fonts-comfortaa \
      fonts-cantarell fonts-ebgaramond fonts-dejavu-core fonts-liberation \
      libepoxy0 libegl1 libegl-mesa0 libgl1 libgl1-mesa-dri libgbm1 \
    && fc-cache -f \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY backend/src ./src
COPY backend/config ./config

COPY --from=renderer-build /src/build/physarum-render /app/renderer/physarum-render
COPY renderer/shaders /app/renderer/shaders
COPY --from=frontend-build /app/dist /app/frontend/dist

ENV NODE_ENV=production \
    PORT=8080 \
    DATA_DIR=/data \
    RENDERER_BIN=/app/renderer/physarum-render \
    RENDERER_SHADERS=/app/renderer/shaders \
    FRONTEND_DIST=/app/frontend/dist \
    FONTS_DIR=/usr/share/fonts \
    LIBGL_ALWAYS_SOFTWARE=1

VOLUME /data
RUN mkdir -p /data && chown node:node /data
EXPOSE 8080
USER node
CMD ["node", "src/server.js"]
