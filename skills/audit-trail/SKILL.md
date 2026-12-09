---
name: audit-trail
description: Onboard a user end to end (ask about an OpenRouter key, set it up safely), install, run, open and verify Audit Trail (FDA 483 → Warning Letter → Recall graph on Relate) for judging or evaluation; use when asked to set up, run, open, test or explore this repository.
version: 1.1.0
---

# Audit Trail

Audit Trail loads FDA Form 483 inspections, Warning Letters and Recalls into one Relate graph (single file `data/fda483_demo.rl`) with a FastAPI backend and a React UI. Everything below runs locally, read-only, and needs no API key except live chat.

Run all commands from the repo root (the folder with `README.md` and `scripts/`). `npx skills add` installs only this skill file, not the app: if the current folder has no `scripts/start_demo.sh`, first run `git clone https://github.com/ChrisD-7/audit-trail.git && cd audit-trail` (ask the user where to put it if unclear). Examples use the default ports: web 8484, Relate HTTP 7481, MCP 8006.

## 0. Onboarding (do this first: you handle everything, the user only answers questions)

### 0.1 Ask the user what they want (one message, then wait)

Ask exactly this, in plain words:

> I will set up Audit Trail for you. Two quick choices:
> 1. **Live AI chat?** Free-form questions and semantic search need an **OpenRouter API key** (models: `deepseek/deepseek-v4.1-flash-1017:floor` for chat, `qwen/qwen3-embedding-8b` for embeddings; a few cents for a judging session). Without a key you still get search, the graph, PDFs, the 7 starter questions and the Relate engine view. **Key or no key?**
> 2. **If key:** how do you want to give it? (a) you paste it into `.env` yourself — most private, I prepare the file; (b) it is already in your environment as `OPENROUTER_API_KEY`; (c) paste it here and I write it to `.env` (it will then be visible in this chat log — use a dedicated key with a spending limit, and delete it after judging).
> 3. **Many test questions?** By default live chat allows 4 questions a minute and 5 a day per user. Say if you want a higher daily limit for your own testing.

Rules for keys: never print, echo, log or commit a key; never search the machine for one; never put it in a URL or a command-line argument that other users could see in `ps`; only write it to `.env` (gitignored) with mode 600.

### 0.2 Install and start (always)

```bash
# Tools: Relate CLI, Python 3.11+, Node 20+ (Node only builds the UI once)
command -v relate >/dev/null || { curl -sSfL https://relatedb.ai/install.sh | bash; export PATH="$HOME/.local/bin:$PATH"; }
python3 -m venv .venv && . .venv/bin/activate && python -m pip install -q -r requirements.txt
```

### 0.3 Set up the key (only if the user wants live chat)

```bash
umask 077; [ -f .env ] || cp .env.example .env; chmod 600 .env
```
- **(a) User edits the file:** tell them: "Open `.env` in this folder and replace `your_openrouter_key_here` on the `OPENROUTER_API_KEY=` line with your key, save, and tell me 'done'." Wait for "done".
- **(b) Already in the environment:** check presence without printing it: `[ -n "${OPENROUTER_API_KEY:-}" ] && echo "key present (${#OPENROUTER_API_KEY} chars)"`. The start script uses it directly; no file needed.
- **(c) User pasted it:** write it without echoing it to the terminal output, e.g. with Python: `python - <<'EOF'` that reads `.env`, replaces the `OPENROUTER_API_KEY=` line with the key, and writes the file back (mode 600). Do not repeat the key in your reply.
- **Higher daily limit (if asked):** set `DAILY_AGENT_LIMIT=<n>` in `.env` (the app's per-user cap); keep `.env` out of git.

Validate the key with OpenRouter's free key-info endpoint (prints only status and spend, never the key):
```bash
python - <<'EOF'
import os, re, json, urllib.request, pathlib
key = os.environ.get("OPENROUTER_API_KEY", "")
if not key and pathlib.Path(".env").exists():
    m = re.search(r"^OPENROUTER_API_KEY=(.*)$", pathlib.Path(".env").read_text(), re.M)
    key = (m.group(1).strip().strip('"\'') if m else "")
if not key or key == "your_openrouter_key_here":
    print("NO KEY SET"); raise SystemExit(1)
req = urllib.request.Request("https://openrouter.ai/api/v1/key", headers={"Authorization": f"Bearer {key}"})
try:
    d = json.load(urllib.request.urlopen(req, timeout=15)).get("data", {})
    print("KEY OK · usage:", d.get("usage"), "· limit:", d.get("limit"))
except Exception as e:
    print("KEY REJECTED:", getattr(e, "code", e))
EOF
```
If it says `KEY REJECTED` or `NO KEY SET`, tell the user plainly and offer to continue without a key.

### 0.4 Start, wait, open

```bash
# use PORT / RELATE_HTTP_PORT / RELATE_MCP_PORT if 8484 / 7481 / 8006 are busy
./scripts/start_demo.sh > /tmp/audit-trail.log 2>&1 &
for i in $(seq 1 90); do curl -s --noproxy '*' http://127.0.0.1:8484/api/health | grep -q '"status":"ok"' && break; sleep 2; done
curl -s --noproxy '*' http://127.0.0.1:8484/api/health | python -c "import sys,json; d=json.load(sys.stdin); print('ready:', d['status'], '| live AI chat:', d.get('live_ai_enabled'))"
URL=http://127.0.0.1:8484
(xdg-open "$URL" || open "$URL" || cmd.exe /c start "$URL") >/dev/null 2>&1 || echo "Open $URL in your browser"
```
- If the user wanted live chat, `live AI chat` must be `True`. If it is `False`, the key was not picked up: check `grep 'OpenRouter Key' /tmp/audit-trail.log` (shows only "configured" or "not set"), fix, and restart (stop by PID, section 6).
- Optional proof that chat works (costs a fraction of a cent): `curl -s --noproxy '*' -X POST http://127.0.0.1:8484/api/agent/query -H 'Content-Type: application/json' -d '{"question":"How many OAI inspections escalated to a Warning Letter?"}'` → an `answer` and a `graph` with nodes.
- Headless or remote machine: give the URL (or forward the port); if Playwright is installed, save a screenshot: `python -c "from playwright.sync_api import sync_playwright as p; b=p().start().chromium.launch(); pg=b.new_page(viewport={'width':1440,'height':900}); pg.goto('http://127.0.0.1:8484'); pg.wait_for_timeout(2000); pg.screenshot(path='audit-trail.png')"`.

### 0.5 Tell the user (then stop talking about setup)

"Audit Trail is running at http://127.0.0.1:8484 (live AI chat: on/off). Try a starter question, click a graph node to open the Inspector at the exact PDF page, and press **Relate** (top right) for the engine view and the MCP config for your own agent." When they are done, stop the demo by PID (section 6). Run the full checks in sections 2–3 only if asked to verify.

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

Docker instead of steps 3 and 4: `docker build -t audit-trail . && docker run --rm -p 8484:8484 audit-trail`. Then use only the web port (8484) in the checks below; the Relate HTTP and MCP ports and the CLI steps need the script or a local `relate`.

## 2. Run

Start in the background and keep the PID. Check the ports first (`ss -ltn | grep -E ':(8484|7481|8006)\b'`); if any is busy, use overrides:

```bash
. .venv/bin/activate
PORT=8484 RELATE_HTTP_PORT=7481 RELATE_MCP_PORT=8006 ./scripts/start_demo.sh > /tmp/audit-trail.log 2>&1 &
echo $! > /tmp/audit-trail.pid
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
AUDIT_TRAIL_URL=http://127.0.0.1:8484/ python tests/e2e_ui_audit.py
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
- Set it up with the onboarding flow in section 0.3 (user edits `.env`, environment variable, or pasted key written to `.env` with mode 600), validate it with the key-info check, restart, and confirm `live_ai_enabled: true` in `/api/health`. `.env` is gitignored.
- It unlocks free-form chat questions, follow-ups, and semantic or hybrid search. Chat is rate limited per IP (see `.env.example`).
- Never print, log, echo or commit the key. Ask the user to supply it; do not search the machine for one.

## 6. Safety

- The store is read-only by design: `relate serve --read-only`, and the backend opens the file read-only. Never write to `data/fda483_demo.rl` and never run write Cypher against it. For experiments use `:memory:` or a copy.
- Relate runs with `--auth none` on 127.0.0.1. Do not expose these ports publicly or bind them to other interfaces.
- Stop only what you started, by PID: `kill "$(cat /tmp/audit-trail.pid)"`. The script stops both its child processes. Confirm the ports are free afterwards. Never `pkill -f` with a pattern.
- Do not change git state, `.env.example`, or files outside the repo unless asked.

## 7. Report

Summarize: versions (`relate --version`, Python, Node), health and engine results (including the README comparison), each check above as pass or fail, pytest result, E2E result (x/24) if run, and anything that failed with the log line. Then stop the demo.
