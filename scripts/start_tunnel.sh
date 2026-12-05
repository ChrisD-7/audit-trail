#!/usr/bin/env bash
# Expose FDA 483 Relate via Cloudflare Tunnel (--quick temporary URL or named fda483.org tunnel).

set -euo pipefail

resolve_cloudflared() {
    if [ -n "${CLOUDFLARED_BIN:-}" ] && [ -x "$CLOUDFLARED_BIN" ]; then
        printf '%s\n' "$CLOUDFLARED_BIN"
        return 0
    fi
    if [ -n "${HOME:-}" ] && [ -x "${HOME}/.local/bin/cloudflared" ]; then
        printf '%s\n' "${HOME}/.local/bin/cloudflared"
        return 0
    fi
    if command -v cloudflared >/dev/null 2>&1; then
        command -v cloudflared
        return 0
    fi
    echo "ERROR: cloudflared binary not found. Install it via:" >&2
    echo "  curl -fSL -o ~/.local/bin/cloudflared https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 && chmod +x ~/.local/bin/cloudflared" >&2
    return 1
}

usage() {
    cat <<'EOF'
Usage: ./scripts/start_tunnel.sh [--quick] [--port PORT] [--name TUNNEL_NAME] [--hostname HOSTNAME]

Modes:
  --quick              Launch an instant unauthenticated trycloudflare.com tunnel (default target 127.0.0.1:8483)
  (default / named)    Run the named Cloudflare Tunnel for fda483.org after checking ~/.cloudflared/cert.pem

Options:
  -p, --port PORT      Local HTTP port to tunnel (default: 8483, or $PORT)
  --name NAME          Named tunnel name (default: fda483)
  --hostname HOST      Public DNS hostname for setup instructions (default: fda483.org)
  -h, --help           Show this help message
EOF
}

MODE="named"
PORT="${PORT:-8483}"
TUNNEL_NAME="${TUNNEL_NAME:-fda483}"
TUNNEL_HOSTNAME="${TUNNEL_HOSTNAME:-fda483.org}"

while [ "$#" -gt 0 ]; do
    case "$1" in
        --quick)
            MODE="quick"
            shift
            ;;
        --named)
            MODE="named"
            shift
            ;;
        -p|--port)
            if [ "$#" -lt 2 ]; then
                echo "ERROR: $1 requires a port number" >&2
                exit 2
            fi
            PORT="$2"
            shift 2
            ;;
        --name)
            if [ "$#" -lt 2 ]; then
                echo "ERROR: $1 requires a tunnel name" >&2
                exit 2
            fi
            TUNNEL_NAME="$2"
            shift 2
            ;;
        --hostname)
            if [ "$#" -lt 2 ]; then
                echo "ERROR: $1 requires a hostname" >&2
                exit 2
            fi
            TUNNEL_HOSTNAME="$2"
            shift 2
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            echo "ERROR: Unknown option: $1" >&2
            usage >&2
            exit 2
            ;;
    esac
done

CLOUDFLARED_BIN="$(resolve_cloudflared)"
TARGET_URL="http://127.0.0.1:${PORT}"

if [ "$MODE" = "quick" ]; then
    echo "Starting quick Cloudflare Tunnel -> ${TARGET_URL}..."
    exec "$CLOUDFLARED_BIN" tunnel --url "$TARGET_URL"
fi

CERT_FILE="${HOME}/.cloudflared/cert.pem"
CONFIG_FILE="${HOME}/.cloudflared/config.yml"

if [ ! -f "$CERT_FILE" ]; then
    echo "ERROR: Cloudflare origin certificate not found at ${CERT_FILE}." >&2
    echo "" >&2
    echo "Run these commands to authenticate and route ${TUNNEL_HOSTNAME}:" >&2
    echo "  ${CLOUDFLARED_BIN} tunnel login" >&2
    echo "  ${CLOUDFLARED_BIN} tunnel create ${TUNNEL_NAME}" >&2
    echo "  ${CLOUDFLARED_BIN} tunnel route dns ${TUNNEL_NAME} ${TUNNEL_HOSTNAME}" >&2
    echo "" >&2
    echo "Or start an instant temporary tunnel without login:" >&2
    echo "  ./scripts/start_tunnel.sh --quick --port ${PORT}" >&2
    exit 1
fi

if [ -f "$CONFIG_FILE" ]; then
    echo "Starting named Cloudflare Tunnel from ${CONFIG_FILE}..."
    exec "$CLOUDFLARED_BIN" tunnel --config "$CONFIG_FILE" run
fi

if "$CLOUDFLARED_BIN" tunnel info "$TUNNEL_NAME" >/dev/null 2>&1; then
    echo "Starting named Cloudflare Tunnel '${TUNNEL_NAME}' -> ${TARGET_URL}..."
    exec "$CLOUDFLARED_BIN" tunnel run --url "$TARGET_URL" "$TUNNEL_NAME"
fi

echo "ERROR: Authenticated (${CERT_FILE} exists), but tunnel '${TUNNEL_NAME}' is not created yet." >&2
echo "Run:" >&2
echo "  ${CLOUDFLARED_BIN} tunnel create ${TUNNEL_NAME}" >&2
echo "  ${CLOUDFLARED_BIN} tunnel route dns ${TUNNEL_NAME} ${TUNNEL_HOSTNAME}" >&2
echo "  ./scripts/start_tunnel.sh --port ${PORT}" >&2
exit 1
