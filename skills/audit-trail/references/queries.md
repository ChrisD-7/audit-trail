# Audit Trail: ready Cypher queries

Run each query from the repo root with the CLI (read-only, works while the demo is running):

```bash
relate query --database data/fda483_demo.rl --read-only "<cypher>"
```

Or through MCP (default demo port 8006; use your `RELATE_MCP_PORT`):

```bash
curl -s --noproxy '*' -X POST http://127.0.0.1:8006 \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"read_cypher","arguments":{"statement":"<cypher>"}}}'
```

Escape double quotes inside the statement for JSON (use single quotes in Cypher). Rows are in the `rows` field of the JSON string inside `result.content[0].text`.

Property names below were checked against the bundled store. If a query errors on a property, confirm with `MATCH (n:Label) RETURN keys(n) LIMIT 1`. Do not assume counts; read them from `GET /api/health` and `GET /api/engine`.

## 1. Schema overview

```cypher
MATCH (n) RETURN labels(n)[0] AS label, count(*) AS n ORDER BY n DESC
```

```cypher
MATCH ()-[r]->() RETURN type(r) AS type, count(*) AS n ORDER BY n DESC
```

## 2. Fastest 483 to Warning Letter escalations

```cypher
MATCH (e:Establishment)<-[:AT_ESTABLISHMENT]-(i:Inspection)-[esc:ESCALATED_TO]->(w:WarningLetter)
WHERE esc.days_after_483 >= 0
RETURN coalesce(e.fda_legal_name, i.firm_name) AS firm, esc.days_after_483 AS days, w.id AS warning_letter
ORDER BY days ASC LIMIT 5
```

Expect rows of `firm`, `days`, `warning_letter`, ascending by `days`.

## 3. Observation #1 and exact PDF page for escalated 483s

```cypher
MATCH (i:Inspection)-[esc:ESCALATED_TO]->(w:WarningLetter)
MATCH (i)-[:HAS_OBSERVATION]->(o:Observation {ordinal: 1})
WHERE esc.days_after_483 >= 0
RETURN i.id AS inspection, esc.days_after_483 AS days, o.pdf_page AS pdf_page, substring(o.text, 0, 160) AS observation
ORDER BY days ASC LIMIT 5
```

The page maps to `GET /api/pdf/<stem>#page=<pdf_page>` (the stem is the inspection's `source_file` without `.json`, also returned as `pdf_stem` by `GET /api/inspection/<id>`; only a sample of PDFs is bundled).

## 4. Most-cited 21 CFR sections in escalated 483s

```cypher
MATCH (c:CFRCitation)<-[:CITES]-(o:Observation)<-[:HAS_OBSERVATION]-(i:Inspection)-[:ESCALATED_TO]->(w:WarningLetter)
RETURN c.key AS cfr, count(DISTINCT i) AS escalated_483s ORDER BY escalated_483s DESC LIMIT 5
```

## 5. Full chain: 483 to Warning Letter to Recall at the same site

```cypher
MATCH (i:Inspection)-[esc:ESCALATED_TO]->(w:WarningLetter),
      (i)-[:AT_ESTABLISHMENT]->(e:Establishment)-[:HAD_RECALL]->(r:Recall)
RETURN coalesce(e.fda_legal_name, i.firm_name) AS firm, i.id AS inspection, esc.days_after_483 AS days_to_wl,
       w.id AS warning_letter, r.id AS recall, r.classification AS recall_class
ORDER BY days_to_wl ASC LIMIT 5
```

Recalls tied to the inspection by time proximity:

```cypher
MATCH (i:Inspection)-[:RELATED_RECALL]->(r:Recall)
RETURN i.id AS inspection, r.id AS recall, r.classification AS class LIMIT 5
```

## 6. Establishments with the most recalls

```cypher
MATCH (e:Establishment)-[:HAD_RECALL]->(r:Recall)
RETURN e.id AS fei, e.fda_legal_name AS name, count(r) AS recalls ORDER BY recalls DESC LIMIT 5
```

## 7. Repeat offenders and names a site has used

```cypher
MATCH (e:Establishment)<-[:AT_ESTABLISHMENT]-(i:Inspection)
WITH e, count(i) AS inspections WHERE inspections > 1
OPTIONAL MATCH (e)-[:KNOWN_AS]->(f:Firm)
RETURN e.id AS fei, inspections, collect(DISTINCT f.display_name)[0..3] AS names
ORDER BY inspections DESC LIMIT 5
```

## 8. Fulltext search with page-level provenance

```cypher
MATCH (o:Observation) SEARCH o IN (FULLTEXT INDEX obs_text FOR 'aseptic' LIMIT 5) SCORE AS score
RETURN o.id AS id, o.pdf_page AS page, score
```

## 9. Indexes

```cypher
SHOW INDEXES YIELD name, type, state RETURN name, type, state
```

All rows should have `state` `ONLINE`.

## 10. Classification and official citations

The bundled store carries FDA's inspection classification (`Inspection.classification`: `OAI`, `VAI`, `NAI`, or null where no FDA Data Dashboard match exists) and FDA's official citations (`Observation -[:OFFICIAL_CITATION {score, method}]-> FDACitation -[:UNDER]-> CFRCitation`). `method` is `dashboard` (exact dashboard match) or `library_text` (matched by wording to the FDA citation library). Confirm they exist first; the count should be above 0:

```cypher
MATCH (n:FDACitation) RETURN count(n) AS n
```

Inspection classification distribution:

```cypher
MATCH (i:Inspection) RETURN i.classification AS classification, count(*) AS inspections ORDER BY inspections DESC
```

Classification of escalated 483s:

```cypher
MATCH (i:Inspection)-[:ESCALATED_TO]->(w:WarningLetter)
RETURN i.classification AS classification, count(DISTINCT i) AS escalated_483s ORDER BY escalated_483s DESC
```

OAI inspections that escalated to a Warning Letter, with related recalls (the sixth starter prompt):

```cypher
MATCH (i:Inspection {classification:'OAI'})-[esc:ESCALATED_TO]->(w:WarningLetter)
OPTIONAL MATCH (i)-[:RELATED_RECALL]->(r:Recall)
RETURN i.firm_name AS firm, i.classification AS class, esc.days_after_483 AS days, w.id AS warning_letter, count(DISTINCT r) AS recalls
ORDER BY recalls DESC, days ASC LIMIT 5
```

Official citation behind each observation of one inspection (Magellan Diagnostics):

```cypher
MATCH (i:Inspection {id:'1218996:297035'})-[:HAS_OBSERVATION]->(o:Observation)-[oc:OFFICIAL_CITATION]->(f:FDACitation)
RETURN o.ordinal AS obs, o.pdf_page AS pdf_page, f.cfr AS cfr, f.cite_id AS cite_id, f.short_description AS description, oc.method AS method
ORDER BY obs
```

Official FDA CFR citations most common in 483s that escalated to a Warning Letter:

```cypher
MATCH (i:Inspection)-[:ESCALATED_TO]->(w:WarningLetter), (i)-[:HAS_OBSERVATION]->(o:Observation)-[:OFFICIAL_CITATION]->(f:FDACitation)
RETURN f.cfr AS official_cfr, count(DISTINCT i) AS escalated_483s ORDER BY escalated_483s DESC LIMIT 5
```

Official citations mapped to the CFR nodes they fall under (`UNDER`):

```cypher
MATCH (o:Observation)-[:OFFICIAL_CITATION]->(f:FDACitation)-[:UNDER]->(c:CFRCitation)
RETURN c.key AS cfr, count(DISTINCT o) AS observations ORDER BY observations DESC LIMIT 5
```

Observation to official citation match quality:

```cypher
MATCH (:Observation)-[oc:OFFICIAL_CITATION]->(:FDACitation)
RETURN oc.method AS method, count(*) AS links, round(avg(oc.score), 3) AS avg_score ORDER BY links DESC
```

## 11. Supplier risk: injunctions, seizures and import refusals

`ComplianceAction` (Injunction or Seizure) and `ImportRefusal` come from the FDA Data Dashboard and attach to the site by FEI. Dates are ISO strings, so compare them as strings. Only some sites have these records.

Foreign sites with an OAI inspection and import refusals (supplier risk):

```cypher
MATCH (e:Establishment)<-[:AT_ESTABLISHMENT]-(i:Inspection {classification:'OAI'})
WHERE e.fda_country <> 'United States'
MATCH (e)-[:HAD_IMPORT_REFUSAL]->(x:ImportRefusal)
RETURN e.fei AS fei, e.fda_legal_name AS site, e.fda_country AS country, count(DISTINCT i) AS oai_483s,
       count(DISTINCT x) AS refusals, collect(DISTINCT x.import_division)[0] AS example_division
ORDER BY refusals DESC LIMIT 5
```

Full chain: 483 to Warning Letter to injunction or seizure at the same site (the seventh starter prompt shows the wider "483 then action or refusal" view):

```cypher
MATCH (i:Inspection)-[esc:ESCALATED_TO]->(w:WarningLetter)<-[:RECEIVED_WARNING_LETTER]-(e:Establishment)-[:SUBJECT_OF_ACTION]->(a:ComplianceAction)
WHERE a.action_date >= i.date_issued_iso
RETURN coalesce(e.fda_legal_name, i.firm_name) AS firm, i.id AS inspection, esc.days_after_483 AS days_to_wl,
       w.id AS warning_letter, a.action_type AS action, a.action_date AS action_date
ORDER BY action_date ASC LIMIT 5
```
