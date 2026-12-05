# FDA 483 Relate — Demo Video Script (<= 2:00)

Target runtime: **1 minute 50 seconds** (`1440x900` browser recording on live app, zero login wall).

---

### 0:00 – 0:20 | The Problem & Live RelateDB Architecture
- **Screen:** Open **FDA 483 Relate** (`https://fda483.org` or `http://127.0.0.1:8484`). Highlight the dark `relatedb.ai` workspace top bar fed by `GET /api/health` (`2,602` 483s · `15,479` Obs · `4,308` WLs · `qwen3-embedding-8b` · live `ms` · `fda483.rl`) and the initial live **RelateGraph** canvas on the right.
- **Voiceover:**
  > "FDA Form 483 inspection reports, establishment records, and Warning Letters live in separate silos—thousands of scanned PDFs with no unified query layer. **FDA 483 Relate** packs the entire multi-hop regulatory evidence graph into a single persistent **RelateDB** `.rl` file—serving hybrid search, three unified 2048-dimensional Qwen3 vector indexes, and an MCP server from one read-only process with zero login."

### 0:20 – 0:55 | Chat-First Multi-Hop Agent, Live SSE Streaming & Multi-Turn Memory
- **Screen:**
  1. In **Chat** mode, point out the locked model badge (`deepseek/deepseek-v4.1-flash-1017:floor`), the `600`-character safeguarded prompt box, and click a starter multi-hop preset or ask a live regulatory question (e.g., *"Which sterile drug manufacturers escalated fastest from Form 483 to a Warning Letter?"*).
  2. Show the live SSE stream (`ScanBars` + real-time `Step 1 · run_readonly_cypher · ms · rows` cards), the grounded markdown answer, separate `RelateDB:` vs `Total:` timings, and the right-side **RelateGraph** animating into place for that turn.
  3. Ask a quick follow-up question in the same thread showing the `Context: 1 turn` pill (`history` sent in session-only browser-tab memory) updating the graph dynamically.
- **Voiceover:**
  > "Every question streams live SSE tool steps from RelateDB—executing read-only vector similarity and multi-hop Cypher queries with full query provenance, follow-up thread context in browser memory, and an automatically hydrated regulatory subgraph on the right."

### 0:55 – 1:25 | Interactive `RelateGraph` Dragging & `INSPECTOR & PDF` Evidence
- **Screen:**
  1. Drag an `:Inspection` or `:Observation` node card on the **RelateGraph** canvas to show live orthogonal Manhattan edge re-routing with zero card overlap, then click **Reset** (or **Fit**).
  2. Click a node card (or click a rendered citation chip `[FEI ... · Obs #1 · p.X]`) to switch the right pane to **INSPECTOR & PDF**.
  3. Click observation page pills (`#page=N`), toggle **Compare 3-Engine OCR vs Legacy**, and point out **`Download PDF ↓`** (`/api/pdf/{stem}?download=1`).
- **Voiceover:**
  > "You can drag nodes to rearrange any dense compliance graph with live edge re-routing, or click any node or citation chip to open **Inspector & PDF**—jumping straight to the exact Form 483 PDF page or downloading the official document."

### 1:25 – 1:50 | 3-Index Hybrid `Search` Mode & 10-Second Local Setup
- **Screen:**
  1. Switch to **Search** in the top bar, toggle scope tabs (`All (3 Vector Indexes)`, `Observations (obs_emb)`, `Whole Form 483s (doc_emb)`, `Warning Letters (wl_emb)`) and **Escalated to Warning Letter Only**.
  2. Click a search hit to open the same right-hand PDF + **Expand FEI Subgraph** inspector and expand **Executed Cypher** latency.
- **Voiceover:**
  > "Switch to **Search** anytime to query all three unified `2048d` cosine HNSW indexes alongside fulltext search—and run the entire demo locally out of one 35 MiB `.rl` file with `./scripts/start_demo.sh` in ten seconds."
