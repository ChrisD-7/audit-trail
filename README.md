# Audit Trail

**Audit Trail: FDA inspections, warning letters and recalls, connected, and every answer traced back to the page.**

Ask how an FDA inspection finding became a Warning Letter and a Recall, see FDA's own classification (OAI, VAI or NAI) and official citation for it, and land on the exact PDF page that proves it.

![Audit Trail: chat answer with the RelateGraph canvas](docs/screenshots/01-chat-graph.png)

Built on Relate (single-file graph store) · app code licensed under AGPL-3.0

**2-minute demo (1:41):** ([offline MP4](docs/audit_trail_demo_2min.mp4))

[![Audit Trail 2-minute demo](https://img.youtube.com/vi/zLHIGZdkNrY/maxresdefault.jpg)](https://youtu.be/zLHIGZdkNrY)

**Deep-dive walkthrough (4:45):** [Watch full walkthrough on YouTube](https://youtu.be/1IvekhWfdt0)

**Live demo (full dataset):** https://algorithm-meaningful-lawyer-bras.trycloudflare.com (link updated 2026-12-13). The host computer restarted on 2026-12-12, and the temporary tunnel got a new address. Only this link changed. The code and data are the same as in the 2026-12-11 submission. It runs the full public store (2,860 Form 483s, 16,453 observations, 4,347 Warning Letters, 7,906 recalls). The repo bundles a smaller 280-inspection file, so local counts are lower. The link is a temporary Cloudflare tunnel: if it does not load, run the app locally (see below).

**Fastest way to try it:** ask your coding agent to run `npx skills add https://github.com/ChrisD-7/audit-trail --skill audit-trail`, then say "set up and open Audit Trail". The agent asks whether you want live AI chat (and, if so, helps you add your OpenRouter key safely), then installs, starts and opens the app at http://127.0.0.1:8484. Everything except live chat works without a key. Manual steps are in [Setup and run](#setup-and-run).

## Use case

**Who:** pharma and biotech quality and regulatory teams, auditors, consultants, and investors doing diligence on a manufacturer.

**Problem:** FDA Form 483s, Warning Letters and Recalls live in separate FDA systems and scanned PDFs. Following "this observation → this Warning Letter 489 days later → this recall" by hand takes hours, and FDA's own classification and official citation for the inspection sit in yet another place. Audit Trail loads all of it into one connected graph, so a question becomes a multi-hop traversal and every answer links back to the source page.

**Relationships that matter:**

| Relationship | Why it matters |
|---|---|
| `Inspection -[:AT_ESTABLISHMENT]-> Establishment -[:KNOWN_AS]-> Firm` | Resolves an FDA Establishment Identifier (FEI) to the firm names it has used |
| `Inspection -[:HAS_OBSERVATION]-> Observation -[:CITES]-> CFRCitation` | CFR references printed on the form itself (rare; most 483s omit them) |
| `Inspection -[:ESCALATED_TO {days_after_483}]-> WarningLetter` | How fast, and whether, a 483 became a Warning Letter |
| `Establishment -[:RECEIVED_WARNING_LETTER]-> WarningLetter` | All Warning Letters for a site, escalated or not |
| `Establishment -[:HAD_RECALL]-> Recall`, `Inspection -[:RELATED_RECALL]-> Recall` | Recalls tied to a site, and recalls close in time to an inspection |
| `Observation -[:OFFICIAL_CITATION {score, method}]-> FDACitation -[:UNDER]-> CFRCitation` | FDA's own citation (CFR section, short description, cite ID, national frequency) for each observation, matched from public FDA data, and the CFR section it falls under |
| `Establishment -[:SUBJECT_OF_ACTION]-> ComplianceAction`, `Establishment -[:HAD_IMPORT_REFUSAL]-> ImportRefusal` | FDA Data Dashboard injunctions and seizures, and refused import shipments, matched to the site by FEI. Supplier-risk signals that come after the 483 |
| `WarningLetter.fda_dashboard_confirmed` | `true` when the FDA Data Dashboard also lists the Warning Letter (`dashboard_action_date` is its date) |
| `Inspection.classification` (`OAI`, `VAI`, `NAI`) | FDA's inspection outcome, so you can ask which Official Action Indicated inspections escalated to a Warning Letter and a Recall |
| `Inspection -[:SIGNED_BY]-> Inspector`, `-[:ISSUED_BY]-> DistrictOffice`, `-[:ISSUED_TO]-> ReportRecipient` | Who signed, which district office, who received it |
| `pdf_page`, `pdf_page_end` on `Observation` | Page-level provenance, so the Inspector opens `file.pdf#page=N` |

**Example questions** (the built-in starter prompts, seven in all; five are shown here):

- Which FDA-verified establishments escalated fastest from Form 483 to a Warning Letter, and what were their Observation #1 findings and exact PDF pages?
- Which 21 CFR citations appear most frequently in Form 483s that escalated to Warning Letters, with example observations and PDF page numbers?
- Which establishments have multiple Form 483 inspections or multiple Warning Letters, and which countries have the most escalations?
- Which OAI inspections escalated to a Warning Letter and a Recall, and which CFRs did FDA cite?
- Which sites with a 483 later got an injunction, seizure or import refusal?

| | |
|---|---|
| ![Inspector opens the PDF page](docs/screenshots/02-inspector-pdf.png) | ![Search over Recalls](docs/screenshots/03-search-recalls.png) |
| Inspector: OAI badge, official FDA citation chip and the Form 483 PDF | Search: fulltext (and semantic, with a key) per record type |

## How it uses Relate

- **Mode:** single file
- **Why this mode:** the whole graph ships as one portable `.rl` file inside the repo, so judges clone it and query the same data we do. It is always opened read-only (by `relate serve --read-only`, or in-process by the backend), so the demo cannot be corrupted. At about 86 MiB it holds the graph, 4 HNSW vector indexes and 3 fulltext indexes. It is easy to inspect with the `relate` CLI, and the same file is served over the HTTP Query API v2 and over MCP.
- **What the graph models:** Form 483 inspections, their observations and CFR citations, the establishments (FEI) and firms behind them, and the Warning Letters and Recalls those establishments later received, with page-level PDF provenance. It also holds FDA's inspection classification (OAI, VAI, NAI) and official citations from the FDA Data Dashboard.

```mermaid
graph LR
  Inspection -->|AT_ESTABLISHMENT 280| Establishment
  Establishment -->|KNOWN_AS 367| Firm
  Inspection -->|HAS_OBSERVATION 2482| Observation
  Observation -->|CITES 39| CFRCitation
  Observation -->|OFFICIAL_CITATION 1892| FDACitation
  FDACitation -->|UNDER 774| CFRCitation
  Inspection -->|SIGNED_BY 590| Inspector
  Inspection -->|ISSUED_BY 280| DistrictOffice
  Inspection -->|ISSUED_TO 280| ReportRecipient
  Inspection -->|ESCALATED_TO 286| WarningLetter
  Establishment -->|RECEIVED_WARNING_LETTER 331| WarningLetter
  Establishment -->|HAD_RECALL 461| Recall
  Inspection -->|RELATED_RECALL 290| Recall
  Establishment -->|SUBJECT_OF_ACTION 25| ComplianceAction
  Establishment -->|HAD_IMPORT_REFUSAL 556| ImportRefusal
```

`Inspection` nodes carry a `classification` property (`OAI`, `VAI` or `NAI`; `null` where no dashboard match was found).

Node counts in the bundled store: Observation 2,482 · FDACitation 774 · ImportRefusal 554 · Recall 454 · Inspector 389 · Firm 356 · WarningLetter 334 · CFRCitation 329 · Establishment 303 · Inspection 280 · ReportRecipient 269 · DistrictOffice 41 · ComplianceAction 25 (6,590 nodes, 8,933 relationships, 25/25 indexes online). `ComplianceAction` is 18 injunctions and 7 seizures; 305 of the 334 Warning Letters are `fda_dashboard_confirmed`. Only some sites have an action or refusal, because the Data Dashboard lists only part of the record. Inspection classification: OAI 254 · VAI 5 · NAI 2 · none 19. Of the 1,892 `OFFICIAL_CITATION` links, 1,324 come from the FDA Data Dashboard and 568 from matching observation wording to the FDA citation library.

### Relate capabilities used

- Single-file store (`data/fda483_demo.rl`)
- `relate serve --read-only` HTTP Query API v2 (`POST /db/neo4j/query/v2`), used by the backend when `RELATE_MODE=http` or if embedded access falls back, and always available to external tools
- Access: by default the backend opens the single `.rl` in-process with the Relate Python library (`relate-db`, no network hop). `relate serve` runs alongside for MCP and the HTTP API, and `RELATE_MODE=http` switches the app to query it over HTTP. If the library or store can't be opened, the app logs one line and falls back to HTTP automatically.
- MCP server (streamable HTTP) for external AI agents, from the same process
- Cypher multi-hop traversals (Establishment → Inspection → Warning Letter / Recall, Observation → official FDA citation → CFR section)
- 4 HNSW vector indexes, 2048-d cosine: `obs_emb` (Observation), `doc_emb` (Inspection), `wl_emb` (WarningLetter), `recall_emb` (Recall), using `qwen/qwen3-embedding-8b`
- 3 fulltext indexes: `obs_text`, `wl_text`, `recall_text`
- Hybrid retrieval: vector and fulltext hits fused by reciprocal rank fusion
- Live engine telemetry in the app (the **Relate** button, top right): store size, counts, index health, query latency

![Relate engine popover](docs/screenshots/04-relate-engine.png)

### Queries the app runs

Escalation traversal (the "fastest escalations" preset, trimmed):

```cypher
MATCH (e:Establishment)<-[:AT_ESTABLISHMENT]-(i:Inspection)-[esc:ESCALATED_TO]->(w:WarningLetter)
WHERE esc.days_after_483 >= 0
OPTIONAL MATCH (i)-[:HAS_OBSERVATION]->(o:Observation)
WITH e, i, esc, w, o ORDER BY esc.days_after_483 ASC, o.ordinal ASC
WITH e, i, esc, w, collect(o)[0] AS obs1
RETURN coalesce(e.fda_legal_name, i.firm_name) AS firm, esc.days_after_483 AS days,
       w.id AS warning_letter, obs1.pdf_page AS page
```

Fulltext search over observations (used by Search and hybrid retrieval):

```cypher
MATCH (o:Observation) SEARCH o IN (FULLTEXT INDEX obs_text FOR $ft_q LIMIT $ft_cap) SCORE AS score
RETURN o, score
```

### Inspect the store yourself

Run from the repo root (requires the `relate` CLI, see Prerequisites). The commands also work while the demo server is running. Every command here was run against the bundled file.

```bash
# Node counts by label
relate query --database data/fda483_demo.rl --read-only \
  "MATCH (n) RETURN labels(n)[0] AS label, count(*) AS n ORDER BY n DESC"

# Fastest 483 -> Warning Letter escalations
relate query --database data/fda483_demo.rl --read-only \
  "MATCH (e:Establishment)<-[:AT_ESTABLISHMENT]-(i:Inspection)-[esc:ESCALATED_TO]->(w:WarningLetter) WHERE esc.days_after_483 >= 0 RETURN coalesce(e.fda_legal_name, i.firm_name) AS firm, esc.days_after_483 AS days, w.id AS warning_letter ORDER BY days ASC LIMIT 5"

# Establishments with the most recalls
relate query --database data/fda483_demo.rl --read-only \
  "MATCH (e:Establishment)-[:HAD_RECALL]->(r:Recall) RETURN e.id AS fei, count(r) AS recalls ORDER BY recalls DESC LIMIT 5"

# OAI inspections -> Warning Letter -> related Recalls
relate query --database data/fda483_demo.rl --read-only \
  "MATCH (i:Inspection {classification:'OAI'})-[esc:ESCALATED_TO]->(w:WarningLetter) OPTIONAL MATCH (i)-[:RELATED_RECALL]->(r:Recall) RETURN i.firm_name AS firm, i.classification AS class, esc.days_after_483 AS days, w.id AS warning_letter, count(DISTINCT r) AS recalls ORDER BY recalls DESC, days ASC LIMIT 5"

# Official FDA CFR citations most common in 483s that escalated to a Warning Letter
relate query --database data/fda483_demo.rl --read-only \
  "MATCH (i:Inspection)-[:ESCALATED_TO]->(w:WarningLetter), (i)-[:HAS_OBSERVATION]->(o:Observation)-[:OFFICIAL_CITATION]->(f:FDACitation) RETURN f.cfr AS official_cfr, count(DISTINCT i) AS escalated_483s ORDER BY escalated_483s DESC LIMIT 5"

# Vector and fulltext indexes
relate query --database data/fda483_demo.rl --read-only \
  "SHOW INDEXES YIELD name, type, state WHERE type IN ['VECTOR','FULLTEXT'] RETURN name, type, state"

# Fulltext search with page numbers
relate query --database data/fda483_demo.rl --read-only \
  "MATCH (o:Observation) SEARCH o IN (FULLTEXT INDEX obs_text FOR 'aseptic' LIMIT 5) SCORE AS score RETURN o.id AS id, o.pdf_page AS page, score"
```

## Setup and run

### Prerequisites

- **Relate CLI:** `curl -sSfL https://relatedb.ai/install.sh | bash` (installs to `~/.local/bin`; add it to your `PATH`, then check with `relate --version`). Developed against v1.0.1; the installer fetches the latest signed v1.x release (v1.5+ works locally and in Docker).
- **Python 3.11+** (tested on 3.11 and 3.14). A venv is recommended: `python3 -m venv .venv && . .venv/bin/activate && python -m pip install -r requirements.txt`. Activate it before running the script. `start_demo.sh` uses `$PYTHON_BIN` if set, otherwise `python3` on your `PATH`; set `PYTHON_BIN=/path/to/python` to override.
- **Node 20+ and npm**, used once to build the frontend (`start_demo.sh` does it automatically if `frontend/dist` is missing). The first start runs `npm ci` and a build (roughly 10–60 s depending on network); later starts take seconds. Docker needs no local Node.

### Quick start

```bash
git clone https://github.com/ChrisD-7/audit-trail.git && cd audit-trail
python3 -m venv .venv && . .venv/bin/activate
python -m pip install -r requirements.txt
./scripts/start_demo.sh
```

Open <http://127.0.0.1:8484> (or `http://127.0.0.1:$PORT` if you changed `PORT`). The script starts `relate serve` (HTTP `7481`, MCP `8006`, read-only) on the bundled store and then the FastAPI app with the React UI on `8484`.

To change ports, set `PORT` (web UI, default `8484`), `RELATE_HTTP_PORT` (default `7481`) and `RELATE_MCP_PORT` (default `8006`) before running the script, for example `PORT=9000 RELATE_HTTP_PORT=7500 RELATE_MCP_PORT=8100 ./scripts/start_demo.sh`.

By default the backend opens the `.rl` read-only in-process via the `relate-db` Python package from `requirements.txt`, and warms the connection at startup. To query `relate serve` over HTTP instead, run `RELATE_MODE=http ./scripts/start_demo.sh`. `relate serve` starts in both modes so MCP and the HTTP API stay available to external tools. Memory: embedded mode adds roughly 300 MB of RAM to the backend process (set `RELATE_EMBEDDED_WORKERS` to raise connections, default 1).

| Works with no API key | Needs an API key |
|---|---|
| Fulltext search across Observations, Form 483s, Warning Letters and Recalls | Semantic (vector) search, hybrid ranking |
| RelateGraph canvas, FEI expansion, Inspector, PDF viewer with page jumps | Live multi-hop chat agent (free-form questions) |
| The 7 starter prompts (cached answers) | Follow-up questions in a chat thread |
| Relate engine popover, MCP server | |

### Let your coding agent set it up

Install the `audit-trail` skill and ask your coding agent to set up, run and verify Audit Trail:

```bash
npx skills add https://github.com/ChrisD-7/audit-trail --skill audit-trail
```

From a local clone: `npx skills add ./audit-trail --skill audit-trail` (add `-a <agent> -y` to skip the prompts). The skill is in `skills/audit-trail/`.

### For judges: API key

> **Provider:** OpenRouter
> **Chat model (locked):** `deepseek/deepseek-v4.1-flash-1017:floor`
> **Embedding model:** `qwen/qwen3-embedding-8b` (2048-d, used to embed search queries)
>
> **Where to enter your key:** `cp .env.example .env`, set `OPENROUTER_API_KEY=...` in `.env` (or `export OPENROUTER_API_KEY=...`), then restart `./scripts/start_demo.sh`. The script reads `.env` at startup. `.env` is gitignored. No key is committed.

Live chat is rate limited per IP: 4 requests per 60 s burst, plus a daily cap (`DAILY_AGENT_LIMIT`: 5 if unset, 20 in `.env.example`) and a global daily cap of 300. Cached starter prompts, fulltext search and PDF viewing do not use the quota. Raise the limits in `.env` if you need more for testing.

### Docker

```bash
docker build -t audit-trail .
docker run --rm -p 8484:8484 audit-trail
# with a key:
docker run --rm -p 8484:8484 -e OPENROUTER_API_KEY=... audit-trail
# default is in-process; set RELATE_MODE=http to query relate serve over HTTP instead:
docker run --rm -p 8484:8484 -e RELATE_MODE=http audit-trail
```

### Connect an AI agent over MCP

`relate serve` exposes the same read-only store as an MCP server (streamable HTTP, JSON-RPC at the server root; `/mcp` also works). Tools: `get_schema` and `read_cypher`. `read_cypher` takes `{"statement": "<cypher>"}`, and requests should send `Accept: application/json, text/event-stream`. With the default demo ports:

```json
{
  "mcpServers": {
    "audit-trail-fda483": { "type": "http", "url": "http://127.0.0.1:8006" }
  }
}
```

```bash
claude mcp add --transport http audit-trail-fda483 http://127.0.0.1:8006
```

Quick check with curl:

```bash
curl -s -X POST http://127.0.0.1:8006 -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"read_cypher","arguments":{"statement":"MATCH (n) RETURN count(n) AS n"}}}'
```

The **Relate** popover in the app has a **Copy MCP config** button that copies this snippet with your running port.

### Tests

`tests/test_submission_requirements.py` checks this repository against the hackathon rules (license, required README sections, model and key disclosure, tools disclosure, video and demo links, no secrets in tracked files, file sizes). Set `AUDIT_TRAIL_VIDEO=<file>` to check the video is at most 2 minutes, and `CHECK_GITHUB=1` to check the repo is public and tagged `relate`.

```bash
python -m pytest tests/ -q          # unit and live-store tests; needs the demo running for the live ones
```

The live tests read `RELATE_HTTP_URL` (default `http://127.0.0.1:7481`, the demo's default Relate HTTP port); set it if you changed `RELATE_HTTP_PORT`, for example `RELATE_HTTP_URL=http://127.0.0.1:7500 python -m pytest tests/ -q`.

Browser E2E audit (29 checks; needs `python -m pip install playwright && python -m playwright install chromium`, which downloads a browser, ~150 MB):

```bash
AUDIT_TRAIL_URL=http://127.0.0.1:8484/ python tests/e2e_ui_audit.py
```

Graph layout quality check (same Playwright setup): lays out the FEI graph for one establishment and the 7 preset answers in Classic and Clean mode, prints edge-crossing and edge-through-card counts, and fails if Clean is worse than Classic or draws an edge through a card:

```bash
AUDIT_TRAIL_URL=http://127.0.0.1:8484/ python tests/graph_layout_crossings.py
```

### Optional: hosting

`scripts/start_prod.sh` and `scripts/start_tunnel.sh` are optional helpers for serving a larger store behind a Cloudflare tunnel. They are not needed for the demo.

## Where the data lives

| Path | What |
|---|---|
| `data/fda483_demo.rl` | The persistent Relate store (single file, about 86 MiB): 280 inspections, 6,590 nodes, 8,933 relationships, 25 indexes (4 vector, 3 fulltext) |
| `data/sample_pdfs/` | 32 public FDA Form 483 PDFs (about 40 MiB), opened by the Inspector at the cited page |
| `data/fda_media_urls.json` | Links back to fda.gov for PDFs that are not bundled |

The bundled store is a curated subset of public FDA records; the full dataset and the data pipeline are not included. Every document in it is a public FDA record.

## Disclosures

- **Prior work:** The public FDA documents in the bundled store were OCR'd and structured, and a first version of the inspection graph schema was designed, with the author's own earlier private data pipeline before the contest period. That pipeline is not part of this repository or this submission. Built during the contest period (Nov 11 – Dec 11, 2026): the port of the graph to Relate and its extension with Warning Letters, Recalls, FDA inspection classification and official citations, page-level PDF provenance and vector/fulltext indexes; the bundled `.rl` store; and everything in this repository (backend, frontend, chat agent, tests).
- **AI tools used to build it:**
  - Claude Code (Anthropic) and Google Antigravity: AI coding tools used to write and edit the code.
  - Google Gemini: OCR and text extraction of the FDA Form 483 PDFs in the earlier private data pipeline (the source of the `observation_text_gemini` field). The pipeline is not part of this repository.
  - Gemini TTS (Google): narration of the deep-dive walkthrough video.
- **AI models at runtime (via OpenRouter, key supplied by the user):**
  - Chat agent: `deepseek/deepseek-v4.1-flash-1017:floor`, locked; requests to use another model are rejected.
  - Embeddings: `qwen/qwen3-embedding-8b`, 2048-d.
  - Guardrails: prompt-injection pre-filter, 600-character prompt cap, FDA-domain scope lock, read-only Cypher validator (writes are rejected before they reach Relate), and the rate limits above. Chat history lives in the browser tab only; nothing is stored server-side.
- **Third-party software:** Relate (Apache-2.0). Python: FastAPI, Uvicorn, httpx, Pydantic, python-dotenv, pytest, ReportLab, relate-db; Playwright for the optional E2E script. Frontend: React, react-markdown, remark-gfm, Motion, elkjs, lucide-react, Tailwind CSS, Vite, TypeScript, clsx, tailwind-merge, border-beam, thinking-orbs. See the package manifests (`requirements.txt`, `frontend/package.json`) for versions and licenses.
- **Data:** public U.S. FDA records only; no private data. Inspection classification (OAI, VAI, NAI) and official citations come from public FDA Data Dashboard exports (Inspections, Inspections Citations) and the FDA citation library FY2006–FY2025, matched to our observations by FEI and inspection date, and by wording with a match score.
- **Trademarks:** Not affiliated with or endorsed by Neo4j. Relate is a trademark of Neo4j, Inc.
- **License:** [GNU AGPL v3.0](LICENSE) (AGPL-3.0-only).

This repository is tagged `relate` and `relate-neo4j-hackathon`.
