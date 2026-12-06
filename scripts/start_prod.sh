#!/usr/bin/env bash
# Launch FDA 483 Relate in production mode against an external full RelateDB store & PDF archive.
# Configure RELATE_DB_PATH, PDF_DIR, and OPENROUTER_API_KEY (or OPENROUTER_ENV_FILE) via env or .env.prod.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
# shellcheck source=scripts/_common.sh
source "${SCRIPT_DIR}/_common.sh"

load_unset_env_file() {
    local env_file="$1"
    [ -f "$env_file" ] || return 0
    while IFS= read -r raw_line || [ -n "$raw_line" ]; do
        local line="${raw_line#"${raw_line%%[![:space:]]*}"}"
        [ -z "$line" ] && continue
        [[ "$line" == \#* ]] && continue
        line="${line#export }"
        [[ "$line" == *=* ]] || continue
        local key="${line%%=*}"
        local val="${line#*=}"
        key="${key%"${key##*[![:space:]]}"}"
        val="${val#"${val%%[![:space:]]*}"}"
        val="${val%"${val##*[![:space:]]}"}"
        if [[ "$val" =~ ^\".*\"$ ]] || [[ "$val" =~ ^\'.*\'$ ]]; then
            val="${val:1:${#val}-2}"
        fi
        if [[ "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] && [ -z "${!key:-}" ]; then
            export "$key=$val"
        fi
    done < "$env_file"
}

PROD_CONFIG_FILE="${PROD_CONFIG_FILE:-${REPO_ROOT}/.env.prod}"
load_unset_env_file "$PROD_CONFIG_FILE"

PYTHON_BIN="$(resolve_python)"
RELATE_BIN="$(resolve_relate)"

if [ "${OPENROUTER_API_KEY:-}" = "your_openrouter_key_here" ]; then
    unset OPENROUTER_API_KEY
fi
if [ -z "${OPENROUTER_API_KEY:-}" ]; then
    env_source="${OPENROUTER_ENV_FILE:-${PROD_ENV_FILE:-}}"
    if [ -n "$env_source" ]; then
        if [ ! -f "$env_source" ]; then
            echo "ERROR: OPENROUTER_API_KEY is not set and OPENROUTER_ENV_FILE was not found at: $env_source" >&2
            exit 1
        fi
        load_openrouter_key_from_env_file "$PYTHON_BIN" "$env_source"
    elif [ -f "${REPO_ROOT}/.env" ]; then
        load_openrouter_key_from_env_file "$PYTHON_BIN" "${REPO_ROOT}/.env"
    fi
    if [ -z "${OPENROUTER_API_KEY:-}" ]; then
        echo "ERROR: OPENROUTER_API_KEY is required in production mode (set OPENROUTER_API_KEY, .env, or OPENROUTER_ENV_FILE in .env.prod)." >&2
        exit 1
    fi
fi

DB_PATH="${RELATE_DB_PATH:-${RELATE_STORE_PATH:-}}"
if [ -z "$DB_PATH" ]; then
    echo "ERROR: RELATE_DB_PATH is required in production mode (export RELATE_DB_PATH or configure ${PROD_CONFIG_FILE})." >&2
    exit 1
fi

PDF_DIR="${PDF_DIR:-}"
if [ -z "$PDF_DIR" ]; then
    echo "ERROR: PDF_DIR is required in production mode (export PDF_DIR or configure ${PROD_CONFIG_FILE})." >&2
    exit 1
fi

RELATE_HTTP_PORT="${RELATE_HTTP_PORT:-7479}"
RELATE_MCP_PORT="${RELATE_MCP_PORT:-8005}"
HOST="${HOST:-127.0.0.1}"
PORT="${PORT:-8483}"
FDA_MEDIA_URLS_PATH="${FDA_MEDIA_URLS_PATH:-${REPO_ROOT}/data/fda_media_urls.json}"
# Large production stores stay out of the API process by default; set RELATE_MODE=embedded to opt in.
export RELATE_MODE="${RELATE_MODE:-http}"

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
    "production"
