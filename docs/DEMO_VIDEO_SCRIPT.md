# Audit Trail: Demo Video Script (target 1:48, hard cap 2:00)

Record your own screen and voice. Public video, no login. The video must show the key-dependent features working (live chat agent) and Relate clearly (single `.rl` file, `relate serve`, engine popover, MCP client).

## Timed script (about 150 words per minute)

| Time | On screen | Voice-over | Words |
|---|---|---|---|
| 0:00-0:12 | Browser on the landing page, then the dark chat view with the RelateGraph canvas visible. | "FDA Form 483s, Warning Letters and Recalls live in separate systems and scanned PDFs. Quality teams, auditors and investors stitch them together by hand. Audit Trail connects them in one graph." | 30 |
| 0:12-0:27 | Terminal, large font. Type `./scripts/start_demo.sh` (already warm: show its output lines "relate serve ... HTTP 7481 / MCP 8006"). Then type `ls -lh data/fda483_demo.rl` (shows 86M). | "One command starts it. The whole graph is a single eighty-six-megabyte Relate file. The app opens it in-process, and relate serve shares it with AI agents over MCP." | 28 |
| 0:27-1:02 | Switch to browser. Click the chat box ("Ask a question or follow up"), paste the question below, press Enter. Show the tool steps streaming (Cypher in code blocks, row counts, ms), then the answer table and the RelateGraph filling with Establishment, Inspection, WarningLetter, Recall nodes. | "Now a question no single FDA system answers: how did Magellan Diagnostics go from a Form 483 to a Warning Letter to a Recall? The agent writes Cypher against Relate. It finds the establishment, follows the escalation edge, one hundred sixteen days to the Warning Letter, then its recalls. Every query is shown, and the same hops build the graph on the right." | 63 |
| 1:02-1:20 | Click the Observation #4 node (or the `[... Obs #4 · p.4]` citation chip). Inspector opens the Form 483 PDF at page 4. Click "Download PDF". | "Every claim cites its source. Click an observation and the Inspector opens the exact page of the original Form 483. One click downloads the PDF." | 25 |
| 1:20-1:23 | Pan to the top of the Inspector: red `OAI` badge next to the FDA Verified badge, and the chip `21 CFR 820.100(a) · Cite 3130` under Official Citation. | "FDA classified this inspection OAI, and the chip shows FDA's official citation." | 12 |
| 1:23-1:40 | Click the top-right "Relate" button: nodes, relationships, indexes 25/25 online, last query ms, access badge "embedded · in-process". Click "Copy MCP config". Cut to terminal: run the MCP command from "Fallbacks" (or Claude Code with the server added) returning Magellan, 116 days, 6 recalls. | "The Relate button shows the live engine: nodes, relationships, twenty-five of twenty-five indexes online and query time in milliseconds. Copy the MCP config, and an agent such as Claude Code queries the same file over MCP." | 36 |
| 1:40-1:48 | Full-screen title card or README top with repo URL: `github.com/ChrisD-7/audit-trail`. | "Audit Trail, for regulatory teams, auditors and investors. A single-file Relate store, AGPL licensed, on GitHub." | 15 |

Total spoken: about 209 words, about 1:24 at 150 wpm. The rest of the 1:48 is silent screen time (typing, the live agent wait of about 12 s, clicks), so speak at a relaxed pace and let the steps stream. If it runs over 1:55, trim the terminal segment, not the chat.

**Chat question (paste, 80 chars):** `How did Magellan Diagnostics go from a Form 483 to a Warning Letter to a Recall?`

Why this one: the Magellan Form 483 has a bundled PDF, escalated in 116 days (CMS:532743), and the demo store links 6 recalls to the establishment (`HAD_RECALL`) and 2 to this inspection by time proximity (`RELATED_RECALL`). It is classified OAI. Obs #4 sits on PDF page 4 (it runs to page 5) and its official citation is `21 CFR 820.100(a)`, Cite 3130. Page numbers match ordinals only for Obs #1 to #6 (Obs #7 starts on p.8), so click Obs #4 specifically.

## Recording setup
1. `cp .env.example .env`, set `OPENROUTER_API_KEY`, then `./scripts/start_demo.sh`. Open http://127.0.0.1:8484. Keep `DAILY_AGENT_LIMIT=20` (or set `DEV_UNLIMITED_LOCAL=1`, local only: it is ignored unless `HOST` is loopback and the request has no proxy headers; never use it for public hosting) so takes do not hit the cap.
2. The bundled store is a 280-inspection subset: expect 6 Magellan recalls on the establishment (2 of them tied to the inspection), not the larger store's count. Do not rehearse against any other build.
3. Pre-warm: ask the question once, then reload. Answers are cached in memory only (same process, same store), so do not restart the script between rehearsal and recording. A repeat of the exact question replays instantly from cache (steps still stream). For a truly live take, change the wording slightly (about 12 s of live agent time).
4. Browser 1440x900 (or 1920x1080), dark theme, zoom 100%, bookmarks bar hidden, other tabs closed, notifications off. Terminal font 20pt or larger, clear history, `cd` into the repo first.
5. Install the MCP client ahead of time: `claude mcp add --transport http audit-trail-fda483 http://127.0.0.1:8006`.

## Shot checklist
- [ ] Landing page and chat view in dark theme, no personal data or bookmarks visible
- [ ] `./scripts/start_demo.sh` output showing HTTP and MCP ports
- [ ] `ls -lh data/fda483_demo.rl` showing 86M
- [ ] Question typed or pasted in the chat box
- [ ] Cypher tool steps visible (code blocks, rows, ms)
- [ ] RelateGraph shows Recall nodes
- [ ] Inspector shows PDF page 4, Download PDF clicked
- [ ] Inspector header shows the OAI badge and the `21 CFR 820.100(a) · Cite 3130` official citation chip (3 seconds)
- [ ] Relate popover: nodes, relationships, 25/25 indexes, ms, Copy MCP config clicked
- [ ] MCP client or curl returns rows from the same store
- [ ] Repo URL on screen at the end; total length 1:48 or less (never over 2:00)

## Fallbacks
- Live LLM slow or failing: click the preset "Fastest 483 to Warning Letter escalations" (cached, instant, graph and citations, no key needed). Presets: fastest_escalations, data_integrity, top_cfr_escalated, sterile_aseptic, repeat_offenders, oai_escalated_recall, action_after_483. Say "a cached starter prompt" in the voice-over.
- Need a PDF jump from a different path: Search, scope Form 483, query `sterile`, open OSRX Inc., Inspector shows its PDF.
- No MCP client available: run this in the terminal (no session handshake needed):

```bash
curl -s -X POST http://127.0.0.1:8006 -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"read_cypher","arguments":{"statement":"MATCH (e:Establishment {id:\"FEI:1218996\"})<-[:AT_ESTABLISHMENT]-(i:Inspection)-[x:ESCALATED_TO]->(w:WarningLetter) MATCH (e)-[:HAD_RECALL]->(r:Recall) RETURN e.fda_legal_name AS firm, x.days_after_483 AS days, w.id AS wl, count(r) AS recalls"}}}'
```

  The rows come back in `result.content[0].text` (JSON: Magellan Diagnostics, Inc., 116, CMS:532743, 6). Pipe through `python3 -c 'import sys,json;print(json.loads(json.load(sys.stdin)["result"]["content"][0]["text"])["rows"])'` for a clean line.

## Upload notes
- YouTube, visibility Public or Unlisted (must play without login). Check the link in a private window.
- Title: `Audit Trail: FDA Form 483 to Warning Letter to Recall in one Relate graph`
- Description template:
  ```
  Audit Trail links FDA Form 483s, Warning Letters and Recalls in a single-file Relate graph, with a live multi-hop agent, page-level PDF citations, and an MCP server over the same store.
  Repo (AGPL-3.0): https://github.com/ChrisD-7/audit-trail
  Built for the Relate by Neo4j hackathon. Public FDA records only.
  ```
- After uploading, add the video link to the README and the Devpost submission.
