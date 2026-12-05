#!/usr/bin/env bash
# Launch FDA 483 Relate in self-contained demo mode using bundled ./data/fda483_demo.rl.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
# shellcheck source=scripts/_common.sh
source "${SCRIPT_DIR}/_common.sh"

PYTHON_BIN="$(resolve_python)"
RELATE_BIN="$(resolve_relate)"

load_openrouter_key_from_env_file "$PYTHON_BIN" "${REPO_ROOT}/.env"

RELATE_HTTP_PORT="${RELATE_HTTP_PORT:-7481}"
RELATE_MCP_PORT="${RELATE_MCP_PORT:-8006}"
HOST="${HOST:-127.0.0.1}"
PORT="${PORT:-8484}"
DB_PATH="${RELATE_DB_PATH:-${RELATE_STORE_PATH:-${REPO_ROOT}/data/fda483_demo.rl}}"
PDF_DIR="${PDF_DIR:-${REPO_ROOT}/data/sample_pdfs}"
FDA_MEDIA_URLS_PATH="${FDA_MEDIA_URLS_PATH:-${REPO_ROOT}/data/fda_media_urls.json}"

launch_relate_and_api \
    "$REPO_ROOT" \
    "$PYTHON_BIN" \
    "$RELATE_BIN" \
    "$DB_PATH" \
    "$RELATE_HTTP_PORT" \
    "$RELATE_MCP_PORT" \
    "$HOST" \
    "$PORT" \
    "$PDF_DIR" \
    "$FDA_MEDIA_URLS_PATH" \
    "demo"
