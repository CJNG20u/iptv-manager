FROM node:22.23.0-bookworm-slim@sha256:d9f850096136edbc402debdd8729579a288aac64574ada0ff4db26b6ae58b0b2 AS frontend
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY index.html vite.config.ts tsconfig.json ./
COPY src ./src
COPY public ./public
RUN npm run lint && npm run build

FROM node:22.23.0-bookworm-slim@sha256:d9f850096136edbc402debdd8729579a288aac64574ada0ff4db26b6ae58b0b2 AS grabber
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
ARG EPG_REV=d551d6552680b080c063de573ce61c056001f17c
RUN git init /opt/epg \
    && git -C /opt/epg fetch --depth 1 https://github.com/iptv-org/epg.git "$EPG_REV" \
    && git -C /opt/epg checkout --detach FETCH_HEAD
WORKDIR /opt/epg
RUN HUSKY=0 npm ci --no-audit --no-fund \
    && rm -rf /opt/epg/.git /opt/epg/node_modules/.cache

FROM python:3.12-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64
LABEL org.opencontainers.image.title="Free IPTV EPG Manager" \
      org.opencontainers.image.description="Self-hosted IPTV playlist and XMLTV manager" \
      org.opencontainers.image.source="https://github.com/CJNG20u/iptv-manager" \
      org.opencontainers.image.licenses="MIT"
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    DATA_DIR=/data \
    FRONTEND_DIR=/app/dist \
    GRABBER_DIR=/opt/epg
COPY --from=grabber /usr/local/bin/node /usr/local/bin/node
COPY --from=grabber /opt/epg /opt/epg
WORKDIR /app
COPY backend/requirements.txt ./
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/* \
    && pip install --no-cache-dir -r requirements.txt \
    && groupadd --gid 10001 iptv \
    && useradd --uid 10001 --gid 10001 --no-create-home --shell /usr/sbin/nologin iptv \
    && mkdir -p /data /opt/epg/temp/data \
    && chown -R iptv:iptv /data /opt/epg/temp
COPY --chown=iptv:iptv backend ./backend
COPY --chown=iptv:iptv --from=frontend /build/dist ./dist
USER iptv
EXPOSE 8080
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD python -c "from urllib.request import urlopen; urlopen('http://127.0.0.1:8080/healthz', timeout=3).close()"
CMD ["uvicorn", "backend.api:app", "--host", "0.0.0.0", "--port", "8080", "--no-access-log"]
