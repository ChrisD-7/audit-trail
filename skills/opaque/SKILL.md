---
name: opaque
description: Install, run, open and verify Opaque (FDA 483 → Warning Letter → Recall graph on Relate) for judging or evaluation; use when asked to set up, run, open, test or explore this repository.
version: 1.0.0
---

# Opaque

Opaque loads FDA Form 483 inspections, Warning Letters and Recalls into one Relate graph (single file `data/fda483_demo.rl`) with a FastAPI backend and a React UI. Everything below runs locally, read-only, and needs no API key except live chat.

Run all commands from the repo root (the folder with `README.md` and `scripts/`). Examples use the default ports: web 8484, Relate HTTP 7481, MCP 8006.

## 0. Quick start (do this first)

Five steps from a fresh clone to the app open in a browser. No API key needed.

```bash
# 1. Tools: Relate CLI, Python 3.11+, Node 20+ (Node only builds the UI once)
command -v relate >/dev/null || { curl -sSfL https://relatedb.ai/install.sh | bash; export PATH="$HOME/.local/bin:$PATH"; }
# 2. Install
python3 -m venv .venv && . .venv/bin/activate && python -m pip install -q -r requirements.txt
# 3. Start (background); use PORT / RELATE_HTTP_PORT / RELATE_MCP_PORT if 8484 / 7481 / 8006 are busy
./scripts/start_demo.sh > /tmp/opaque.log 2>&1 &
# 4. Wait until ready (first start builds the UI, up to ~1 minute)
for i in $(seq 1 90); do curl -s --noproxy '*' http://127.0.0.1:8484/api/health | grep -q '"status":"ok"' && break; sleep 2; done
# 5. Open the app
URL=http://127.0.0.1:8484
(xdg-open "$URL" || open "$URL" || cmd.exe /c start "$URL") >/dev/null 2>&1 || echo "Open $URL in your browser"
```

Tell the user: "Opaque is running at http://127.0.0.1:8484. Try a starter prompt, click a graph node to open the Inspector at the exact PDF page, and open the **Relate** button (top right) for the engine and MCP config."
On a headless or remote machine there is no browser: give the URL (or forward the port) and, if Playwright is installed, save a screenshot as proof: `python -c "from playwright.sync_api import sync_playwright as p; b=p().start().chromium.launch(); pg=b.new_page(viewport={'width':1440,'height':900}); pg.goto('http://127.0.0.1:8484'); pg.wait_for_timeout(2000); pg.screenshot(path='opaque.png')"`.

Then run the full checks in sections 2–3 if you are asked to verify, and stop the demo when done (section 6).

## Selection guidance

| Need | Read |
|------|------|
| Ready Cypher queries (CLI and MCP), including FDA classification and official citations | [queries](references/queries.md) |
| Something failed (ports, PATH, npm, fallback log line, proxy, playwright) | [troubleshooting](references/troubleshooting.md) |

## 1. Prerequisites

1. Relate CLI: `relate --version`. If missing: `curl -sSfL https://relatedb.ai/install.sh | bash`, then `export PATH="$HOME/.local/bin:$PATH"`.
2. Python 3.11+: `python3 --version`.
3. Node 20+ and npm: `node --version`. Needed once to build the UI. Without it the script warns and serves the API and MCP only.
4. Python environment:

```bash
python3 -m venv .venv && . .venv/bin/activate   # any 3.11+ interpreter, e.g. python3.11 -m venv .venv
python -m pip install -r requirements.txt
```

Docker instead of steps 3 and 4: `docker build -t opaque . && docker run --rm -p 8484:8484 opaque`. Then use only the web port (8484) in the checks below; the Relate HTTP and MCP ports and the CLI steps need the script or a local `relate`.

## 2. Run

Start in the background and keep the PID. Check the ports first (`ss -ltn | grep -E ':(8484|7481|8006)\b'`); if any is busy, use overrides:

```bash
. .venv/bin/activate
PORT=8484 RELATE_HTTP_PORT=7481 RELATE_MCP_PORT=8006 ./scripts/start_demo.sh > /tmp/opaque.log 2>&1 &
echo $! > /tmp/opaque.pid
# If your shell does not persist between commands, or you used setsid/nohup, $! may not be the live PID:
# find the real PIDs with: ss -ltnp | grep -E ':(8484|7481|8006)\b'
```

The first start may build the UI (10 to 60 s). Wait for health (up to 3 minutes):

```bash
for i in $(seq 1 90); do curl -s --noproxy '*' http://127.0.0.1:8484/api/health | grep -q '"status":"ok"' && break; sleep 2; done
curl -s --noproxy '*' http://127.0.0.1:8484/api/health
curl -s --noproxy '*' http://127.0.0.1:8484/api/engine
```

Expected:
- `/api/health`: `"status":"ok"`, `"relate_connected":true`, a `counts` object (inspections, observations, establishments, warning_letters, escalations, recalls) and `sample_pdf_count`.
- `/api/engine`: `"access_mode":"embedded (in-process)"`, `"read_only":true`, `indexes_online` equal to `indexes_total`, plus `node_count`, `relationship_count` and a `labels` list.

Do not trust remembered numbers. Compare `counts`, `node_count`, `relationship_count` and `indexes_total` with the figures stated in `README.md` ("Node counts in the bundled store", "Where the data lives"). Compare the label counts, the node and relationship totals and the index count; other health fields (for example `verified_establishments`, `escalations`) are informational. Report any mismatch as a finding.

If `access_mode` is `http (relate serve)`, the log has a `falling back to http` line; see troubleshooting. The app still works.

## 3. Verify without a key

Each check should return HTTP 200; a valid JSON body (or `%PDF-` for the PDF) counts as a pass when output is truncated. Add `--noproxy '*'` to every curl.

```bash
B=http://127.0.0.1:8484
# Five search scopes (fulltext mode needs no key); expect a "results" list and "total"
for s in all observations 483_docs warning_letters recalls; do
  curl -s --noproxy '*' -X POST $B/api/search -H 'Content-Type: application/json' \
    -d "{\"query\":\"sterile\",\"scope\":\"$s\",\"mode\":\"fulltext\",\"limit\":3}" | head -c 200; echo
done
```

Cached preset answer (exact text from the UI's starter prompts; no key, no quota). Expect `"cached":true`, an `answer` in markdown, `executed_queries`, `citations` and `graph`:

```bash
curl -s --noproxy '*' -X POST $B/api/agent/query -H 'Content-Type: application/json' \
  -d '{"question":"Which FDA-verified establishments escalated fastest from Form 483 to a Warning Letter, and what were their Observation #1 findings and exact PDF pages?"}' | head -c 400
```

The other five presets are in `frontend/src/lib/presets.ts`. A question that is not a preset returns `503` without a key; that is expected.

Sixth preset, key-free (OAI inspections that escalated to a Warning Letter and a Recall, with official CFR citations). Expect `"cached":true`, a non-empty `answer` and `graph`:

```bash
curl -s --noproxy '*' -X POST $B/api/agent/query -H 'Content-Type: application/json' \
  -d '{"question":"Which OAI inspections escalated to a Warning Letter and a Recall, and which CFRs did FDA cite?"}' | head -c 400
```

FDA classification and official citations. `/api/filters` must list the classifications (`OAI`, `VAI`, `NAI`, each with a `count`); an OAI inspection from the classification search filter must return `classification` and at least one observation with `official_citation` (fields `cfr`, `short_description`, `cite_id`, `score`, `method`):

```bash
curl -s --noproxy '*' $B/api/filters | python3 -c "import sys,json; print(json.load(sys.stdin)['classifications'])"
ID=$(curl -s --noproxy '*' -X POST $B/api/search -H 'Content-Type: application/json' \
  -d '{"query":"sterile","scope":"483_docs","mode":"fulltext","limit":1,"classification":"OAI"}' \
  | python3 -c "import sys,json; print(json.load(sys.stdin)['results'][0]['inspection_id'])")
echo "$ID"
curl -s --noproxy '*' "$B/api/inspection/$ID" | python3 -c "
import sys,json
d=json.load(sys.stdin)
print(d['inspection']['classification'], d['inspection']['classification_full'])
o=[x for x in d['observations'] if x.get('official_citation')]
print(len(o), 'observations with official_citation'); print(o[0]['official_citation'])"
```

Bundled PDF (expect `200 application/pdf`; list stems with `ls data/sample_pdfs`):

```bash
curl -s --noproxy '*' -o /dev/null -w '%{http_code} %{content_type}\n' "$B/api/pdf/3010589333__Right_Value_Drug_Stores_LLC__296428"
```

MCP over the Relate port (needs the `Accept` header). Expect `"isError":false` and a `rows` array in the text payload:

```bash
curl -s --noproxy '*' -X POST http://127.0.0.1:8006 -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"read_cypher","arguments":{"statement":"MATCH (n:Inspection) RETURN count(n) AS n"}}}'
```

Tests (live tests read `RELATE_HTTP_URL`; point it at your Relate HTTP port). Expect all tests pass:

```bash
RELATE_HTTP_URL=http://127.0.0.1:7481 python -m pytest tests/ -q
```

Optional browser E2E (24 checks; downloads Chromium, about 150 MB; skip if offline):

```bash
python -m pip install playwright && python -m playwright install chromium
OPAQUE_URL=http://127.0.0.1:8484/ python tests/e2e_ui_audit.py
```

## 4. Explore

CLI against the file (read-only, works while the demo runs):

```bash
relate query --database data/fda483_demo.rl --read-only \
  "MATCH (e:Establishment)<-[:AT_ESTABLISHMENT]-(i:Inspection)-[esc:ESCALATED_TO]->(w:WarningLetter) WHERE esc.days_after_483 >= 0 RETURN coalesce(e.fda_legal_name, i.firm_name) AS firm, esc.days_after_483 AS days, w.id AS warning_letter ORDER BY days ASC LIMIT 5"
```

The same statement runs through MCP `read_cypher` with `{"statement": "..."}`. Piped CLI output is compact; add `--json` for JSON. `references/queries.md` has the escalation, Observation #1 page, CFR, 483 to Warning Letter to Recall, repeat-offender, fulltext and index queries. Before writing new Cypher, run `MATCH (n:Label) RETURN keys(n) LIMIT 1` to confirm property names.

To see the UI, open `http://127.0.0.1:8484` (starter prompts, Search, graph canvas, Inspector with the PDF at the cited page).

## 5. Optional API key (live chat and semantic search)

- Provider: OpenRouter. Chat model (locked): `deepseek/deepseek-v4.1-flash-1017:floor`. Embeddings: `qwen/qwen3-embedding-8b` (2048-d).
- Put the key in `.env` (`cp .env.example .env`, then set `OPENROUTER_API_KEY=`) or `export OPENROUTER_API_KEY=...`, then restart the script. `.env` is gitignored.
- It unlocks free-form chat questions, follow-ups, and semantic or hybrid search. Chat is rate limited per IP (see `.env.example`).
- Never print, log, echo or commit the key. Ask the user to supply it; do not search the machine for one.

## 6. Safety

- The store is read-only by design: `relate serve --read-only`, and the backend opens the file read-only. Never write to `data/fda483_demo.rl` and never run write Cypher against it. For experiments use `:memory:` or a copy.
- Relate runs with `--auth none` on 127.0.0.1. Do not expose these ports publicly or bind them to other interfaces.
- Stop only what you started, by PID: `kill "$(cat /tmp/opaque.pid)"`. The script stops both its child processes. Confirm the ports are free afterwards. Never `pkill -f` with a pattern.
- Do not change git state, `.env.example`, or files outside the repo unless asked.

## 7. Report

Summarize: versions (`relate --version`, Python, Node), health and engine results (including the README comparison), each check above as pass or fail, pytest result, E2E result (x/24) if run, and anything that failed with the log line. Then stop the demo.
