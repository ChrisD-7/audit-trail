# Multi-stage container image for FDA 483 Relate (RelateDB + FastAPI + React SPA)
FROM node:22-slim AS frontend-builder

WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN if [ -f package-lock.json ]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi
COPY frontend/ ./
RUN npm run build

FROM python:3.11-slim AS runtime

ARG RELATE_VERSION=1.0.1
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PATH="/srv/appuser/.local/bin:${PATH}" \
    XDG_CACHE_HOME=/srv/appuser/.cache

# openssh-client is required: the relate installer verifies its signed release manifest with ssh-keygen.
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl ca-certificates openssh-client \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --home-dir /srv/appuser --uid 10001 --shell /usr/sbin/nologin app

WORKDIR /app

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY --chown=app:app backend/ ./backend/
COPY --chown=app:app data/ ./data/
COPY --chown=app:app scripts/ ./scripts/
COPY --from=frontend-builder --chown=app:app /app/frontend/dist ./frontend/dist

RUN chmod +x ./scripts/*.sh

USER app

# The installer verifies an ed25519-signed SHA256SUMS manifest with a pinned key. It installs the
# latest release and has no version flag, so fail the build if the result is not the pinned version.
RUN curl -sSfL https://relatedb.ai/install.sh | bash \
    && relate --version | tee /tmp/relate.ver \
    && grep -q "${RELATE_VERSION}" /tmp/relate.ver && rm /tmp/relate.ver

ENV HOST=0.0.0.0 \
    PORT=8484 \
    RELATE_HTTP_PORT=7481 \
    RELATE_MCP_PORT=8006 \
    RELATE_MODE=embedded \
    PDF_DIR=/app/data/sample_pdfs \
    FDA_MEDIA_URLS_PATH=/app/data/fda_media_urls.json

EXPOSE 8484

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
    CMD python -c "import os, urllib.request; urllib.request.urlopen('http://127.0.0.1:' + os.environ.get('PORT', '8484') + '/api/health', timeout=3)" || exit 1

CMD ["./scripts/start_demo.sh"]
