#!/usr/bin/env bash
# Shared runtime helpers for FDA 483 Relate startup scripts.

set -euo pipefail

resolve_python() {
    if [ -n "${CONDA_PYTHON:-}" ] && [ -x "$CONDA_PYTHON" ]; then
        printf '%s\n' "$CONDA_PYTHON"
        return 0
    fi
    if [ -n "${PYTHON_BIN:-}" ] && [ -x "$PYTHON_BIN" ]; then
        printf '%s\n' "$PYTHON_BIN"
        return 0
    fi
    if [ -n "${HOME:-}" ] && [ -x "${HOME}/miniconda3/envs/fda-project/bin/python" ]; then
        printf '%s\n' "${HOME}/miniconda3/envs/fda-project/bin/python"
        return 0
    fi
    if command -v python3 >/dev/null 2>&1; then
        command -v python3
        return 0
    fi
    if command -v python >/dev/null 2>&1; then
        command -v python
        return 0
    fi
    echo "ERROR: Python interpreter not found. Activate a Python 3.11+ environment or set CONDA_PYTHON." >&2
    return 1
}

resolve_relate() {
    if [ -n "${RELATE_BIN:-}" ] && [ -x "$RELATE_BIN" ]; then
        printf '%s\n' "$RELATE_BIN"
        return 0
    fi
    if [ -n "${HOME:-}" ] && [ -x "${HOME}/.local/bin/relate" ]; then
        printf '%s\n' "${HOME}/.local/bin/relate"
        return 0
    fi
    if command -v relate >/dev/null 2>&1; then
        command -v relate
        return 0
    fi
    echo "ERROR: RelateDB binary ('relate') not found. Install via: curl -sSfL https://relatedb.ai/install.sh | bash" >&2
    return 1
}

load_openrouter_key_from_env_file() {
    local python_bin="$1"
    local env_file="$2"

    if [ "${OPENROUTER_API_KEY:-}" = "your_openrouter_key_here" ]; then
        unset OPENROUTER_API_KEY
    fi
    if [ -n "${OPENROUTER_API_KEY:-}" ] || [ ! -f "$env_file" ]; then
        return 0
    fi

    local extracted
    extracted="$("$python_bin" -c '
import pathlib, sys
for raw in pathlib.Path(sys.argv[1]).read_text(encoding="utf-8").splitlines():
    line = raw.strip()
    if not line or line.startswith("#"):
        continue
    if line.startswith("export "):
        line = line[7:].strip()
    if line.startswith("OPENROUTER_API_KEY="):
        val = line.split("=", 1)[1].strip()
        if len(val) >= 2 and val[0] == val[-1] and val[0] in ("\"", "\x27"):
            val = val[1:-1]
        if val and val != "your_openrouter_key_here":
            sys.stdout.write(val)
        break
' "$env_file")"

    if [ -n "$extracted" ]; then
        export OPENROUTER_API_KEY="$extracted"
    fi
}

ensure_frontend_dist() {
    local repo_root="$1"
    local dist_index="$repo_root/frontend/dist/index.html"
    if [ -f "$dist_index" ]; then
        return 0
    fi
    if [ ! -f "$repo_root/frontend/package.json" ]; then
        echo "WARN: frontend/package.json not found; serving API without built SPA." >&2
        return 0
    fi
    if ! command -v npm >/dev/null 2>&1; then
        echo "WARN: frontend/dist not built and 'npm' is unavailable; serving API without built SPA." >&2
        return 0
    fi
    echo "Building frontend SPA (frontend/dist missing)..."
    (
        cd "$repo_root/frontend"
        if [ -f package-lock.json ]; then
            npm ci --no-audit --no-fund
        else
            npm install --no-audit --no-fund
        fi
        npm run build
    )
}

wait_for_relate_http() {
    local python_bin="$1"
    local relate_http_url="$2"
    local relate_pid="$3"
    local max_attempts="${4:-240}"

    local i=0
    while [ "$i" -lt "$max_attempts" ]; do
        if ! kill -0 "$relate_pid" 2>/dev/null; then
            echo "ERROR: RelateDB server exited unexpectedly during startup." >&2
            return 1
        fi
        if "$python_bin" -c '
import json, sys, urllib.request
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
req = urllib.request.Request(
    sys.argv[1].rstrip("/") + "/db/neo4j/query/v2",
    data=json.dumps({"statement": "RETURN 1 AS ok"}).encode("utf-8"),
    headers={"Content-Type": "application/json"},
    method="POST",
)
try:
    with opener.open(req, timeout=2) as resp:
        sys.exit(0 if 200 <= resp.status < 300 else 1)
except Exception:
    sys.exit(1)
' "$relate_http_url"; then
            return 0
        fi
        i=$((i + 1))
        sleep 0.25
    done

    echo "ERROR: Timed out waiting for RelateDB HTTP Query API at ${relate_http_url}/db/neo4j/query/v2" >&2
    return 1
}

launch_relate_and_api() {
    local repo_root="$1"
    local python_bin="$2"
    local relate_bin="$3"
    local db_path="$4"
    local relate_http_port="$5"
    local relate_mcp_port="$6"
    local api_host="$7"
    local api_port="$8"
    local pdf_dir="$9"
    local media_urls_path="${10}"
    local mode_label="${11}"

    if [ ! -e "$db_path" ]; then
        echo "ERROR: RelateDB store not found at: $db_path" >&2
        return 1
    fi
    if [ ! -d "$pdf_dir" ]; then
        echo "ERROR: PDF directory not found at: $pdf_dir" >&2
        return 1
    fi
    if ! "$python_bin" -c "import fastapi, uvicorn" >/dev/null 2>&1; then
        echo "ERROR: fastapi/uvicorn not installed in $python_bin. Run: $python_bin -m pip install -r \"$repo_root/requirements.txt\"" >&2
        return 1
    fi
    if [ ! -f "$repo_root/backend/main.py" ]; then
        echo "ERROR: Backend entrypoint not found at $repo_root/backend/main.py" >&2
        return 1
    fi

    ensure_frontend_dist "$repo_root"

    local relate_http_url="http://127.0.0.1:${relate_http_port}"
    local relate_mcp_url="http://127.0.0.1:${relate_mcp_port}"
    local key_status="not set (fulltext + graph mode)"
    if [ -n "${OPENROUTER_API_KEY:-}" ]; then
        key_status="configured"
    fi

    echo "Starting FDA 483 Relate (${mode_label})..."
    echo "  Database:          $db_path"
    echo "  Relate HTTP v2:    $relate_http_url (read-only)"
    echo "  Relate MCP:        $relate_mcp_url (read-only)"
    echo "  Backend access:    ${RELATE_MODE:-embedded} (RELATE_MODE=embedded|http)"
    echo "  Web UI & FastAPI:  http://${api_host}:${api_port}"
    echo "  PDF Directory:     $pdf_dir"
    echo "  OpenRouter Key:    $key_status"

    RELATE_PID=""
    UVICORN_PID=""

    cleanup() {
        local rc=$?
        trap - EXIT INT TERM
        if [ -n "${UVICORN_PID:-}" ] && kill -0 "$UVICORN_PID" 2>/dev/null; then
            kill "$UVICORN_PID" 2>/dev/null || true
            wait "$UVICORN_PID" 2>/dev/null || true
        fi
        if [ -n "${RELATE_PID:-}" ] && kill -0 "$RELATE_PID" 2>/dev/null; then
            kill "$RELATE_PID" 2>/dev/null || true
            wait "$RELATE_PID" 2>/dev/null || true
        fi
        exit "$rc"
    }
    trap cleanup EXIT INT TERM

    "$relate_bin" serve \
        --database "$db_path" \
        --host 127.0.0.1 \
        --http "$relate_http_port" \
        --mcp "$relate_mcp_port" \
        --read-only \
        --auth none &
    RELATE_PID=$!

    wait_for_relate_http "$python_bin" "$relate_http_url" "$RELATE_PID" 360

    export NO_PROXY="${NO_PROXY:+${NO_PROXY},}127.0.0.1,localhost"
    export no_proxy="$NO_PROXY"
    export RELATE_HTTP_URL="$relate_http_url"
    export RELATE_MCP_URL="$relate_mcp_url"
    export RELATE_DB_PATH="$db_path"
    export RELATE_MODE="${RELATE_MODE:-embedded}"
    export RELATE_BIN="$relate_bin"
    export PDF_DIR="$pdf_dir"
    export FDA_MEDIA_URLS_PATH="$media_urls_path"
    export PORT="$api_port"
    export HOST="$api_host"

    cd "$repo_root"
    "$python_bin" -m uvicorn backend.main:app --host "$api_host" --port "$api_port" &
    UVICORN_PID=$!

    wait "$UVICORN_PID"
}
