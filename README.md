# Opaque

Ask how an FDA inspection finding became a Warning Letter and a Recall — and land on the exact PDF page that proves it.

![Opaque: chat answer with the RelateGraph canvas](docs/screenshots/01-chat-graph.png)

Built on Relate (single-file graph store) · MIT

## Use case

**Who:** pharma and biotech quality and regulatory teams, auditors, consultants, and investors doing diligence on a manufacturer.

**Problem:** FDA Form 483s, Warning Letters and Recalls live in separate FDA systems and scanned PDFs. Following "this observation → this Warning Letter 489 days later → this recall" by hand takes hours. Opaque loads all three record types into one connected graph, so a question becomes a multi-hop traversal and every answer links back to the source page.

**Relationships that matter:**

| Relationship | Why it matters |
|---|---|
| `Inspection -[:AT_ESTABLISHMENT]-> Establishment -[:KNOWN_AS]-> Firm` | Resolves an FDA Establishment Identifier (FEI) to the firm names it has used |
| `Inspection -[:HAS_OBSERVATION]-> Observation -[:CITES]-> CFRCitation` | Which 21 CFR sections inspectors cite, and where |
| `Inspection -[:ESCALATED_TO {days_after_483}]-> WarningLetter` | How fast, and whether, a 483 became a Warning Letter |
| `Establishment -[:RECEIVED_WARNING_LETTER]-> WarningLetter` | All Warning Letters for a site, escalated or not |
| `Establishment -[:HAD_RECALL]-> Recall`, `Inspection -[:RELATED_RECALL]-> Recall` | Recalls tied to a site, and recalls close in time to an inspection |
| `Inspection -[:SIGNED_BY]-> Inspector`, `-[:ISSUED_BY]-> DistrictOffice`, `-[:ISSUED_TO]-> ReportRecipient` | Who signed, which district office, who received it |
| `pdf_page`, `pdf_page_end` on `Observation` | Page-level provenance, so the Inspector opens `file.pdf#page=N` |

**Example questions** (these are the built-in starter prompts):

- Which FDA-verified establishments escalated fastest from Form 483 to a Warning Letter, and what were their Observation #1 findings and exact PDF pages?
- Which 21 CFR citations appear most frequently in Form 483s that escalated to Warning Letters, with example observations and PDF page numbers?
- Which establishments have multiple Form 483 inspections or multiple Warning Letters, and which countries have the most escalations?

| | |
|---|---|
| ![Inspector opens the PDF page](docs/screenshots/02-inspector-pdf.png) | ![Search over Recalls](docs/screenshots/03-search-recalls.png) |
| Inspector: record details plus the Form 483 PDF | Search: fulltext (and semantic, with a key) per record type |

## How it uses Relate

- **Mode:** single file
- **Why this mode:** the whole graph ships as one portable `.rl` file inside the repo, so judges clone it and query the same data we do. It is always opened read-only (by `relate serve --read-only`, or in-process by the backend), so the demo cannot be corrupted. At about 40 MiB it holds the graph, 4 HNSW vector indexes and 3 fulltext indexes. It is easy to inspect with the `relate` CLI, and the same file is served over the HTTP Query API v2 and over MCP.
- **What the graph models:** Form 483 inspections, their observations and CFR citations, the establishments (FEI) and firms behind them, and the Warning Letters and Recalls those establishments later received, with page-level PDF provenance.

```mermaid
graph LR
  Inspection -->|AT_ESTABLISHMENT 140| Establishment
  Establishment -->|KNOWN_AS 196| Firm
  Inspection -->|HAS_OBSERVATION 1169| Observation
  Observation -->|CITES 39| CFRCitation
  Inspection -->|SIGNED_BY 286| Inspector
  Inspection -->|ISSUED_BY 140| DistrictOffice
  Inspection -->|ISSUED_TO 140| ReportRecipient
  Inspection -->|ESCALATED_TO 144| WarningLetter
  Establishment -->|RECEIVED_WARNING_LETTER 191| WarningLetter
  Establishment -->|HAD_RECALL 120| Recall
  Inspection -->|RELATED_RECALL 18| Recall
```

Node counts in the bundled store: Observation 1,169 · Inspector 216 · WarningLetter 193 · Firm 188 · Establishment 177 · Inspection 140 · ReportRecipient 137 · Recall 120 · DistrictOffice 34 · CFRCitation 29 (2,403 nodes, 2,583 relationships, 18/18 indexes online).

### Relate capabilities used

- Single-file store (`data/fda483_demo.rl`)
- `relate serve --read-only` HTTP Query API v2 (`POST /db/neo4j/query/v2`), used by the backend when `RELATE_MODE=http` or if embedded access falls back, and always available to external tools
- Access: by default the backend opens the single `.rl` in-process with the Relate Python library (`relate-db`, no network hop). `relate serve` runs alongside for MCP and the HTTP API, and `RELATE_MODE=http` switches the app to query it over HTTP. If the library or store can't be opened, the app logs one line and falls back to HTTP automatically.
- MCP server (streamable HTTP) for external AI agents, from the same process
- Cypher multi-hop traversals (Establishment → Inspection → Warning Letter / Recall, Observation → CFR citation)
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

# Most-cited CFR sections in escalated 483s
relate query --database data/fda483_demo.rl --read-only \
  "MATCH (c:CFRCitation)<-[:CITES]-(o:Observation)<-[:HAS_OBSERVATION]-(i:Inspection)-[:ESCALATED_TO]->(w:WarningLetter) RETURN c.key AS cfr, count(DISTINCT i) AS escalated_483s ORDER BY escalated_483s DESC LIMIT 5"

# Establishments with the most recalls
relate query --database data/fda483_demo.rl --read-only \
  "MATCH (e:Establishment)-[:HAD_RECALL]->(r:Recall) RETURN e.id AS fei, count(r) AS recalls ORDER BY recalls DESC LIMIT 5"

# Vector and fulltext indexes
relate query --database data/fda483_demo.rl --read-only \
  "SHOW INDEXES YIELD name, type, state WHERE type IN ['VECTOR','FULLTEXT'] RETURN name, type, state"

# Fulltext search with page numbers
relate query --database data/fda483_demo.rl --read-only \
  "MATCH (o:Observation) SEARCH o IN (FULLTEXT INDEX obs_text FOR 'aseptic' LIMIT 5) SCORE AS score RETURN o.id AS id, o.pdf_page AS page, score"
```

## Setup and run

### Prerequisites

- **Relate CLI:** `curl -sSfL https://relatedb.ai/install.sh | bash` (installs to `~/.local/bin`; add it to your `PATH`, then check with `relate --version`). Developed against v1.0.1; the installer fetches the latest release, and v1.5.0 also works (tested in the Docker image).
- **Python 3.11+** (tested on 3.11 and 3.14). A venv is recommended: `python3 -m venv .venv && . .venv/bin/activate && python -m pip install -r requirements.txt`. Activate it before running the script. `start_demo.sh` uses `$PYTHON_BIN` if set, otherwise `python3` on your `PATH`; set `PYTHON_BIN=/path/to/python` to override.
- **Node 20+ and npm**, used once to build the frontend (`start_demo.sh` does it automatically if `frontend/dist` is missing). The first start runs `npm ci` and a build (roughly 10–60 s depending on network); later starts take seconds. Docker needs no local Node.

### Quick start

```bash
git clone https://github.com/ChrisD-7/fda483-relate.git && cd fda483-relate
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
| The 5 starter prompts (cached answers) | Follow-up questions in a chat thread |
| Relate engine popover, MCP server | |

### Let your coding agent set it up

Install the `opaque` skill and ask your coding agent to set up, run and verify Opaque:

```bash
npx skills add https://github.com/ChrisD-7/fda483-relate --skill opaque
```

From a local clone: `npx skills add ./fda483-relate --skill opaque` (add `-a <agent> -y` to skip the prompts). The skill is in `skills/opaque/`.

### For judges: API key

> **Provider:** OpenRouter
> **Chat model (locked):** `deepseek/deepseek-v4.1-flash-1017:floor`
> **Embedding model:** `qwen/qwen3-embedding-8b` (2048-d, used to embed search queries)
>
> **Where to enter your key:** `cp .env.example .env`, set `OPENROUTER_API_KEY=...` in `.env` (or `export OPENROUTER_API_KEY=...`), then restart `./scripts/start_demo.sh`. The script reads `.env` at startup. `.env` is gitignored. No key is committed.

Live chat is rate limited per IP: 4 requests per 60 s burst, plus a daily cap (`DAILY_AGENT_LIMIT`: 5 if unset, 20 in `.env.example`) and a global daily cap of 300. Cached starter prompts, fulltext search and PDF viewing do not use the quota. Raise the limits in `.env` if you need more for testing.

### Docker

```bash
docker build -t opaque .
docker run --rm -p 8484:8484 opaque
# with a key:
docker run --rm -p 8484:8484 -e OPENROUTER_API_KEY=... opaque
# default is in-process; set RELATE_MODE=http to query relate serve over HTTP instead:
docker run --rm -p 8484:8484 -e RELATE_MODE=http opaque
```

### Connect an AI agent over MCP

`relate serve` exposes the same read-only store as an MCP server (streamable HTTP, JSON-RPC at the server root; `/mcp` also works). Tools: `get_schema` and `read_cypher`. `read_cypher` takes `{"statement": "<cypher>"}`, and requests should send `Accept: application/json, text/event-stream`. With the default demo ports:

```json
{
  "mcpServers": {
    "opaque-fda483": { "type": "http", "url": "http://127.0.0.1:8006" }
  }
}
```

```bash
claude mcp add --transport http opaque-fda483 http://127.0.0.1:8006
```

Quick check with curl:

```bash
curl -s -X POST http://127.0.0.1:8006 -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"read_cypher","arguments":{"statement":"MATCH (n) RETURN count(n) AS n"}}}'
```

The **Relate** popover in the app has a **Copy MCP config** button that copies this snippet with your running port.

### Tests

```bash
python -m pytest tests/ -q          # unit and live-store tests; needs the demo running for the live ones
```

The live tests read `RELATE_HTTP_URL` (default `http://127.0.0.1:7481`, the demo's default Relate HTTP port); set it if you changed `RELATE_HTTP_PORT`, for example `RELATE_HTTP_URL=http://127.0.0.1:7500 python -m pytest tests/ -q`.

Browser E2E audit (22 checks; needs `python -m pip install playwright && python -m playwright install chromium`, which downloads a browser, ~150 MB):

```bash
OPAQUE_URL=http://127.0.0.1:8484/ python tests/e2e_ui_audit.py
```

### Optional: hosting

`scripts/start_prod.sh` and `scripts/start_tunnel.sh` are optional helpers for serving a larger store behind a Cloudflare tunnel. They are not needed for the demo.

## Where the data lives

| Path | What |
|---|---|
| `data/fda483_demo.rl` | The persistent Relate store (single file, about 40 MiB): 2,403 nodes, 2,583 relationships, 4 vector and 3 fulltext indexes |
| `data/sample_pdfs/` | 15 public FDA Form 483 PDFs (about 22 MiB), opened by the Inspector at the cited page |
| `data/fda_media_urls.json` | Links back to fda.gov for PDFs that are not bundled |

The store is a subset of a larger private store. Every document in it is a public FDA record.

## Disclosures

- **Prior work:** The public FDA documents in the bundled store were OCR'd and structured, and a first version of the inspection graph schema was designed, with the author's own earlier private data pipeline before the contest period. That pipeline is not part of this repository or this submission. Built during the contest period (Nov 11 – Dec 11, 2026): the port of the graph to Relate and its extension with Warning Letters, Recalls, page-level PDF provenance and vector/fulltext indexes; the bundled `.rl` store; and everything in this repository (backend, frontend, chat agent, tests).
- **AI tools used to build it:** Developed with Claude Code (Anthropic) as an AI coding assistant.
- **AI models at runtime (via OpenRouter, key supplied by the user):**
  - Chat agent: `deepseek/deepseek-v4.1-flash-1017:floor`, locked; requests to use another model are rejected.
  - Embeddings: `qwen/qwen3-embedding-8b`, 2048-d.
  - Guardrails: prompt-injection pre-filter, 600-character prompt cap, FDA-domain scope lock, read-only Cypher validator (writes are rejected before they reach Relate), and the rate limits above. Chat history lives in the browser tab only; nothing is stored server-side.
- **Third-party software:** Relate (Apache-2.0). Python: FastAPI, Uvicorn, httpx, Pydantic, python-dotenv, pytest, ReportLab; Playwright for the optional E2E script. Frontend: React, react-markdown, remark-gfm, Motion, lucide-react, Tailwind CSS, Vite, TypeScript, clsx, tailwind-merge, border-beam, thinking-orbs. See the package manifests (`requirements.txt`, `frontend/package.json`) for versions and licenses.
- **Data:** public U.S. FDA records only; no private data.
- **Trademarks:** Not affiliated with or endorsed by Neo4j. Relate is a trademark of Neo4j, Inc.
- **License:** [MIT](LICENSE).

This repository is tagged `relate` and `relate-neo4j-hackathon`.
