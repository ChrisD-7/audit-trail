# Multi-stage container image for FDA 483 Relate (RelateDB + FastAPI + React SPA)
FROM node:22-slim AS frontend-builder

WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN if [ -f package-lock.json ]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi
COPY frontend/ ./
RUN npm run build

FROM python:3.11-slim AS runtime

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PATH="/root/.local/bin:${PATH}"

RUN apt-get update \
    && apt-get install -y --no-install-recommends curl ca-certificates openssh-client \
    && rm -rf /var/lib/apt/lists/* \
    && curl -sSfL https://relatedb.ai/install.sh | bash \
    && relate --version

WORKDIR /app

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY backend/ ./backend/
COPY data/ ./data/
COPY scripts/ ./scripts/
COPY --from=frontend-builder /app/frontend/dist ./frontend/dist

RUN chmod +x ./scripts/*.sh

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
