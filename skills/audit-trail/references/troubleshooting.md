# Audit Trail: troubleshooting

Commands assume the repo root and the default ports (web 8484, Relate HTTP 7481, MCP 8006). Substitute your overrides.

| Symptom | Cause | Fix |
|---|---|---|
| `Address already in use` or the script exits right after `serve:` lines | A port is taken (often by another Audit Trail run) | Pick free ports: `PORT=8494 RELATE_HTTP_PORT=7491 RELATE_MCP_PORT=8016 ./scripts/start_demo.sh`. Find the owner with `ss -ltnp \| grep :8484`; stop only a process you started, by PID |
| `ERROR: RelateDB binary ('relate') not found` | CLI not installed, or `~/.local/bin` not on `PATH` | `curl -sSfL https://relatedb.ai/install.sh \| bash`, then `export PATH="$HOME/.local/bin:$PATH"` and `relate --version`. Or set `RELATE_BIN=/path/to/relate` |
| `WARN: ... 'npm' is unavailable`, or the frontend build fails | Node 20+ missing; the first start builds `frontend/dist` | Install Node 20+ and npm, or use Docker (`docker build -t audit-trail . && docker run --rm -p 8484:8484 audit-trail`), which needs no local Node. Without npm the script prints a `WARN` and still serves the API and MCP, just not the web UI |
| `ERROR: fastapi/uvicorn not installed in ...` | Wrong Python, or venv not active | `python3 -m venv .venv && . .venv/bin/activate && python -m pip install -r requirements.txt`, or set `PYTHON_BIN` |
| Backend log line `RELATE_MODE=embedded unavailable (...); falling back to http (relate serve)` | Embedded open of the `.rl` failed (`relate-db` missing or wrong version, or not enough memory) | The app still works over `relate serve`. Check `GET /api/engine` shows `access_mode` `http (relate serve)`. To fix: reinstall `python -m pip install -r requirements.txt`. To choose it deliberately: `RELATE_MODE=http ./scripts/start_demo.sh` |
| `curl` returns a proxy error page, 403/502, or hangs on 127.0.0.1 | `HTTP_PROXY`/`HTTPS_PROXY` env vars route local traffic | Add `--noproxy '*'` to every curl, or `export NO_PROXY=127.0.0.1,localhost` |
| `GET /api/health` shows `status: degraded` | Backend cannot reach Relate yet, or the store is missing | Wait for startup (the script waits up to 360 s for Relate), then re-check. Confirm `data/fda483_demo.rl` exists and is tens of MiB in size |
| `503 OPENROUTER_API_KEY is not configured` from `/api/agent/query` | The question is not one of the 6 cached presets and no key is set | Use the exact preset text, or add a key (see SKILL.md). Search, graph and PDF views need no key |
| `429` from `/api/agent/query` | Live chat rate limit (4 per 60 s burst, daily cap) | Wait, or raise `DAILY_AGENT_LIMIT` and `IP_BURST_LIMIT` in `.env`, then restart |
| `pytest` live tests fail to connect | `RELATE_HTTP_URL` is not set to your Relate HTTP port (the tests look at 7481 by default) | Set it to your Relate HTTP port: `RELATE_HTTP_URL=http://127.0.0.1:7481 python -m pytest tests/ -q` |
| `ModuleNotFoundError: playwright` or a missing browser | The E2E audit is optional | `python -m pip install playwright && python -m playwright install chromium` (about 150 MB). Skip it if offline |
| `relate query` prints `toon`-style rows | Piped output uses a compact format | Add `--json` (or `--csv`, `--markdown`) for another format |
| `http session: Broken pipe (os error 32)` in the relate log | A client (for example `curl ... | head -c`) closed the connection early | Harmless; ignore it |
| A write attempt fails | The store is read-only by design | Do not work around it. Use `:memory:` or a copy for experiments |

## Stopping cleanly

`start_demo.sh` stops both child processes when it receives SIGINT or SIGTERM. If you started it in the background, record its PID (`./scripts/start_demo.sh & echo $!`) and run `kill <PID>`. Then confirm the ports are free with `ss -ltn | grep -E ':(8484|7481|8006)\b'`. Never use `pkill -f` with a broad pattern, and never kill processes you did not start.
