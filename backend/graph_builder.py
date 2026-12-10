"""Shared RelateGraph node/edge builder and single-query chat subgraph hydration."""

from __future__ import annotations

import re
from typing import Any, Optional

from backend.evidence import (
    NODE_COLORS,
    EvidenceResolver,
    format_cfr_citation,
    make_snippet,
)
from backend.relate_client import RelateClient


def short_node_name(text: Optional[str], max_len: int = 26) -> str:
    """Format a concise <=26-char card label for RelateGraph nodes."""
    collapsed = " ".join(str(text or "").split())
    if not collapsed:
        return "Node"
    if len(collapsed) <= max_len:
        return collapsed
    return collapsed[: max_len - 1].rstrip() + "…"


class GraphBuilder:
    """Deduplicating builder for both RelateGraph ({nodes, edges}) and NVL payloads."""

    def __init__(self, evidence: EvidenceResolver) -> None:
        self.evidence = evidence
        self.nodes: dict[str, dict[str, Any]] = {}
        self.rels: dict[str, dict[str, Any]] = {}
        self.edges: dict[tuple[str, str, str], dict[str, str]] = {}

    def add_node(
        self,
        node_id: str,
        label: str,
        caption: str,
        properties: dict[str, Any],
        *,
        short_name: Optional[str] = None,
        extra: Optional[dict[str, Any]] = None,
    ) -> str:
        if node_id not in self.nodes:
            clean_props = {
                k: v
                for k, v in properties.items()
                if "embedding" not in k.lower()
            }
            node: dict[str, Any] = {
                "id": node_id,
                "key": node_id,
                "name": short_node_name(short_name or caption),
                "type": label,
                "label": label,
                "caption": caption,
                "color": NODE_COLORS.get(label, "#64748B"),
                "properties": clean_props,
            }
            if extra:
                for ek, ev in extra.items():
                    if ev is not None:
                        node[ek] = ev
            self.nodes[node_id] = node
        return node_id

    def add_rel(
        self,
        from_id: str,
        to_id: str,
        rel_type: str,
        caption: Optional[str] = None,
        properties: Optional[dict[str, Any]] = None,
    ) -> None:
        if from_id not in self.nodes or to_id not in self.nodes:
            return
        edge_key = (from_id, to_id, rel_type)
        if edge_key not in self.edges:
            self.edges[edge_key] = {"a": from_id, "b": to_id, "rel": rel_type}
        rid = f"{from_id}-[{rel_type}]->{to_id}"
        if rid not in self.rels:
            self.rels[rid] = {
                "id": rid,
                "from": from_id,
                "to": to_id,
                "type": rel_type,
                "caption": caption or rel_type,
                "properties": properties or {},
            }

    def add_establishment(
        self,
        est_id: Optional[str],
        fei: Optional[str],
        *,
        fda_legal_name: Optional[str] = None,
        firm_name: Optional[str] = None,
        city: Optional[str] = None,
        state: Optional[str] = None,
        country: Optional[str] = None,
        fda_verified: bool = False,
        fda_verification_source: Optional[str] = None,
    ) -> Optional[str]:
        if not (est_id or fei):
            return None
        eid = est_id or f"FEI:{fei}"
        nid = f"Establishment:{eid}"
        display = fda_legal_name or firm_name or f"FEI {fei or eid}"
        short = fda_legal_name or (f"FEI {fei}" if fei else display)
        return self.add_node(
            nid,
            "Establishment",
            display,
            {
                "id": eid,
                "fei_number": fei,
                "fda_legal_name": fda_legal_name,
                "city": city,
                "state": state,
                "country": country,
                "fda_verified": bool(fda_verified),
                "fda_verification_source": fda_verification_source,
            },
            short_name=short,
            extra={"fei_number": fei},
        )

    def add_inspection(self, row: dict[str, Any]) -> Optional[str]:
        insp_id = row.get("insp_id")
        if not insp_id:
            return None
        pdf_stem, pdf_available = self.evidence.resolve_pdf(
            row.get("source_file"), row.get("source_files"), cam=row.get("cam")
        )
        fei = row.get("fei")
        fda_media_url = self.evidence.resolve_fda_media_url(
            pdf_stem=pdf_stem, cam=row.get("cam"), fei=fei
        )
        nid = f"Inspection:{insp_id}"
        dt = row.get("date_issued_iso")
        cam = row.get("cam")
        short = f"483 · {dt}" if dt else f"483 · {cam or insp_id}"
        caption = f"483 {dt or cam or insp_id}"
        total_pages = row.get("total_pages") or 1
        return self.add_node(
            nid,
            "Inspection",
            caption,
            {
                "id": insp_id,
                "inspection_id": insp_id,
                "cam": cam,
                "fei_number": fei,
                "firm_name": row.get("firm_name"),
                "date_issued_iso": dt,
                "establishment_type": row.get("establishment_type"),
                "observation_count": row.get("observation_count"),
                "escalated_to_warning_letter": bool(row.get("escalated_to_warning_letter")),
                "classification": row.get("insp_classification"),
                "pdf_stem": pdf_stem,
                "pdf_available": pdf_available,
                "fda_media_url": fda_media_url,
                "pdf_page": 1,
                "pdf_page_end": total_pages,
            },
            short_name=short,
            extra={
                "inspection_id": insp_id,
                "fei_number": fei,
                "pdf_stem": pdf_stem,
                "pdf_page": 1,
                "pdf_page_end": total_pages,
                "pdf_available": pdf_available,
                "fda_media_url": fda_media_url,
            },
        )

    def add_observation(self, row: dict[str, Any], insp_row: dict[str, Any]) -> Optional[str]:
        obs_id = row.get("obs_id")
        if not obs_id:
            return None
        pdf_stem, pdf_available = self.evidence.resolve_pdf(
            insp_row.get("source_file"), insp_row.get("source_files"), cam=insp_row.get("cam")
        )
        fei = insp_row.get("fei")
        fda_media_url = self.evidence.resolve_fda_media_url(
            pdf_stem=pdf_stem, cam=insp_row.get("cam"), fei=fei
        )
        nid = f"Observation:{obs_id}"
        num = row.get("obs_number") or "?"
        pg = row.get("pdf_page")
        pg_end = row.get("pdf_page_end") or pg
        caption = f"Obs #{num}" + (f" (p.{pg})" if pg else "")
        head = (row.get("obs_heading") or row.get("obs_text") or "").strip().splitlines()[0] if (row.get("obs_heading") or row.get("obs_text")) else ""
        short = f"#{num} {head}".strip() if head else caption
        return self.add_node(
            nid,
            "Observation",
            caption,
            {
                "id": obs_id,
                "observation_id": obs_id,
                "inspection_id": insp_row.get("insp_id"),
                "number": num,
                "heading": row.get("obs_heading"),
                "is_repeat": bool(row.get("is_repeat")),
                "text_preview": make_snippet(row.get("obs_text"), 240),
                "pdf_page": pg,
                "pdf_page_end": pg_end,
                "printed_page": row.get("printed_page"),
                "pdf_stem": pdf_stem,
                "pdf_available": pdf_available,
                "fda_media_url": fda_media_url,
            },
            short_name=short,
            extra={
                "inspection_id": insp_row.get("insp_id"),
                "fei_number": fei,
                "pdf_stem": pdf_stem,
                "pdf_page": pg,
                "pdf_page_end": pg_end,
                "pdf_available": pdf_available,
                "fda_media_url": fda_media_url,
            },
        )

    def add_warning_letter(
        self,
        row: dict[str, Any],
        *,
        linked_inspection_id: Optional[str] = None,
        days_after_483: Optional[int] = None,
        pdf_stem: Optional[str] = None,
        pdf_available: Optional[bool] = None,
        fda_media_url: Optional[str] = None,
    ) -> Optional[str]:
        wl_id = row.get("wl_id") or row.get("id")
        if not wl_id:
            return None
        marcs = row.get("marcs_id")
        fei = row.get("fei") or row.get("fei_number")
        nid = f"WarningLetter:{wl_id}"
        short = f"WL {marcs}" if marcs else str(wl_id)

        eff_insp_id = (
            linked_inspection_id
            or row.get("linked_inspection_id")
            or row.get("insp_id")
            or row.get("inspection_id")
        )
        eff_days = days_after_483 if days_after_483 is not None else row.get("days_after_483")

        if pdf_stem is None and pdf_available is None and (
            row.get("source_file") or row.get("source_files") or row.get("cam")
        ):
            eff_pdf_stem, eff_pdf_available = self.evidence.resolve_pdf(
                row.get("source_file"), row.get("source_files"), cam=row.get("cam")
            )
        else:
            eff_pdf_stem = pdf_stem if pdf_stem is not None else row.get("pdf_stem")
            eff_pdf_available = (
                bool(pdf_available)
                if pdf_available is not None
                else bool(row.get("pdf_available"))
            )

        if fda_media_url is not None:
            eff_media_url = fda_media_url
        elif row.get("fda_media_url"):
            eff_media_url = row.get("fda_media_url")
        elif eff_pdf_stem or row.get("cam") or fei:
            eff_media_url = self.evidence.resolve_fda_media_url(
                pdf_stem=eff_pdf_stem, cam=row.get("cam"), fei=fei
            )
        else:
            eff_media_url = None

        text_preview = (row.get("wl_text_preview") or row.get("text_preview")) or None
        raw_has_local = (
            row.get("wl_has_local_text")
            if "wl_has_local_text" in row
            else row.get("has_local_text")
        )
        has_local_text = bool(raw_has_local) if raw_has_local is not None else bool(text_preview)
        issuing_office = row.get("issuing_office") or None
        subject = (row.get("wl_subject") or row.get("subject")) or None
        source_url = (row.get("wl_url") or row.get("source_url")) or None

        props = {
            "id": wl_id,
            "marcs_id": marcs,
            "fei_number": fei,
            "action_type": row.get("action_type") or "Warning Letter",
            "company_name": row.get("wl_company") or row.get("company_name"),
            "fda_legal_name": row.get("fda_legal_name"),
            "issue_date": row.get("wl_date") or row.get("issue_date"),
            "product_type": row.get("wl_product_type") or row.get("product_type"),
            "issuing_office": issuing_office,
            "subject": subject,
            "source_url": source_url,
            "text_preview": text_preview,
            "has_local_text": has_local_text,
            "days_after_483": eff_days,
            "inspection_id": eff_insp_id,
            "linked_inspection_id": eff_insp_id,
            "pdf_stem": eff_pdf_stem,
            "pdf_available": eff_pdf_available,
            "pdf_page": 1 if eff_insp_id else None,
            "fda_media_url": eff_media_url,
        }
        extra = {
            "fei_number": fei,
            "marcs_id": marcs,
            "issuing_office": issuing_office,
            "subject": subject,
            "source_url": source_url,
            "text_preview": text_preview,
            "has_local_text": has_local_text,
            "days_after_483": eff_days,
            "inspection_id": eff_insp_id,
            "linked_inspection_id": eff_insp_id,
            "pdf_stem": eff_pdf_stem,
            "pdf_available": eff_pdf_available if (eff_insp_id or eff_pdf_stem) else None,
            "pdf_page": 1 if eff_insp_id else None,
            "fda_media_url": eff_media_url,
        }

        if nid in self.nodes and eff_insp_id and not self.nodes[nid].get("linked_inspection_id"):
            existing = self.nodes[nid]
            existing_props = existing.setdefault("properties", {})
            for k in ("days_after_483", "inspection_id", "linked_inspection_id", "pdf_stem", "pdf_available", "pdf_page", "fda_media_url"):
                existing_props[k] = props[k]
                if extra.get(k) is not None:
                    existing[k] = extra[k]
            return nid

        return self.add_node(
            nid,
            "WarningLetter",
            short,
            props,
            short_name=short,
            extra=extra,
        )

    def add_recall(
        self,
        row: dict[str, Any],
        *,
        linked_inspection_id: Optional[str] = None,
        days_from_483: Optional[int] = None,
    ) -> Optional[str]:
        recall_id = row.get("recall_id") or row.get("id")
        if not recall_id:
            return None
        event_id = str(row.get("event_id") or str(recall_id).replace("RECALL:", "")).strip()
        fei = row.get("fei") or row.get("fei_number")
        classification = row.get("classification") or "Recall"
        nid = f"Recall:{recall_id}" if not str(recall_id).startswith("Recall:") else str(recall_id)
        short = f"Recall #{event_id}"
        if "Class I" in str(classification) and "II" not in str(classification) and "III" not in str(classification):
            short = f"Class I #{event_id}"
        props = {
            "id": recall_id,
            "event_id": event_id,
            "fei_number": fei,
            "recalling_firm": row.get("recalling_firm"),
            "classification": classification,
            "status": row.get("status"),
            "center": row.get("center"),
            "product_type": row.get("product_type"),
            "initiation_date": row.get("initiation_date"),
            "classification_date": row.get("classification_date"),
            "enforcement_report_date": row.get("enforcement_report_date"),
            "product_count": row.get("product_count"),
            "reason_for_recall": row.get("reason_for_recall"),
            "product_summary": row.get("product_summary"),
            "official_ires_url": row.get("official_ires_url"),
            "record_sha256": row.get("record_sha256"),
            "press_release_count": row.get("press_release_count"),
            "audit_history_count": row.get("audit_history_count"),
            "linked_inspection_id": linked_inspection_id,
            "days_from_483": days_from_483,
        }
        extra = {
            "fei_number": fei,
            "event_id": event_id,
            "classification": classification,
            "status": row.get("status"),
            "product_count": row.get("product_count"),
            "official_ires_url": row.get("official_ires_url"),
            "record_sha256": row.get("record_sha256"),
            "linked_inspection_id": linked_inspection_id,
            "days_from_483": days_from_483,
        }
        return self.add_node(nid, "Recall", short, props, short_name=short, extra=extra)

    def add_compliance_action(self, row: dict[str, Any]) -> Optional[str]:
        """Injunction / Seizure from the FDA Data Dashboard (keyed by site FEI, not by inspection)."""
        action_id = row.get("action_id") or row.get("id")
        if not action_id:
            return None
        action_type = row.get("action_type") or "Action"
        action_date = row.get("action_date")
        short = f"{action_type} {action_date}" if action_date else str(action_type)
        props = {
            "id": action_id,
            "action_type": action_type,
            "action_date": action_date,
            "case_id": row.get("case_id"),
            "product_type": row.get("product_type"),
            "legal_name": row.get("legal_name"),
            "fei_number": row.get("fei") or row.get("fei_number"),
        }
        extra = {"fei_number": row.get("fei") or row.get("fei_number"), "action_type": action_type}
        return self.add_node(
            f"ComplianceAction:{action_id}", "ComplianceAction", short, props, short_name=short, extra=extra
        )

    def add_import_refusal(self, row: dict[str, Any]) -> Optional[str]:
        """One refused import shipment from the FDA Data Dashboard (keyed by site FEI)."""
        refusal_id = row.get("refusal_id") or row.get("id")
        if not refusal_id:
            return None
        refused_date = row.get("refused_date")
        product = str(row.get("product_description") or row.get("product_code") or "Import refusal").strip()
        short = f"Refused {refused_date}" if refused_date else "Import refusal"
        props = {
            "id": refusal_id,
            "refused_date": refused_date,
            "shipment_id": row.get("shipment_id"),
            "product_code": row.get("product_code"),
            "product_description": product,
            "import_division": row.get("import_division"),
            "refusal_charges": row.get("refusal_charges"),
            "legal_name": row.get("legal_name"),
            "fei_number": row.get("fei") or row.get("fei_number"),
        }
        extra = {"fei_number": row.get("fei") or row.get("fei_number")}
        return self.add_node(
            f"ImportRefusal:{refusal_id}", "ImportRefusal", f"{short}: {product}"[:80], props, short_name=short, extra=extra
        )

    def add_cfr(self, cfr_key: str) -> Optional[str]:
        if not cfr_key:
            return None
        formatted = format_cfr_citation(cfr_key)
        return self.add_node(
            f"CFRCitation:{cfr_key}",
            "CFRCitation",
            formatted,
            {"key": cfr_key, "citation": formatted},
            short_name=formatted,
        )

    def as_chat_graph(self) -> dict[str, Any]:
        return {
            "nodes": list(self.nodes.values()),
            "edges": list(self.edges.values()),
        }

    def as_explorer_graph(self, elapsed_ms: float, executed_cypher: list[str]) -> dict[str, Any]:
        return {
            "nodes": list(self.nodes.values()),
            "relationships": list(self.rels.values()),
            "edges": list(self.edges.values()),
            "elapsed_ms": elapsed_ms,
            "executed_cypher": executed_cypher,
        }


async def hydrate_agent_graph(
    relate: RelateClient,
    evidence: EvidenceResolver,
    citations: list[dict[str, Any]],
    extra_rows: Optional[list[dict[str, Any]]] = None,
    max_nodes: int = 24,
) -> tuple[dict[str, Any], float]:
    """Hydrate a concise <=24-node subgraph from a chat turn's citations/rows in 1 query."""
    insp_ids: list[str] = []
    wl_ids: list[str] = []
    recall_ids: list[str] = []
    action_ids: list[str] = []
    refusal_ids: list[str] = []
    feis: list[str] = []
    cited_obs: set[tuple[str, str]] = set()

    def _collect(item: dict[str, Any]) -> None:
        iid = item.get("inspection_id") or item.get("insp_id")
        if isinstance(iid, str) and iid and iid not in insp_ids:
            insp_ids.append(iid)
        wid = item.get("warning_letter_id") or item.get("wl_id")
        if isinstance(wid, str) and wid and wid not in wl_ids:
            wl_ids.append(wid)
        rcid = item.get("recall_id")
        if not rcid and item.get("event_id"):
            rcid = f"RECALL:{item['event_id']}"
        if isinstance(rcid, str) and rcid:
            norm_rc = rcid if rcid.startswith("RECALL:") else f"RECALL:{rcid}"
            if norm_rc not in recall_ids:
                recall_ids.append(norm_rc)
        aid = item.get("action_id") or item.get("compliance_action_id")
        if isinstance(aid, str) and aid and aid not in action_ids:
            action_ids.append(aid)
        xid = item.get("refusal_id") or item.get("import_refusal_id")
        if isinstance(xid, str) and xid and xid not in refusal_ids:
            refusal_ids.append(xid)
        fei = (
            item.get("fei_number")
            or item.get("fei")
            or item.get("e.fei")
            or item.get("FEI")
        )
        if fei is None:
            est_id = item.get("est_id") or item.get("establishment_id")
            if isinstance(est_id, str) and est_id.upper().startswith("FEI:"):
                fei = est_id[4:]
        if fei is not None:
            fs = str(fei).strip()
            if fs.upper().startswith("FEI:"):
                fs = fs[4:].strip()
            if fs and fs not in feis:
                feis.append(fs)
        obs_num = item.get("observation_number") or item.get("obs_number") or item.get("number")
        if iid and obs_num is not None:
            cited_obs.add((str(iid), str(obs_num)))

    for c in citations:
        if isinstance(c, dict):
            _collect(c)
    for r in extra_rows or []:
        if isinstance(r, dict):
            _collect(r)

    insp_ids = insp_ids[:6]
    wl_ids = wl_ids[:6]
    recall_ids = recall_ids[:6]
    action_ids = action_ids[:6]
    refusal_ids = refusal_ids[:6]
    feis = feis[:6]

    if not (insp_ids or wl_ids or recall_ids or feis or action_ids or refusal_ids):
        return {"nodes": [], "edges": []}, 0.0

    # 1 fast read-only RelateDB subgraph query anchored on touched IDs
    stmt = """
    CALL () {
      MATCH (i:Inspection)
      WHERE i.id IN $insp_ids
      OPTIONAL MATCH (i)-[:AT_ESTABLISHMENT]->(e:Establishment)
      OPTIONAL MATCH (i)-[esc:ESCALATED_TO]->(w:WarningLetter)
      OPTIONAL MATCH (i)-[:SIGNED_BY]->(p:Inspector)
      OPTIONAL MATCH (i)-[:ISSUED_BY]->(off:DistrictOffice)
      OPTIONAL MATCH (i)-[:HAS_OBSERVATION]->(o:Observation)
      OPTIONAL MATCH (o)-[:CITES]->(c:CFRCitation)
      WITH i, e, esc, w,
           collect(DISTINCT p)[0] AS p,
           collect(DISTINCT off)[0] AS off,
           o,
           collect(DISTINCT c.key)[0..2] AS cfr_keys
      ORDER BY o.ordinal ASC
      RETURN 'insp' AS src,
             e.id AS est_id, coalesce(e.fei, i.fei) AS fei, e.fda_legal_name AS fda_legal_name,
             e.fda_country AS fda_country, e.fda_verified AS fda_verified,
             i.id AS insp_id, i.cam AS cam, i.firm_name AS firm_name,
             i.date_issued_iso AS date_issued_iso, i.establishment_type AS establishment_type,
             i.observation_count AS observation_count, i.escalated_to_warning_letter AS escalated_to_warning_letter,
             i.classification AS insp_classification,
             i.source_file AS source_file, i.source_files AS source_files, i.total_pages AS total_pages,
             w.id AS wl_id, w.marcs_id AS marcs_id, w.action_type AS action_type,
             w.company_name AS wl_company, w.issue_date AS wl_date, w.product_type AS wl_product_type,
             w.issuing_office AS issuing_office, w.subject AS wl_subject,
             w.source_url AS wl_url, w.text_preview AS wl_text_preview,
             w.has_local_text AS wl_has_local_text, esc.days_after_483 AS days_after_483,
             p.key AS insp_key, p.canonical_name AS inspector_name,
             off.id AS off_id, off.city AS off_city, off.state AS off_state,
             o.id AS obs_id, o.number AS obs_number, o.heading AS obs_heading,
             o.text AS obs_text, o.is_repeat AS is_repeat,
             o.pdf_page AS pdf_page, o.pdf_page_end AS pdf_page_end, o.printed_page AS printed_page,
             cfr_keys
      LIMIT 36
      UNION ALL
      MATCH (w:WarningLetter)
      WHERE w.id IN $wl_ids
      OPTIONAL MATCH (e:Establishment)-[:RECEIVED_WARNING_LETTER]->(w)
      OPTIONAL MATCH (i:Inspection)-[esc:ESCALATED_TO]->(w)
      RETURN 'wl' AS src,
             e.id AS est_id, coalesce(e.fei, w.fei) AS fei, coalesce(e.fda_legal_name, w.fda_legal_name) AS fda_legal_name,
             e.fda_country AS fda_country, e.fda_verified AS fda_verified,
             i.id AS insp_id, i.cam AS cam, coalesce(i.firm_name, w.company_name) AS firm_name,
             i.date_issued_iso AS date_issued_iso, coalesce(i.establishment_type, w.product_type) AS establishment_type,
             i.observation_count AS observation_count, i.escalated_to_warning_letter AS escalated_to_warning_letter,
             i.classification AS insp_classification,
             i.source_file AS source_file, i.source_files AS source_files, i.total_pages AS total_pages,
             w.id AS wl_id, w.marcs_id AS marcs_id, w.action_type AS action_type,
             w.company_name AS wl_company, w.issue_date AS wl_date, w.product_type AS wl_product_type,
             w.issuing_office AS issuing_office, w.subject AS wl_subject,
             w.source_url AS wl_url, w.text_preview AS wl_text_preview,
             w.has_local_text AS wl_has_local_text, esc.days_after_483 AS days_after_483,
             null AS insp_key, null AS inspector_name,
             null AS off_id, null AS off_city, null AS off_state,
             null AS obs_id, null AS obs_number, null AS obs_heading,
             null AS obs_text, null AS is_repeat,
             null AS pdf_page, null AS pdf_page_end, null AS printed_page,
             [] AS cfr_keys
      LIMIT 15
      UNION ALL
      MATCH (e:Establishment)
      WHERE size($insp_ids) = 0 AND size($wl_ids) = 0 AND e.fei IN $feis
      OPTIONAL MATCH (e)<-[:AT_ESTABLISHMENT]-(i:Inspection)
      OPTIONAL MATCH (i)-[esc:ESCALATED_TO]->(w:WarningLetter)
      WITH e, i, esc, w
      ORDER BY i.date_issued_iso DESC
      RETURN 'fei' AS src,
             e.id AS est_id, e.fei AS fei, e.fda_legal_name AS fda_legal_name,
             e.fda_country AS fda_country, e.fda_verified AS fda_verified,
             i.id AS insp_id, i.cam AS cam, i.firm_name AS firm_name,
             i.date_issued_iso AS date_issued_iso, i.establishment_type AS establishment_type,
             i.observation_count AS observation_count, i.escalated_to_warning_letter AS escalated_to_warning_letter,
             i.classification AS insp_classification,
             i.source_file AS source_file, i.source_files AS source_files, i.total_pages AS total_pages,
             w.id AS wl_id, w.marcs_id AS marcs_id, w.action_type AS action_type,
             w.company_name AS wl_company, w.issue_date AS wl_date, w.product_type AS wl_product_type,
             w.issuing_office AS issuing_office, w.subject AS wl_subject,
             w.source_url AS wl_url, w.text_preview AS wl_text_preview,
             w.has_local_text AS wl_has_local_text, esc.days_after_483 AS days_after_483,
             null AS insp_key, null AS inspector_name,
             null AS off_id, null AS off_city, null AS off_state,
             null AS obs_id, null AS obs_number, null AS obs_heading,
             null AS obs_text, null AS is_repeat,
             null AS pdf_page, null AS pdf_page_end, null AS printed_page,
             [] AS cfr_keys
      LIMIT 36
    }
    RETURN src, est_id, fei, fda_legal_name, fda_country, fda_verified,
           insp_id, cam, firm_name, date_issued_iso, establishment_type,
           observation_count, escalated_to_warning_letter, insp_classification, source_file, source_files, total_pages,
           wl_id, marcs_id, action_type, wl_company, wl_date, wl_product_type, issuing_office,
           wl_subject, wl_url, wl_text_preview, wl_has_local_text, days_after_483,
           insp_key, inspector_name, off_id, off_city, off_state,
           obs_id, obs_number, obs_heading, obs_text, is_repeat,
           pdf_page, pdf_page_end, printed_page, cfr_keys
    """
    res = await relate.query(stmt, {"insp_ids": insp_ids, "wl_ids": wl_ids, "feis": feis})
    rows = res.rows

    # Secondary fast query to hydrate Recalls (HAD_RECALL / RELATED_RECALL), ReportRecipients & Firms
    stmt_extra = """
    CALL () {
      MATCH (rc:Recall)
      WHERE rc.id IN $recall_ids OR rc.fei IN $feis
      OPTIONAL MATCH (e:Establishment)-[:HAD_RECALL]->(rc)
      OPTIONAL MATCH (i:Inspection)-[rel:RELATED_RECALL]->(rc)
      WITH rc, e, i, rel
      ORDER BY rc.id ASC, CASE WHEN rel.days_from_483 IS NULL THEN 1 ELSE 0 END ASC,
               rel.days_from_483 ASC, i.id ASC, e.id ASC
      WITH rc, collect(DISTINCT e)[0] AS e,
           collect(DISTINCT CASE WHEN i IS NOT NULL THEN {id: i.id, days: rel.days_from_483} END)[0] AS ri
      ORDER BY CASE WHEN rc.id IN $recall_ids THEN 0 ELSE 1 END ASC,
               CASE rc.classification WHEN 'Class I' THEN 1 WHEN 'Class II' THEN 2 ELSE 3 END ASC,
               rc.initiation_date DESC
      RETURN 'recall' AS kind,
             rc.id AS id, rc.event_id AS event_id, coalesce(rc.fei, e.fei) AS fei,
             e.id AS est_id, coalesce(e.fda_legal_name, rc.recalling_firm) AS fda_legal_name,
             rc.recalling_firm AS recalling_firm, rc.classification AS classification,
             rc.status AS status, rc.center AS center, rc.product_type AS product_type,
             rc.initiation_date AS initiation_date, rc.product_count AS product_count,
             rc.reason_for_recall AS reason_for_recall, rc.official_ires_url AS official_ires_url,
             rc.record_sha256 AS record_sha256,
             ri.id AS linked_insp_id, ri.days AS days_from_483,
             null AS recipient_key, null AS recipient_name, null AS recipient_title
      LIMIT 4
      UNION ALL
      MATCH (i:Inspection)-[:ISSUED_TO]->(rr:ReportRecipient)
      WHERE i.id IN $insp_ids
      RETURN 'recipient' AS kind,
             i.id AS id, null AS event_id, i.fei AS fei,
             null AS est_id, null AS fda_legal_name,
             null AS recalling_firm, null AS classification,
             null AS status, null AS center, null AS product_type,
             null AS initiation_date, null AS product_count,
             null AS reason_for_recall, null AS official_ires_url,
             null AS record_sha256,
             i.id AS linked_insp_id, null AS days_from_483,
             rr.key AS recipient_key, rr.canonical_name AS recipient_name, rr.title AS recipient_title
      LIMIT 3
    }
    RETURN kind, id, event_id, fei, est_id, fda_legal_name, recalling_firm, classification,
           status, center, product_type, initiation_date, product_count, reason_for_recall,
           official_ires_url, record_sha256, linked_insp_id, days_from_483,
           recipient_key, recipient_name, recipient_title
    """
    all_feis = list(dict.fromkeys(feis + [str(r["fei"]).strip() for r in rows if r.get("fei")]))[:6]
    all_insp_ids = list(dict.fromkeys(insp_ids + [str(r["insp_id"]).strip() for r in rows if r.get("insp_id")]))[:6]
    extra_res_rows: list[dict[str, Any]] = []
    if recall_ids or all_feis or all_insp_ids:
        try:
            r_ext = await relate.query(stmt_extra, {"recall_ids": recall_ids, "feis": all_feis, "insp_ids": all_insp_ids})
            extra_res_rows = r_ext.rows
        except Exception:
            extra_res_rows = []

    # Compliance Actions / Import Refusals: only fetched when the answer rows mention them (ids returned by the query).
    action_rows: list[dict[str, Any]] = []
    if action_ids or refusal_ids:
        stmt_actions = """
        CALL () {
          MATCH (e:Establishment)-[:SUBJECT_OF_ACTION]->(a:ComplianceAction)
          WHERE a.id IN $action_ids OR (size($action_ids) = 0 AND e.fei IN $feis)
          RETURN 'action' AS kind, a.id AS id, e.id AS est_id, e.fei AS fei,
                 e.fda_legal_name AS fda_legal_name, a.action_type AS action_type,
                 a.action_date AS action_date, a.case_id AS case_id, a.product_type AS product_type,
                 a.legal_name AS legal_name, null AS refused_date, null AS shipment_id,
                 null AS product_code, null AS product_description, null AS import_division,
                 null AS refusal_charges
          ORDER BY a.action_date DESC
          LIMIT 3
          UNION ALL
          MATCH (e:Establishment)-[:HAD_IMPORT_REFUSAL]->(x:ImportRefusal)
          WHERE x.id IN $refusal_ids OR (size($refusal_ids) = 0 AND e.fei IN $feis)
          RETURN 'refusal' AS kind, x.id AS id, e.id AS est_id, e.fei AS fei,
                 e.fda_legal_name AS fda_legal_name, null AS action_type,
                 null AS action_date, null AS case_id, null AS product_type,
                 x.legal_name AS legal_name, x.refused_date AS refused_date, x.shipment_id AS shipment_id,
                 x.product_code AS product_code, x.product_description AS product_description,
                 x.import_division AS import_division, x.refusal_charges AS refusal_charges
          ORDER BY x.refused_date DESC
          LIMIT 3
        }
        RETURN kind, id, est_id, fei, fda_legal_name, action_type, action_date, case_id, product_type,
               legal_name, refused_date, shipment_id, product_code, product_description,
               import_division, refusal_charges
        """
        try:
            r_act = await relate.query(
                stmt_actions, {"action_ids": action_ids, "refusal_ids": refusal_ids, "feis": all_feis}
            )
            action_rows = r_act.rows
        except Exception:
            action_rows = []

    # Prioritize rows matching directly cited observations first, then linked WL+Inspection rows
    rows.sort(
        key=lambda r: (
            0
            if (str(r.get("insp_id") or ""), str(r.get("obs_number") or "")) in cited_obs
            else 1,
            0 if (r.get("wl_id") and r.get("insp_id")) else (1 if r.get("wl_id") else 2),
        )
    )

    gb = GraphBuilder(evidence)
    # Answers about Compliance Actions / Import Refusals keep room for them (the backbone and recalls fill the rest).
    action_reserve = 6 if action_rows else 0
    core_cap = max_nodes - 4 - action_reserve

    # Pass 1: Core backbone (Establishments, Inspections, WarningLetters, up to 6 cited Observations)
    cited_obs_added = 0
    fei_insp_counts: dict[str, int] = {}
    for r in rows:
        if len(gb.nodes) >= core_cap:
            break
        est_nid = gb.add_establishment(
            r.get("est_id"),
            r.get("fei"),
            fda_legal_name=r.get("fda_legal_name"),
            firm_name=r.get("firm_name"),
            country=r.get("fda_country"),
            fda_verified=bool(r.get("fda_verified")),
        )
        insp_nid = None
        fei_key = str(r.get("fei") or r.get("est_id") or "")
        allow_insp = r.get("src") != "fei" or fei_insp_counts.get(fei_key, 0) < 2
        if allow_insp and len(gb.nodes) < core_cap:
            insp_nid = gb.add_inspection(r)
            if insp_nid and est_nid:
                gb.add_rel(insp_nid, est_nid, "AT_ESTABLISHMENT")
                if r.get("src") == "fei":
                    fei_insp_counts[fei_key] = fei_insp_counts.get(fei_key, 0) + 1

        if r.get("wl_id") and len(gb.nodes) < core_cap:
            wl_nid = gb.add_warning_letter(r)
            if wl_nid:
                if est_nid:
                    gb.add_rel(est_nid, wl_nid, "RECEIVED_WARNING_LETTER")
                if insp_nid:
                    days = r.get("days_after_483")
                    gb.add_rel(
                        insp_nid,
                        wl_nid,
                        "ESCALATED_TO",
                        caption=f"ESCALATED ({days}d)" if days is not None else "ESCALATED_TO",
                        properties={"days_after_483": days},
                    )

        is_cited_obs = (str(r.get("insp_id") or ""), str(r.get("obs_number") or "")) in cited_obs
        if r.get("obs_id") and is_cited_obs and cited_obs_added < 6 and len(gb.nodes) < core_cap:
            obs_nid = gb.add_observation(r, r)
            if obs_nid and insp_nid:
                gb.add_rel(insp_nid, obs_nid, "HAS_OBSERVATION")
                cited_obs_added += 1

    # Pass 1b: Hydrate directly matched or FEI-linked Recalls (ensures Recall nodes appear in Chat RelateGraph)
    for er in extra_res_rows:
        if len(gb.nodes) >= max_nodes - action_reserve:
            break
        if er.get("kind") == "recall" and er.get("id"):
            est_nid = None
            if er.get("fei") or er.get("est_id"):
                est_nid = gb.add_establishment(
                    er.get("est_id") or f"FEI:{er.get('fei')}",
                    er.get("fei"),
                    fda_legal_name=er.get("fda_legal_name"),
                    firm_name=er.get("recalling_firm"),
                )
            if len(gb.nodes) < max_nodes - action_reserve:
                rc_nid = gb.add_recall(
                    er,
                    linked_inspection_id=er.get("linked_insp_id"),
                    days_from_483=er.get("days_from_483"),
                )
                if rc_nid:
                    if est_nid:
                        gb.add_rel(est_nid, rc_nid, "HAD_RECALL")
                    linsp = er.get("linked_insp_id")
                    if linsp and f"Inspection:{linsp}" in gb.nodes:
                        d483 = er.get("days_from_483")
                        gb.add_rel(
                            f"Inspection:{linsp}",
                            rc_nid,
                            "RELATED_RECALL",
                            caption=f"RECALL ({d483:+}d)" if isinstance(d483, int) else "RELATED_RECALL",
                            properties={"days_from_483": d483},
                        )

    # Pass 1c: Compliance Actions / Import Refusals hang off their Establishment
    for ar in action_rows:
        if len(gb.nodes) >= max_nodes:
            break
        if not ar.get("id") or ar.get("kind") not in ("action", "refusal"):
            continue
        est_nid = None
        if ar.get("fei") or ar.get("est_id"):
            est_nid = gb.add_establishment(
                ar.get("est_id") or f"FEI:{ar.get('fei')}",
                ar.get("fei"),
                fda_legal_name=ar.get("fda_legal_name"),
                firm_name=ar.get("legal_name"),
            )
        if ar["kind"] == "action":
            a_nid = gb.add_compliance_action(ar)
            if a_nid and est_nid:
                gb.add_rel(est_nid, a_nid, "SUBJECT_OF_ACTION")
        else:
            x_nid = gb.add_import_refusal(ar)
            if x_nid and est_nid:
                gb.add_rel(est_nid, x_nid, "HAD_IMPORT_REFUSAL")

    # Pass 2: Enrich with CFR citations, lead observations, inspectors, offices & recipients within cap
    for r in rows:
        if len(gb.nodes) >= max_nodes:
            break
        insp_nid = f"Inspection:{r['insp_id']}" if r.get("insp_id") else None
        if r.get("obs_id") and insp_nid in gb.nodes:
            obs_key = f"Observation:{r['obs_id']}"
            if obs_key not in gb.nodes and len(gb.nodes) < max_nodes:
                obs_nid = gb.add_observation(r, r)
                if obs_nid:
                    gb.add_rel(insp_nid, obs_nid, "HAS_OBSERVATION")
            if obs_key in gb.nodes:
                for ck in (r.get("cfr_keys") or [])[:2]:
                    if len(gb.nodes) >= max_nodes:
                        break
                    c_nid = gb.add_cfr(ck)
                    if c_nid:
                        gb.add_rel(obs_key, c_nid, "CITES")

        if r.get("insp_key") and insp_nid in gb.nodes and len(gb.nodes) < max_nodes:
            p_nid = gb.add_node(
                f"Inspector:{r['insp_key']}",
                "Inspector",
                r.get("inspector_name") or r["insp_key"],
                {"key": r["insp_key"], "canonical_name": r.get("inspector_name")},
                short_name=r.get("inspector_name") or r["insp_key"],
            )
            gb.add_rel(insp_nid, p_nid, "SIGNED_BY")

        if r.get("off_id") and insp_nid in gb.nodes and len(gb.nodes) < max_nodes:
            off_label = f"FDA {r.get('off_city') or ''} {r.get('off_state') or ''}".strip() or r["off_id"]
            off_nid = gb.add_node(
                f"DistrictOffice:{r['off_id']}",
                "DistrictOffice",
                off_label,
                {"id": r["off_id"], "city": r.get("off_city"), "state": r.get("off_state")},
                short_name=off_label,
            )
            gb.add_rel(insp_nid, off_nid, "ISSUED_BY")

    for er in extra_res_rows:
        if len(gb.nodes) >= max_nodes:
            break
        if er.get("kind") == "recipient" and er.get("recipient_key"):
            insp_nid = f"Inspection:{er['linked_insp_id']}" if er.get("linked_insp_id") else None
            if insp_nid and insp_nid in gb.nodes:
                rr_nid = gb.add_node(
                    f"ReportRecipient:{er['recipient_key']}",
                    "ReportRecipient",
                    er.get("recipient_name") or er["recipient_key"],
                    {"key": er["recipient_key"], "canonical_name": er.get("recipient_name"), "title": er.get("recipient_title")},
                    short_name=er.get("recipient_name") or er["recipient_key"],
                )
                gb.add_rel(insp_nid, rr_nid, "ISSUED_TO")

    return gb.as_chat_graph(), res.elapsed_ms


# ---------------------------------------------------------------------------
# Aggregate-answer fallback: deterministic "exemplar" subgraph
# ---------------------------------------------------------------------------

KNOWN_LABELS = (
    "Inspection",
    "Observation",
    "WarningLetter",
    "Recall",
    "Establishment",
    "FDACitation",
    "CFRCitation",
    "ComplianceAction",
    "ImportRefusal",
)
KNOWN_RELS = (
    "ESCALATED_TO",
    "HAD_RECALL",
    "RELATED_RECALL",
    "RECEIVED_WARNING_LETTER",
    "OFFICIAL_CITATION",
    "SUBJECT_OF_ACTION",
    "HAD_IMPORT_REFUSAL",
)
_TOKEN_RE = re.compile(r"[:|]\s*`?([A-Za-z_][A-Za-z0-9_]*)`?")
_STRING_RE = re.compile(r"'(?:[^'\\]|\\.)*'|\"(?:[^\"\\]|\\.)*\"")

# Each template returns identifier columns only; hydrate_agent_graph then builds
# the graph with the normal builder methods.
EXEMPLAR_TEMPLATES: dict[str, str] = {
    "wl_recall": """
        MATCH (e:Establishment)-[:RECEIVED_WARNING_LETTER]->(w:WarningLetter)
        MATCH (e)-[:HAD_RECALL]->(rc:Recall)
        OPTIONAL MATCH (i:Inspection)-[:ESCALATED_TO]->(w)
        WITH e, w, rc, i,
             CASE WHEN i IS NULL THEN 1 ELSE 0 END AS no_escalation
        ORDER BY no_escalation ASC, rc.initiation_date DESC
        WITH e, collect({wl: w, insp: i, rc: rc})[0] AS pick
        RETURN e.fei AS fei_number,
               coalesce(e.fda_legal_name, pick.wl.company_name) AS firm_name,
               pick.insp.id AS inspection_id,
               pick.wl.id AS warning_letter_id,
               pick.wl.marcs_id AS marcs_id,
               pick.rc.id AS recall_id
        LIMIT 6
    """,
    "insp_recall": """
        MATCH (rc:Recall)
        OPTIONAL MATCH (i:Inspection)-[rel:RELATED_RECALL]->(rc)
        WITH rc, i, rel,
             CASE WHEN i IS NULL THEN 1 ELSE 0 END AS no_link
        ORDER BY no_link ASC, rc.initiation_date DESC
        OPTIONAL MATCH (e:Establishment)-[:HAD_RECALL]->(rc)
        RETURN coalesce(e.fei, rc.fei) AS fei_number,
               coalesce(e.fda_legal_name, rc.recalling_firm) AS firm_name,
               i.id AS inspection_id,
               rc.id AS recall_id
        LIMIT 6
    """,
    "escalations": """
        MATCH (e:Establishment)<-[:AT_ESTABLISHMENT]-(i:Inspection)-[esc:ESCALATED_TO]->(w:WarningLetter)
        WHERE esc.days_after_483 >= 0
        RETURN e.fei AS fei_number,
               coalesce(e.fda_legal_name, i.firm_name) AS firm_name,
               i.id AS inspection_id,
               w.id AS warning_letter_id,
               w.marcs_id AS marcs_id,
               esc.days_after_483 AS days_after_483
        ORDER BY days_after_483 ASC, firm_name ASC
        LIMIT 6
    """,
    "cfr": """
        MATCH (:Inspection)-[:HAS_OBSERVATION]->(:Observation)-[:CITES]->(c:CFRCitation)
        WITH c, count(*) AS n
        ORDER BY n DESC
        LIMIT 3
        MATCH (i:Inspection)-[:HAS_OBSERVATION]->(o:Observation)-[:CITES]->(c)
        WITH c, n, i, o
        ORDER BY i.date_issued_iso DESC
        WITH c, n, collect({insp: i, obs: o})[0..2] AS ex
        UNWIND ex AS x
        RETURN x.insp.fei AS fei_number,
               x.insp.firm_name AS firm_name,
               x.insp.id AS inspection_id,
               x.obs.number AS observation_number,
               x.obs.pdf_page AS pdf_page,
               x.obs.pdf_page_end AS pdf_page_end,
               c.key AS cfr_key
        LIMIT 6
    """,
    "actions": """
        MATCH (e:Establishment)<-[:AT_ESTABLISHMENT]-(i:Inspection)
        OPTIONAL MATCH (e)-[:SUBJECT_OF_ACTION]->(a:ComplianceAction)
        OPTIONAL MATCH (e)-[:HAD_IMPORT_REFUSAL]->(x:ImportRefusal)
        WITH e, i, a, x
        WHERE a IS NOT NULL OR x IS NOT NULL
        ORDER BY CASE WHEN a IS NOT NULL AND x IS NOT NULL THEN 0 WHEN a IS NOT NULL THEN 1 ELSE 2 END ASC,
                 i.date_issued_iso ASC, x.refused_date DESC
        WITH e, collect({insp: i, act: a, ref: x})[0] AS pick
        RETURN e.fei AS fei_number,
               coalesce(e.fda_legal_name, pick.insp.firm_name) AS firm_name,
               pick.insp.id AS inspection_id,
               pick.act.id AS action_id,
               pick.ref.id AS refusal_id
        LIMIT 6
    """,
    "classification": """
        MATCH (e:Establishment)<-[:AT_ESTABLISHMENT]-(i:Inspection)
        WHERE i.classification = $classification
        RETURN e.fei AS fei_number,
               coalesce(e.fda_legal_name, i.firm_name) AS firm_name,
               i.id AS inspection_id
        ORDER BY i.date_issued_iso DESC
        LIMIT 6
    """,
}


def detect_cypher_labels(queries: list[str]) -> tuple[set[str], set[str]]:
    """Return (node labels, relationship types) from the known sets touched by executed Cypher."""
    labels: set[str] = set()
    rels: set[str] = set()
    for q in queries:
        stripped = _STRING_RE.sub("''", q or "")
        for tok in _TOKEN_RE.findall(stripped):
            if tok in KNOWN_LABELS:
                labels.add(tok)
            elif tok in KNOWN_RELS:
                rels.add(tok)
    return labels, rels


def select_exemplar_template(
    queries: list[str],
) -> tuple[str, str, dict[str, Any]]:
    """Pick (template_id, cypher, params) for an aggregate answer from executed Cypher."""
    labels, rels = detect_cypher_labels(queries)
    has_wl = "WarningLetter" in labels or "RECEIVED_WARNING_LETTER" in rels or "ESCALATED_TO" in rels
    has_rc = "Recall" in labels or bool(rels & {"HAD_RECALL", "RELATED_RECALL"})
    has_insp = "Inspection" in labels or "ESCALATED_TO" in rels or "RELATED_RECALL" in rels
    has_cfr = bool(labels & {"Observation", "FDACitation", "CFRCitation"}) or "OFFICIAL_CITATION" in rels
    joined = " ".join(queries)
    if labels & {"ComplianceAction", "ImportRefusal"} or rels & {"SUBJECT_OF_ACTION", "HAD_IMPORT_REFUSAL"}:
        return "actions", EXEMPLAR_TEMPLATES["actions"], {}
    if has_wl and has_rc:
        return "wl_recall", EXEMPLAR_TEMPLATES["wl_recall"], {}
    if has_rc:
        return "insp_recall", EXEMPLAR_TEMPLATES["insp_recall"], {}
    if has_wl and has_insp:
        return "escalations", EXEMPLAR_TEMPLATES["escalations"], {}
    if has_cfr:
        return "cfr", EXEMPLAR_TEMPLATES["cfr"], {}
    if has_insp and not has_wl:
        m = re.search(r"['\"](OAI|VAI|NAI)['\"]", joined)
        if m:
            return "classification", EXEMPLAR_TEMPLATES["classification"], {"classification": m.group(1)}
    return "escalations", EXEMPLAR_TEMPLATES["escalations"], {}


def graph_has_entities(graph: Optional[dict[str, Any]]) -> bool:
    return bool(graph and graph.get("nodes"))


async def fetch_exemplar_rows(
    relate: RelateClient, executed_queries: list[dict[str, Any]]
) -> tuple[str, list[dict[str, Any]], dict[str, Any]]:
    """Run ONE read-only exemplar query; return (template_id, rows, executed-query record)."""
    texts = [str(q.get("cypher") or "") for q in executed_queries]
    template_id, cypher, params = select_exemplar_template(texts)
    res = await relate.query(cypher, params, readonly=True)
    record = {
        "tool": "exemplar_fallback",
        "cypher": res.executed_cypher,
        "elapsed_ms": res.elapsed_ms,
        "row_count": len(res.rows),
    }
    return template_id, rows_or_empty(res.rows), record


def rows_or_empty(rows: Any) -> list[dict[str, Any]]:
    return [r for r in (rows or []) if isinstance(r, dict)]
