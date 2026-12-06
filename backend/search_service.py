"""Search, inspection detail, filter discovery, and graph exploration services backed by RelateDB."""

from __future__ import annotations

import asyncio
import json
import time
from pathlib import Path
from typing import Any, Optional

from backend.config import Settings
from backend.evidence import (
    EvidenceResolver,
    compute_reconciliation_status,
    format_cfr_list,
    infer_product_type,
    make_snippet,
    parse_firm_location,
    product_type_terms,
)
from backend.graph_builder import GraphBuilder
from backend.openrouter_client import OpenRouterClient, OpenRouterError
from backend.rate_limit import PRESET_QUESTIONS
from backend.relate_client import RelateClient, sanitize_fulltext_query
from backend.wl_pdf import resolve_wl_archive_pdf, resolve_wl_json_text
from backend.recall_pdf import resolve_recall_json

_FILTERS_CACHE_TTL = 60.0
_filters_cache: dict[str, tuple[float, dict[str, Any]]] = {}


def clear_filters_cache() -> None:
    """Clear the cached filters response (useful for tests)."""
    _filters_cache.clear()


async def fetch_corpus_counts(relate: RelateClient) -> tuple[bool, float, dict[str, int]]:
    """Query live RelateDB entity and escalation counts."""
    cypher = """
    CALL () { MATCH (i:Inspection) RETURN count(i) AS inspections }
    CALL () { MATCH (o:Observation) RETURN count(o) AS observations }
    CALL () {
      MATCH (e:Establishment)
      RETURN count(e) AS establishments,
             sum(CASE WHEN e.fda_verified = true THEN 1 ELSE 0 END) AS verified_establishments
    }
    CALL () { MATCH (w:WarningLetter) RETURN count(w) AS warning_letters }
    CALL () { MATCH (:Inspection)-[esc:ESCALATED_TO]->(:WarningLetter) RETURN count(esc) AS escalations }
    CALL () { MATCH (rc:Recall) RETURN count(rc) AS recalls }
    RETURN inspections, observations, establishments, verified_establishments, warning_letters, escalations, recalls
    """
    try:
        res = await relate.query(cypher)
        row = res.rows[0] if res.rows else {}
        counts = {
            "inspections": int(row.get("inspections") or 0),
            "observations": int(row.get("observations") or 0),
            "establishments": int(row.get("establishments") or 0),
            "verified_establishments": int(row.get("verified_establishments") or 0),
            "warning_letters": int(row.get("warning_letters") or 0),
            "escalations": int(row.get("escalations") or 0),
            "recalls": int(row.get("recalls") or 0),
        }
        return True, res.elapsed_ms, counts
    except Exception:
        return False, 0.0, {
            "inspections": 0,
            "observations": 0,
            "establishments": 0,
            "verified_establishments": 0,
            "warning_letters": 0,
            "escalations": 0,
            "recalls": 0,
        }


async def get_filters_payload(
    relate: RelateClient,
    evidence: EvidenceResolver,
    cache_key: str,
) -> dict[str, Any]:
    """Return top countries, product_types, featured_feis, and preset_questions."""
    now = time.monotonic()
    cached = _filters_cache.get(cache_key)
    if cached and (now - cached[0]) < _FILTERS_CACHE_TTL:
        return cached[1]

    q_countries = """
    MATCH (e:Establishment)
    WHERE e.fda_country IS NOT NULL AND trim(e.fda_country) <> ''
    RETURN e.fda_country AS country, count(DISTINCT e) AS cnt
    ORDER BY cnt DESC, country ASC
    LIMIT 25
    """
    q_pt = """
    MATCH (w:WarningLetter)
    WHERE w.product_type IS NOT NULL AND trim(w.product_type) <> ''
    RETURN w.product_type AS pt, count(DISTINCT w) AS cnt
    ORDER BY cnt DESC, pt ASC
    LIMIT 15
    """
    q_est_types = """
    MATCH (i:Inspection)
    WHERE i.establishment_type IS NOT NULL AND trim(i.establishment_type) <> ''
    RETURN i.establishment_type AS pt, count(DISTINCT i) AS cnt
    ORDER BY cnt DESC, pt ASC
    LIMIT 10
    """
    q_featured = """
    MATCH (e:Establishment)<-[:AT_ESTABLISHMENT]-(i:Inspection)-[esc:ESCALATED_TO]->(w:WarningLetter)
    WHERE e.fei IS NOT NULL AND trim(e.fei) <> ''
    WITH e,
         collect(DISTINCT i.source_file)[0] AS sample_source,
         collect(DISTINCT i.cam)[0] AS sample_cam,
         collect(DISTINCT w.product_type)[0] AS wl_pt,
         collect(DISTINCT i.establishment_type)[0] AS est_pt,
         count(DISTINCT w) AS escalated_count
    RETURN e.fei AS fei,
           coalesce(e.fda_legal_name, 'FEI ' + e.fei) AS firm_name,
           coalesce(e.fda_country, '') AS country,
           coalesce(wl_pt, est_pt, '') AS product_type,
           sample_source,
           sample_cam,
           escalated_count
    ORDER BY escalated_count DESC, fei ASC
    LIMIT 12
    """
    q_featured_fallback = """
    MATCH (e:Establishment)<-[:AT_ESTABLISHMENT]-(i:Inspection)
    WHERE e.fei IS NOT NULL AND trim(e.fei) <> ''
    WITH e,
         collect(DISTINCT i.firm_name)[0] AS raw_firm,
         collect(DISTINCT i.source_file)[0] AS sample_source,
         collect(DISTINCT i.cam)[0] AS sample_cam,
         collect(DISTINCT i.establishment_type)[0] AS est_pt,
         count(DISTINCT i) AS insp_count
    RETURN e.fei AS fei,
           coalesce(e.fda_legal_name, raw_firm, 'FEI ' + e.fei) AS firm_name,
           coalesce(e.fda_country, '') AS country,
           coalesce(est_pt, '') AS product_type,
           sample_source,
           sample_cam,
           0 AS escalated_count,
           insp_count
    ORDER BY insp_count DESC, fei ASC
    LIMIT 8
    """

    q_cls = """
    MATCH (i:Inspection)
    WHERE i.classification IS NOT NULL AND trim(i.classification) <> ''
    RETURN i.classification AS cls, count(DISTINCT i) AS cnt
    ORDER BY cnt DESC, cls ASC
    """

    res_c, res_pt, res_et, res_feat, res_cls = await asyncio.gather(
        relate.query(q_countries),
        relate.query(q_pt),
        relate.query(q_est_types),
        relate.query(q_featured),
        relate.query(q_cls),
    )

    # FDA Data Dashboard inspection classification (OAI/VAI/NAI), in severity order, with live counts.
    cls_counts = {str(r.get("cls")).upper(): int(r.get("cnt") or 0) for r in res_cls.rows if r.get("cls")}
    classifications = [
        {"value": v, "label": lbl, "count": cls_counts[v]}
        for v, lbl in (
            ("OAI", "Official Action Indicated"),
            ("VAI", "Voluntary Action Indicated"),
            ("NAI", "No Action Indicated"),
        )
        if v in cls_counts
    ]

    countries = [r["country"] for r in res_c.rows if r.get("country")]
    if not countries:
        countries = ["United States"]

    seen_pt: set[str] = set()
    product_types: list[str] = []
    for r in res_pt.rows:
        val = (r.get("pt") or "").strip()
        if val and val.lower() not in seen_pt:
            seen_pt.add(val.lower())
            product_types.append(val)
    for canonical in ["Drugs", "Devices", "Biologics", "Food/Cosmetics", "Veterinary"]:
        if canonical.lower() not in seen_pt:
            seen_pt.add(canonical.lower())
            product_types.append(canonical)
    if len(product_types) < 8:
        for r in res_et.rows:
            val = (r.get("pt") or "").strip()
            if val and val.lower() not in seen_pt:
                seen_pt.add(val.lower())
                product_types.append(val)
            if len(product_types) >= 12:
                break

    featured_rows = res_feat.rows
    if not featured_rows:
        featured_rows = (await relate.query(q_featured_fallback)).rows

    # Prioritize establishments with a locally bundled PDF so Tab 2 -> PDF jump shines in demo mode.
    featured_feis: list[dict[str, Any]] = []
    for r in featured_rows:
        _, pdf_avail = evidence.resolve_pdf(r.get("sample_source"), cam=r.get("sample_cam"))
        featured_feis.append(
            {
                "fei": str(r.get("fei") or ""),
                "firm_name": r.get("firm_name") or "",
                "country": r.get("country") or "",
                "product_type": r.get("product_type") or "",
                "escalated_count": int(r.get("escalated_count") or 0),
                "pdf_available": pdf_avail,
            }
        )
    featured_feis.sort(key=lambda x: (not x["pdf_available"], -x["escalated_count"], x["fei"]))
    featured_feis = featured_feis[:8]

    payload = {
        "countries": countries,
        "product_types": product_types,
        "classifications": classifications,
        "preset_questions": PRESET_QUESTIONS,
        "featured_feis": featured_feis,
    }
    _filters_cache[cache_key] = (now, payload)
    return payload


_OFFICIAL_DESC_MAX = 300


def _as_list(value: Any) -> list[Any]:
    """Coerce a nullable scalar/list property into a list of non-empty values."""
    if value is None:
        return []
    if isinstance(value, (list, tuple)):
        return [v for v in value if v not in (None, "")]
    return [value] if value != "" else []


def _latest_fy(fy_frequency: Any, fy_years: Any, fy_counts: Any) -> tuple[Optional[int], Optional[int]]:
    """Return (latest_year, count) from fy_years/fy_counts, else from the JSON fy_frequency string."""
    years = [y for y in _as_list(fy_years)]
    counts = [c for c in _as_list(fy_counts)]
    pairs: list[tuple[int, int]] = []
    if years and len(years) == len(counts):
        for y, c in zip(years, counts):
            try:
                pairs.append((int(y), int(c)))
            except (TypeError, ValueError):
                continue
    if not pairs and fy_frequency:
        try:
            data = json.loads(fy_frequency) if isinstance(fy_frequency, str) else dict(fy_frequency)
            for y, c in data.items():
                pairs.append((int(y), int(c)))
        except (TypeError, ValueError):
            pairs = []
    if not pairs:
        return None, None
    year, count = max(pairs, key=lambda p: p[0])
    return year, count


def normalize_official_citation(raw: Any) -> Optional[dict[str, Any]]:
    """Shape an OFFICIAL_CITATION/FDACitation row into the API payload (None when absent)."""
    if not raw or not isinstance(raw, dict) or not raw.get("cfr"):
        return None
    desc = (raw.get("long_description") or "").strip()
    if len(desc) > _OFFICIAL_DESC_MAX:
        desc = desc[: _OFFICIAL_DESC_MAX - 1].rstrip() + "\u2026"
    year, count = _latest_fy(raw.get("fy_frequency"), raw.get("fy_years"), raw.get("fy_counts"))
    score = raw.get("score")
    return {
        "cfr": raw.get("cfr"),
        "short_description": raw.get("short_description"),
        "long_description": desc or None,
        "cite_id": str(raw["cite_id"]) if raw.get("cite_id") not in (None, "") else None,
        "score": round(float(score), 4) if score is not None else None,
        "method": raw.get("method"),
        "fy_latest_year": year,
        "fy_latest_count": count,
    }


def _pick_escalation(escalations: list[dict[str, Any]]) -> Optional[dict[str, Any]]:
    valid = [e for e in (escalations or []) if e and e.get("warning_letter_id")]
    if not valid:
        return None
    valid.sort(key=lambda x: (x.get("days_after_483") is None, x.get("days_after_483") or 9999))
    best = valid[0]
    return {
        "warning_letter_id": best.get("warning_letter_id"),
        "marcs_id": best.get("marcs_id"),
        "days_after_483": best.get("days_after_483"),
        "issue_date": best.get("issue_date"),
        "source_url": best.get("source_url"),
        "subject": best.get("subject"),
        "action_type": best.get("action_type"),
    }


def _normalize_obs_hit(row: dict[str, Any], evidence: EvidenceResolver) -> dict[str, Any]:
    loc = parse_firm_location(row.get("firm_location"))
    escalations = row.get("escalations") or []
    best_esc = _pick_escalation(escalations)
    wl_pt = next((e.get("product_type") for e in escalations if e and e.get("product_type")), None)
    pdf_stem, pdf_available = evidence.resolve_pdf(
        row.get("source_file"),
        row.get("source_files"),
        cam=row.get("cam"),
    )
    fei = row.get("fei")
    obs_text = row.get("obs_text") or ""
    obs_gemini = row.get("obs_gemini")
    return {
        "id": row["id"],
        "kind": "observation",
        "inspection_id": row.get("inspection_id"),
        "score": round(float(row.get("score") or 0.0), 4),
        "fei_number": fei,
        "firm_name": row.get("firm_name"),
        "fda_legal_name": row.get("fda_legal_name") or row.get("firm_name"),
        "fda_verified": bool(row.get("fda_verified")),
        "city": row.get("fda_city") or loc.get("city"),
        "state": row.get("fda_state") or loc.get("state"),
        "country": row.get("fda_country") or loc.get("country"),
        "product_type": infer_product_type(wl_pt, row.get("establishment_type")),
        "issue_date": row.get("issue_date"),
        "inspection_classification": row.get("inspection_classification"),
        "heading": row.get("heading"),
        "snippet": make_snippet(obs_text),
        "observation_text": obs_text,
        "observation_text_gemini": obs_gemini,
        "reconciliation_status": compute_reconciliation_status(obs_text, obs_gemini),
        "cfr_citations": format_cfr_list(row.get("cfr_keys") or []),
        "pdf_stem": pdf_stem,
        "pdf_available": pdf_available,
        "fda_media_url": evidence.resolve_fda_media_url(pdf_stem=pdf_stem, cam=row.get("cam"), fei=fei),
        "pdf_page": row.get("pdf_page"),
        "pdf_page_end": row.get("pdf_page_end"),
        "printed_page": row.get("printed_page"),
        "observation_number": row.get("observation_number"),
        "escalation": best_esc,
        "warning_letter_id": best_esc["warning_letter_id"] if best_esc else None,
        "marcs_id": best_esc["marcs_id"] if best_esc else None,
        "source_url": best_esc["source_url"] if best_esc else None,
        "issuing_office": None,
        "subject": best_esc["subject"] if best_esc else None,
        "action_type": best_esc["action_type"] if best_esc else None,
        "linked_inspection_ids": [row.get("inspection_id")] if row.get("inspection_id") else [],
    }


def _normalize_doc_hit(row: dict[str, Any], evidence: EvidenceResolver) -> dict[str, Any]:
    loc = parse_firm_location(row.get("firm_location"))
    escalations = row.get("escalations") or []
    best_esc = _pick_escalation(escalations)
    wl_pt = next((e.get("product_type") for e in escalations if e and e.get("product_type")), None)
    pdf_stem, pdf_available = evidence.resolve_pdf(
        row.get("source_file"),
        row.get("source_files"),
        cam=row.get("cam"),
    )
    fei = row.get("fei")
    obs_preview = row.get("lead_obs_text") or ""
    obs_count = row.get("observation_count") or 0
    snippet = (
        make_snippet(obs_preview)
        if obs_preview
        else f"Form FDA 483 ({obs_count} observations) — {row.get('establishment_type') or 'Inspection'}"
    )
    return {
        "id": row["id"],
        "kind": "483_doc",
        "inspection_id": row["id"],
        "score": round(float(row.get("score") or 0.0), 4),
        "fei_number": fei,
        "firm_name": row.get("firm_name"),
        "fda_legal_name": row.get("fda_legal_name") or row.get("firm_name"),
        "fda_verified": bool(row.get("fda_verified")),
        "city": row.get("fda_city") or loc.get("city"),
        "state": row.get("fda_state") or loc.get("state"),
        "country": row.get("fda_country") or loc.get("country"),
        "product_type": infer_product_type(wl_pt, row.get("establishment_type")),
        "issue_date": row.get("issue_date"),
        "inspection_classification": row.get("inspection_classification"),
        "heading": row.get("establishment_type"),
        "snippet": snippet,
        "observation_text": obs_preview or None,
        "observation_text_gemini": row.get("lead_obs_gemini"),
        "reconciliation_status": compute_reconciliation_status(
            obs_preview, row.get("lead_obs_gemini")
        )
        if obs_preview
        else None,
        "cfr_citations": format_cfr_list(row.get("cfr_keys") or []),
        "pdf_stem": pdf_stem,
        "pdf_available": pdf_available,
        "fda_media_url": evidence.resolve_fda_media_url(pdf_stem=pdf_stem, cam=row.get("cam"), fei=fei),
        "pdf_page": row.get("lead_pdf_page") or 1,
        "pdf_page_end": row.get("lead_pdf_page_end") or row.get("total_pages") or 1,
        "printed_page": row.get("lead_printed_page"),
        "observation_number": row.get("lead_obs_number"),
        "escalation": best_esc,
        "warning_letter_id": best_esc["warning_letter_id"] if best_esc else None,
        "marcs_id": best_esc["marcs_id"] if best_esc else None,
        "source_url": best_esc["source_url"] if best_esc else None,
        "issuing_office": None,
        "subject": best_esc["subject"] if best_esc else None,
        "action_type": best_esc["action_type"] if best_esc else None,
        "linked_inspection_ids": [row["id"]],
    }


def _normalize_wl_hit(row: dict[str, Any], evidence: EvidenceResolver) -> dict[str, Any]:
    linked = [x for x in (row.get("linked_inspections") or []) if x and x.get("inspection_id")]
    linked.sort(key=lambda x: (x.get("days_after_483") is None, x.get("days_after_483") or 9999))
    primary_insp = linked[0] if linked else None

    pdf_stem: Optional[str] = None
    pdf_available = False
    fda_media_url: Optional[str] = None
    if primary_insp:
        pdf_stem, pdf_available = evidence.resolve_pdf(
            primary_insp.get("source_file"),
            primary_insp.get("source_files"),
            cam=primary_insp.get("cam"),
        )
        fda_media_url = evidence.resolve_fda_media_url(
            pdf_stem=pdf_stem,
            cam=primary_insp.get("cam"),
            fei=row.get("fei"),
        )
    elif row.get("fei"):
        fda_media_url = evidence.resolve_fda_media_url(fei=row.get("fei"))

    escalation = None
    if primary_insp:
        escalation = {
            "warning_letter_id": row["id"],
            "marcs_id": row.get("marcs_id"),
            "days_after_483": primary_insp.get("days_after_483"),
            "issue_date": row.get("issue_date"),
            "source_url": row.get("source_url"),
            "subject": row.get("subject"),
            "action_type": row.get("action_type"),
        }

    preview = row.get("text_preview") or row.get("subject") or ""
    return {
        "id": row["id"],
        "kind": "warning_letter",
        "inspection_id": primary_insp.get("inspection_id") if primary_insp else None,
        "score": round(float(row.get("score") or 0.0), 4),
        "fei_number": row.get("fei") or None,
        "firm_name": row.get("company_name") or row.get("fda_legal_name"),
        "fda_legal_name": row.get("fda_legal_name") or row.get("company_name"),
        "fda_verified": bool(row.get("fda_verified")),
        "city": row.get("fda_city"),
        "state": row.get("fda_state"),
        "country": row.get("fda_country"),
        "product_type": row.get("product_type") or None,
        "issue_date": row.get("issue_date") or None,
        "heading": row.get("subject") or row.get("action_type"),
        "snippet": make_snippet(preview),
        "observation_text": row.get("text_preview") or None,
        "observation_text_gemini": None,
        "reconciliation_status": None,
        "cfr_citations": format_cfr_list(row.get("cfr_keys") or []),
        "pdf_stem": pdf_stem,
        "pdf_available": pdf_available,
        "fda_media_url": fda_media_url,
        "pdf_page": 1 if primary_insp else None,
        "pdf_page_end": None,
        "printed_page": None,
        "observation_number": None,
        "escalation": escalation,
        "warning_letter_id": row["id"],
        "marcs_id": row.get("marcs_id"),
        "source_url": row.get("source_url") or None,
        "issuing_office": row.get("issuing_office") or None,
        "subject": row.get("subject") or None,
        "text_preview": row.get("text_preview") or None,
        "has_local_text": (
            bool(row.get("has_local_text"))
            if row.get("has_local_text") is not None
            else bool(row.get("text_preview"))
        ),
        "action_type": row.get("action_type") or "Warning Letter",
        "linked_inspection_id": primary_insp.get("inspection_id") if primary_insp else None,
        "linked_inspection_ids": [x["inspection_id"] for x in linked],
    }


def _filter_clauses(
    country: Optional[str],
    pt_terms: list[str],
    *,
    is_wl: bool = False,
    classification: Optional[str] = None,
) -> str:
    clauses: list[str] = []
    if classification:
        clauses.append("toUpper(coalesce(i.classification, '')) = toUpper($classification)")
    if country:
        if is_wl:
            clauses.append("toLower(coalesce(e.fda_country, '')) = toLower($country)")
        else:
            clauses.append(
                "(toLower(coalesce(e.fda_country, '')) = toLower($country) "
                "OR toLower(coalesce(i.firm_location, '')) CONTAINS toLower($country))"
            )
    if pt_terms:
        if is_wl:
            clauses.append(
                "ANY(term IN $pt_terms WHERE toLower(coalesce(w.product_type, '')) CONTAINS term)"
            )
        else:
            clauses.append(
                "ANY(term IN $pt_terms WHERE toLower(coalesce(i.establishment_type, '')) CONTAINS term "
                "OR ANY(esc_item IN escalations WHERE toLower(coalesce(esc_item.product_type, '')) CONTAINS term))"
            )
    return ("WHERE " + " AND ".join(clauses)) if clauses else ""


def _obs_tail_cypher(
    country: Optional[str],
    pt_terms: list[str],
    escalated_only: bool,
    classification: Optional[str] = None,
) -> str:
    esc_match = (
        "MATCH (i)-[esc:ESCALATED_TO]->(w:WarningLetter)"
        if escalated_only
        else "OPTIONAL MATCH (i)-[esc:ESCALATED_TO]->(w:WarningLetter)"
    )
    where_clause = _filter_clauses(country, pt_terms, is_wl=False, classification=classification)
    return f"""
    MATCH (i:Inspection)-[:HAS_OBSERVATION]->(o)
    MATCH (i)-[:AT_ESTABLISHMENT]->(e:Establishment)
    {esc_match}
    WITH o, score, i, e,
         collect(CASE WHEN w IS NOT NULL THEN {{
           warning_letter_id: w.id,
           marcs_id: w.marcs_id,
           days_after_483: esc.days_after_483,
           issue_date: w.issue_date,
           source_url: w.source_url,
           subject: w.subject,
           action_type: w.action_type,
           product_type: w.product_type
         }} END) AS escalations
    {where_clause}
    OPTIONAL MATCH (o)-[:CITES]->(c:CFRCitation)
    RETURN o.id AS id,
           score,
           i.id AS inspection_id,
           i.cam AS cam,
           coalesce(e.fei, i.fei) AS fei,
           i.firm_name AS firm_name,
           e.fda_legal_name AS fda_legal_name,
           e.fda_verified AS fda_verified,
           e.fda_city AS fda_city,
           e.fda_state AS fda_state,
           e.fda_country AS fda_country,
           i.firm_location AS firm_location,
           i.establishment_type AS establishment_type,
           i.classification AS inspection_classification,
           i.date_issued_iso AS issue_date,
           i.source_file AS source_file,
           i.source_files AS source_files,
           o.heading AS heading,
           o.text AS obs_text,
           o.observation_text_gemini AS obs_gemini,
           o.pdf_page AS pdf_page,
           o.pdf_page_end AS pdf_page_end,
           o.printed_page AS printed_page,
           o.number AS observation_number,
           escalations,
           collect(DISTINCT c.key) AS cfr_keys
    ORDER BY score DESC, i.date_issued_iso DESC
    LIMIT $limit
    """


def _doc_tail_cypher(
    country: Optional[str],
    pt_terms: list[str],
    escalated_only: bool,
    classification: Optional[str] = None,
) -> str:
    esc_match = (
        "MATCH (i)-[esc:ESCALATED_TO]->(w:WarningLetter)"
        if escalated_only
        else "OPTIONAL MATCH (i)-[esc:ESCALATED_TO]->(w:WarningLetter)"
    )
    where_clause = _filter_clauses(country, pt_terms, is_wl=False, classification=classification)
    return f"""
    MATCH (i)-[:AT_ESTABLISHMENT]->(e:Establishment)
    {esc_match}
    WITH i, score, e,
         collect(CASE WHEN w IS NOT NULL THEN {{
           warning_letter_id: w.id,
           marcs_id: w.marcs_id,
           days_after_483: esc.days_after_483,
           issue_date: w.issue_date,
           source_url: w.source_url,
           subject: w.subject,
           action_type: w.action_type,
           product_type: w.product_type
         }} END) AS escalations
    {where_clause}
    OPTIONAL MATCH (i)-[:HAS_OBSERVATION]->(o:Observation)
    OPTIONAL MATCH (o)-[:CITES]->(c:CFRCitation)
    WITH i, score, e, escalations, o, collect(DISTINCT c.key) AS obs_cfrs
    ORDER BY o.ordinal ASC
    WITH i, score, e, escalations,
         collect(o)[0] AS lead_obs,
         reduce(acc = [], ks IN collect(obs_cfrs) | acc + ks) AS all_cfrs
    RETURN i.id AS id,
           score,
           i.cam AS cam,
           coalesce(e.fei, i.fei) AS fei,
           i.firm_name AS firm_name,
           e.fda_legal_name AS fda_legal_name,
           e.fda_verified AS fda_verified,
           e.fda_city AS fda_city,
           e.fda_state AS fda_state,
           e.fda_country AS fda_country,
           i.firm_location AS firm_location,
           i.establishment_type AS establishment_type,
           i.classification AS inspection_classification,
           i.date_issued_iso AS issue_date,
           i.source_file AS source_file,
           i.source_files AS source_files,
           i.total_pages AS total_pages,
           i.observation_count AS observation_count,
           lead_obs.text AS lead_obs_text,
           lead_obs.observation_text_gemini AS lead_obs_gemini,
           lead_obs.pdf_page AS lead_pdf_page,
           lead_obs.pdf_page_end AS lead_pdf_page_end,
           lead_obs.printed_page AS lead_printed_page,
           lead_obs.number AS lead_obs_number,
           escalations,
           all_cfrs AS cfr_keys
    ORDER BY score DESC, i.date_issued_iso DESC
    LIMIT $limit
    """


def _wl_tail_cypher(
    country: Optional[str],
    pt_terms: list[str],
    escalated_only: bool,
    classification: Optional[str] = None,
) -> str:
    esc_match = (
        "MATCH (i:Inspection)-[esc:ESCALATED_TO]->(w)"
        if (escalated_only or classification)
        else "OPTIONAL MATCH (i:Inspection)-[esc:ESCALATED_TO]->(w)"
    )
    where_clause = _filter_clauses(country, pt_terms, is_wl=True, classification=classification)
    return f"""
    OPTIONAL MATCH (e:Establishment)-[:RECEIVED_WARNING_LETTER]->(w)
    {esc_match}
    {where_clause}
    OPTIONAL MATCH (i)-[:HAS_OBSERVATION]->(:Observation)-[:CITES]->(c:CFRCitation)
    WITH w, score,
         collect(DISTINCT e)[0] AS est,
         collect(CASE WHEN i IS NOT NULL THEN {{
           inspection_id: i.id,
           cam: i.cam,
           source_file: i.source_file,
           source_files: i.source_files,
           days_after_483: esc.days_after_483
         }} END) AS linked_inspections,
         collect(DISTINCT c.key) AS cfr_keys
    RETURN w.id AS id,
           score,
           w.marcs_id AS marcs_id,
           coalesce(w.fei, est.fei) AS fei,
           w.action_type AS action_type,
           w.issue_date AS issue_date,
           w.company_name AS company_name,
           coalesce(est.fda_legal_name, w.fda_legal_name) AS fda_legal_name,
           est.fda_verified AS fda_verified,
           est.fda_city AS fda_city,
           est.fda_state AS fda_state,
           est.fda_country AS fda_country,
           w.product_type AS product_type,
           w.issuing_office AS issuing_office,
           w.subject AS subject,
           w.source_url AS source_url,
           w.text_preview AS text_preview,
           w.has_local_text AS has_local_text,
           linked_inspections,
           cfr_keys
    ORDER BY score DESC, w.issue_date DESC
    LIMIT $limit
    """


def _normalize_recall_hit(row: dict[str, Any]) -> dict[str, Any]:
    event_id = str(row.get("event_id") or "").strip()
    recall_id = str(row.get("id") or f"RECALL:{event_id}").strip()
    fei = row.get("fei") or None
    firm = row.get("fda_legal_name") or row.get("recalling_firm") or "Unknown Firm"
    classification = row.get("classification") or "Not Yet Classified"
    status = row.get("status") or ""
    product_count = int(row.get("product_count") or 0)
    reason = str(row.get("reason_for_recall") or "")
    prod_summary = str(row.get("product_summary") or "")
    snippet = make_snippet(f"{reason} — {prod_summary}" if prod_summary else reason, 320)
    return {
        "kind": "recall",
        "result_type": "recall",
        "id": recall_id,
        "recall_id": recall_id,
        "event_id": event_id,
        "score": round(float(row.get("score") or 0.0), 4),
        "fei_number": fei,
        "firm_name": firm,
        "fda_legal_name": row.get("fda_legal_name"),
        "fda_verified": bool(row.get("fda_verified")),
        "city": row.get("city") or row.get("fda_city"),
        "state": row.get("state") or row.get("fda_state"),
        "country": row.get("country") or row.get("fda_country"),
        "product_type": row.get("product_type") or "Other",
        "center": row.get("center"),
        "classification": classification,
        "status": status,
        "product_count": product_count,
        "issue_date": row.get("initiation_date") or row.get("classification_date") or row.get("enforcement_report_date"),
        "date_issued": row.get("initiation_date") or row.get("classification_date") or row.get("enforcement_report_date"),
        "title": f"{classification} Recall #{event_id} · {firm}",
        "snippet": snippet,
        "source_url": row.get("official_ires_url"),
        "official_ires_url": row.get("official_ires_url"),
        "record_sha256": row.get("record_sha256"),
        "press_release_count": int(row.get("press_release_count") or 0),
        "audit_history_count": int(row.get("audit_history_count") or 0),
        "pdf_available": False,
        "recall_pdf_available": True,
        "recall_pdf_url": f"/api/recall/{recall_id}/pdf",
        "escalated": False,
        "escalation": None,
    }


def _recall_tail_cypher(
    country: Optional[str],
    pt_terms: list[str],
) -> str:
    clauses = ["true"]
    if country:
        clauses.append("toLower(coalesce(rc.country, e.fda_country, '')) CONTAINS toLower($country)")
    if pt_terms:
        clauses.append("any(t IN $pt_terms WHERE toLower(coalesce(rc.product_type, '')) CONTAINS t)")
    where_str = " AND ".join(clauses)
    return f"""
    OPTIONAL MATCH (e:Establishment)-[:HAD_RECALL]->(rc)
    WHERE {where_str}
    RETURN score,
           rc.id AS id,
           rc.event_id AS event_id,
           coalesce(rc.fei, e.fei) AS fei,
           rc.recalling_firm AS recalling_firm,
           e.fda_legal_name AS fda_legal_name,
           e.fda_verified AS fda_verified,
           rc.city AS city,
           rc.state AS state,
           rc.country AS country,
           e.fda_city AS fda_city,
           e.fda_state AS fda_state,
           e.fda_country AS fda_country,
           rc.center AS center,
           rc.product_type AS product_type,
           rc.classification AS classification,
           rc.status AS status,
           rc.product_count AS product_count,
           rc.initiation_date AS initiation_date,
           rc.classification_date AS classification_date,
           rc.enforcement_report_date AS enforcement_report_date,
           rc.reason_for_recall AS reason_for_recall,
           rc.product_summary AS product_summary,
           rc.official_ires_url AS official_ires_url,
           rc.record_sha256 AS record_sha256,
           rc.press_release_count AS press_release_count,
           rc.audit_history_count AS audit_history_count
    ORDER BY score DESC, rc.initiation_date DESC
    LIMIT $limit
    """


def _fuse_rrf(
    vec_hits: list[dict[str, Any]],
    ft_hits: list[dict[str, Any]],
    limit: int,
) -> list[dict[str, Any]]:
    """Fuse vector (0.7) and fulltext (0.3) ranked hits via Reciprocal Rank Fusion."""
    rrf_scores: dict[str, float] = {}
    items: dict[str, dict[str, Any]] = {}

    for rank, hit in enumerate(vec_hits):
        hid = hit["id"]
        rrf_scores[hid] = rrf_scores.get(hid, 0.0) + 0.7 / (60.0 + rank + 1.0)
        items[hid] = hit

    for rank, hit in enumerate(ft_hits):
        hid = hit["id"]
        rrf_scores[hid] = rrf_scores.get(hid, 0.0) + 0.3 / (60.0 + rank + 1.0)
        if hid not in items:
            items[hid] = hit

    # Normalize against theoretical rank-0 consensus max (1 / 61) so scores sit cleanly in (0, 1].
    max_rrf = 1.0 / 61.0
    fused: list[dict[str, Any]] = []
    for hid, raw_rrf in sorted(rrf_scores.items(), key=lambda kv: -kv[1])[:limit]:
        entry = dict(items[hid])
        entry["score"] = round(min(1.0, raw_rrf / max_rrf), 4)
        fused.append(entry)
    return fused


async def _search_single_scope(
    relate: RelateClient,
    evidence: EvidenceResolver,
    *,
    scope: str,
    mode: str,
    query_text: str,
    query_vec: Optional[list[float]],
    country: Optional[str],
    product_type: Optional[str],
    escalated_only: bool,
    limit: int,
    classification: Optional[str] = None,
) -> tuple[list[dict[str, Any]], list[str]]:
    pt_terms = product_type_terms(product_type)
    has_filters = bool(country or pt_terms or escalated_only or classification)
    candidate_k = min(400, max(limit * 10, 150)) if has_filters else max(limit * 3, 40)
    common_params: dict[str, Any] = {
        "k": candidate_k,
        "limit": limit,
        "country": country,
        "pt_terms": pt_terms,
        "classification": classification,
    }
    executed: list[str] = []

    # Recalls are not Warning Letter escalations; when escalated_only=True in scope='all', skip recalls cleanly.
    if scope == "recalls" and escalated_only:
        return [], executed
    # Classification (OAI/VAI/NAI) is an inspection attribute; recalls carry their own Class I-III.
    if scope == "recalls" and classification:
        return [], executed

    # Empty query: browse featured/recent records matching filters
    if not query_text.strip():
        if scope == "observations":
            stmt = (
                "MATCH (o:Observation) WITH o, 1.0 AS score "
                + _obs_tail_cypher(country, pt_terms, escalated_only, classification)
            )
            res = await relate.query(stmt, common_params)
            return [_normalize_obs_hit(r, evidence) for r in res.rows], [res.executed_cypher]
        if scope == "483_docs":
            stmt = (
                "MATCH (i:Inspection) WITH i, 1.0 AS score "
                + _doc_tail_cypher(country, pt_terms, escalated_only, classification)
            )
            res = await relate.query(stmt, common_params)
            return [_normalize_doc_hit(r, evidence) for r in res.rows], [res.executed_cypher]
        if scope == "recalls":
            stmt = (
                "MATCH (rc:Recall) WITH rc, 1.0 AS score "
                + _recall_tail_cypher(country, pt_terms)
            )
            res = await relate.query(stmt, common_params)
            return [_normalize_recall_hit(r) for r in res.rows], [res.executed_cypher]
        stmt = (
            "MATCH (w:WarningLetter) WITH w, 1.0 AS score "
            + _wl_tail_cypher(country, pt_terms, escalated_only, classification)
        )
        res = await relate.query(stmt, common_params)
        return [_normalize_wl_hit(r, evidence) for r in res.rows], [res.executed_cypher]

    async def run_vector() -> list[dict[str, Any]]:
        if query_vec is None:
            return []
        params = {**common_params, "vec": query_vec}
        if scope == "observations":
            stmt = (
                "CALL db.index.vector.queryNodes('obs_emb', $k, vector($vec, 2048, FLOAT32)) "
                "YIELD node AS o, score "
                + _obs_tail_cypher(country, pt_terms, escalated_only, classification)
            )
            res = await relate.query(stmt, params)
            executed.append(res.executed_cypher)
            return [_normalize_obs_hit(r, evidence) for r in res.rows]
        if scope == "483_docs":
            stmt = (
                "CALL db.index.vector.queryNodes('doc_emb', $k, vector($vec, 2048, FLOAT32)) "
                "YIELD node AS i, score "
                + _doc_tail_cypher(country, pt_terms, escalated_only, classification)
            )
            res = await relate.query(stmt, params)
            executed.append(res.executed_cypher)
            return [_normalize_doc_hit(r, evidence) for r in res.rows]
        if scope == "recalls":
            stmt = (
                "CALL db.index.vector.queryNodes('recall_emb', $k, vector($vec, 2048, FLOAT32)) "
                "YIELD node AS rc, score "
                + _recall_tail_cypher(country, pt_terms)
            )
            res = await relate.query(stmt, params)
            executed.append(res.executed_cypher)
            return [_normalize_recall_hit(r) for r in res.rows]
        stmt = (
            "CALL db.index.vector.queryNodes('wl_emb', $k, vector($vec, 2048, FLOAT32)) "
            "YIELD node AS w, score "
            + _wl_tail_cypher(country, pt_terms, escalated_only, classification)
        )
        res = await relate.query(stmt, params)
        executed.append(res.executed_cypher)
        return [_normalize_wl_hit(r, evidence) for r in res.rows]

    async def run_fulltext() -> list[dict[str, Any]]:
        ft_q = sanitize_fulltext_query(query_text)
        if not ft_q:
            return []
        ft_cap = min(600, max(candidate_k * 3, 150))
        params = {**common_params, "ft_q": ft_q, "ft_cap": ft_cap, "q_raw": query_text.strip()}
        if scope == "observations":
            stmt = (
                "MATCH (o:Observation) SEARCH o IN (FULLTEXT INDEX obs_text FOR $ft_q LIMIT $ft_cap) SCORE AS score "
                + _obs_tail_cypher(country, pt_terms, escalated_only, classification)
            )
            res = await relate.query(stmt, params)
            executed.append(res.executed_cypher)
            return [_normalize_obs_hit(r, evidence) for r in res.rows]
        if scope == "483_docs":
            # Form 483 fulltext searches obs_text aggregated per parent Inspection
            stmt = (
                "MATCH (o:Observation) SEARCH o IN (FULLTEXT INDEX obs_text FOR $ft_q LIMIT $ft_cap) SCORE AS score "
                "MATCH (i:Inspection)-[:HAS_OBSERVATION]->(o) "
                "WITH i, max(score) AS score "
                "ORDER BY score DESC LIMIT $k "
                + _doc_tail_cypher(country, pt_terms, escalated_only, classification)
            )
            res = await relate.query(stmt, params)
            executed.append(res.executed_cypher)
            return [_normalize_doc_hit(r, evidence) for r in res.rows]
        if scope == "recalls":
            stmt = (
                "MATCH (rc:Recall) SEARCH rc IN (FULLTEXT INDEX recall_text FOR $ft_q LIMIT $ft_cap) SCORE AS score "
                + _recall_tail_cypher(country, pt_terms)
            )
            res = await relate.query(stmt, params)
            executed.append(res.executed_cypher)
            return [_normalize_recall_hit(r) for r in res.rows]
        stmt = (
            "MATCH (w:WarningLetter) SEARCH w IN (FULLTEXT INDEX wl_text FOR $ft_q LIMIT $ft_cap) SCORE AS score "
            + _wl_tail_cypher(country, pt_terms, escalated_only, classification)
        )
        res = await relate.query(stmt, params)
        executed.append(res.executed_cypher)
        return [_normalize_wl_hit(r, evidence) for r in res.rows]

    try:
        if mode == "semantic":
            hits = await run_vector()
            return hits, executed
        if mode == "fulltext":
            hits = await run_fulltext()
            if hits:
                max_ft = max(h["score"] for h in hits) or 1.0
                for h in hits:
                    h["score"] = round(h["score"] / max_ft, 4)
            return hits, executed

        # Hybrid mode (RRF across vector + fulltext)
        vec_hits, ft_hits = await asyncio.gather(run_vector(), run_fulltext())
        if vec_hits and ft_hits:
            return _fuse_rrf(vec_hits, ft_hits, limit), executed
        if vec_hits:
            return vec_hits[:limit], executed
        if ft_hits:
            max_ft = max(h["score"] for h in ft_hits) or 1.0
            for h in ft_hits:
                h["score"] = round(h["score"] / max_ft, 4)
        return ft_hits[:limit], executed
    except Exception as exc:
        # Gracefully return empty hits if wl_emb / wl_text / recall_emb / recall_text index does not exist yet
        if scope in ("warning_letters", "recalls") and "index" in str(exc).lower():
            return [], executed
        raise


async def execute_search(
    relate: RelateClient,
    openrouter: OpenRouterClient,
    evidence: EvidenceResolver,
    settings: Settings,
    *,
    query: str,
    scope: str,
    mode: str,
    country: Optional[str],
    product_type: Optional[str],
    escalated_only: bool,
    limit: int,
    classification: Optional[str] = None,
) -> dict[str, Any]:
    """Execute 3-level hybrid/semantic/fulltext search across RelateDB."""
    t0 = time.perf_counter()
    embedding_ms = 0.0
    warning: Optional[str] = None
    query_vec: Optional[list[float]] = None
    effective_mode = mode

    if query.strip() and mode in ("hybrid", "semantic"):
        if not settings.has_openrouter_key:
            if mode == "semantic":
                raise OpenRouterError(
                    "OPENROUTER_API_KEY is not configured; semantic search is unavailable. "
                    "Switch mode to 'fulltext' or configure OPENROUTER_API_KEY.",
                    status_code=503,
                )
            effective_mode = "fulltext"
            warning = "OPENROUTER_API_KEY is not configured; degraded cleanly to fulltext search."
        else:
            query_vec, embedding_ms = await openrouter.embed_query(query)

    scopes = ["observations", "483_docs", "warning_letters", "recalls"] if scope == "all" else [scope]
    per_scope_limit = limit if scope != "all" else max(6, min(limit, (limit + 2) // 2))

    scope_results = await asyncio.gather(
        *[
            _search_single_scope(
                relate,
                evidence,
                scope=sc,
                mode=effective_mode,
                query_text=query,
                query_vec=query_vec,
                country=country,
                product_type=product_type,
                escalated_only=escalated_only,
                limit=per_scope_limit,
                classification=classification,
            )
            for sc in scopes
        ]
    )

    merged_hits: list[dict[str, Any]] = []
    executed_cypher: list[str] = []
    for hits, cyphers in scope_results:
        merged_hits.extend(hits)
        for c in cyphers:
            if c not in executed_cypher:
                executed_cypher.append(c)

    if scope == "all":
        merged_hits.sort(
            key=lambda h: (float(h.get("score") or 0.0), str(h.get("issue_date") or "")),
            reverse=True,
        )
        merged_hits = merged_hits[:limit]

    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    out: dict[str, Any] = {
        "results": merged_hits,
        "elapsed_ms": elapsed_ms,
        "embedding_ms": round(embedding_ms, 2),
        "executed_cypher": executed_cypher,
        "total": len(merged_hits),
    }
    if warning:
        out["warning"] = warning
    return out


async def get_inspection_detail(
    relate: RelateClient,
    evidence: EvidenceResolver,
    inspection_id: str,
) -> Optional[dict[str, Any]]:
    """Fetch complete Form 483 inspection, ordered observations, establishment, inspectors, and WLs."""
    q_header = """
    MATCH (i:Inspection {id: $id})
    OPTIONAL MATCH (i)-[:AT_ESTABLISHMENT]->(e:Establishment)
    OPTIONAL MATCH (e)-[:KNOWN_AS]->(f:Firm)
    OPTIONAL MATCH (i)-[:ISSUED_BY]->(off:DistrictOffice)
    OPTIONAL MATCH (i)-[:ISSUED_TO]->(rr:ReportRecipient)
    OPTIONAL MATCH (i)-[:SIGNED_BY]->(insp:Inspector)
    OPTIONAL MATCH (i)-[esc:ESCALATED_TO]->(w:WarningLetter)
    RETURN i.id AS id,
           i.cam AS cam,
           coalesce(e.fei, i.fei) AS fei,
           i.firm_name AS firm_name,
           i.firm_street_address AS firm_street_address,
           i.firm_location AS firm_location,
           i.establishment_type AS establishment_type,
           i.date_issued AS date_issued,
           i.date_issued_iso AS date_issued_iso,
           i.inspection_start_date_iso AS inspection_start_date_iso,
           i.inspection_end_date_iso AS inspection_end_date_iso,
           i.total_pages AS total_pages,
           i.observation_count AS observation_count,
           i.document_type AS document_type,
           i.escalated_to_warning_letter AS escalated_to_warning_letter,
           i.classification AS classification,
           i.classification_full AS classification_full,
           i.classification_all AS classification_all,
           i.fda_inspection_id AS fda_inspection_id,
           i.project_area AS project_area,
           i.product_type AS dashboard_product_type,
           i.source_file AS source_file,
           i.source_files AS source_files,
           e.id AS est_id,
           e.fda_legal_name AS fda_legal_name,
           e.fda_verified AS fda_verified,
           e.fda_verification_source AS fda_verification_source,
           e.fda_city AS fda_city,
           e.fda_state AS fda_state,
           e.fda_country AS fda_country,
           collect(DISTINCT f.display_name) AS firms,
           CASE WHEN off IS NOT NULL THEN {
             id: off.id, address: off.address, city: off.city, state: off.state
           } ELSE null END AS district_office,
           CASE WHEN rr IS NOT NULL THEN {
             canonical_name: rr.canonical_name, title: rr.title
           } ELSE null END AS recipient,
           collect(DISTINCT CASE WHEN insp IS NOT NULL THEN {
             key: insp.key, canonical_name: insp.canonical_name, titles: insp.titles
           } END) AS inspectors,
           collect(DISTINCT CASE WHEN w IS NOT NULL THEN {
             warning_letter_id: w.id,
             marcs_id: w.marcs_id,
             action_type: w.action_type,
             issue_date: w.issue_date,
             company_name: w.company_name,
             fda_legal_name: w.fda_legal_name,
             product_type: w.product_type,
             issuing_office: w.issuing_office,
             subject: w.subject,
             source_url: w.source_url,
             text_preview: w.text_preview,
             days_after_483: esc.days_after_483,
             date_text_confirmed: esc.date_text_confirmed
           } END) AS warning_letters
    """
    q_obs = """
    MATCH (i:Inspection {id: $id})-[:HAS_OBSERVATION]->(o:Observation)
    OPTIONAL MATCH (o)-[:CITES]->(c:CFRCitation)
    WITH o, collect(DISTINCT c.key) AS cfr_keys
    OPTIONAL MATCH (o)-[oc:OFFICIAL_CITATION]->(f:FDACitation)
    WITH o, cfr_keys, oc, f
    ORDER BY oc.score DESC
    WITH o, cfr_keys, collect(CASE WHEN f IS NOT NULL THEN {
           cfr: f.cfr, short_description: f.short_description,
           long_description: f.long_description, cite_id: f.cite_id,
           score: oc.score, method: oc.method,
           fy_frequency: f.fy_frequency, fy_years: f.fy_years, fy_counts: f.fy_counts
         } END)[0] AS official_citation
    RETURN o.id AS id,
           o.ordinal AS ordinal,
           o.number AS number,
           o.heading AS heading,
           o.is_repeat AS is_repeat,
           o.text AS observation_text,
           o.observation_text_gemini AS observation_text_gemini,
           o.pdf_page AS pdf_page,
           o.pdf_page_end AS pdf_page_end,
           o.printed_page AS printed_page,
           cfr_keys,
           official_citation
    ORDER BY o.ordinal ASC, o.id ASC
    """
    res_hdr, res_obs = await asyncio.gather(
        relate.query(q_header, {"id": inspection_id}),
        relate.query(q_obs, {"id": inspection_id}),
    )
    if not res_hdr.rows:
        return None

    h = res_hdr.rows[0]
    loc = parse_firm_location(h.get("firm_location"))
    pdf_stem, pdf_available = evidence.resolve_pdf(
        h.get("source_file"), h.get("source_files"), cam=h.get("cam")
    )
    fei = h.get("fei")
    fda_media_url = evidence.resolve_fda_media_url(pdf_stem=pdf_stem, cam=h.get("cam"), fei=fei)

    wls = [w for w in (h.get("warning_letters") or []) if w and w.get("warning_letter_id")]
    wls.sort(key=lambda x: (x.get("days_after_483") is None, x.get("days_after_483") or 9999))
    wl_pt = next((w.get("product_type") for w in wls if w.get("product_type")), None)

    observations = []
    for r in res_obs.rows:
        txt = r.get("observation_text") or ""
        gem = r.get("observation_text_gemini")
        observations.append(
            {
                "id": r["id"],
                "ordinal": r.get("ordinal"),
                "number": r.get("number"),
                "heading": r.get("heading"),
                "is_repeat": bool(r.get("is_repeat")),
                "observation_text": txt,
                "observation_text_gemini": gem,
                "reconciliation_status": compute_reconciliation_status(txt, gem),
                "pdf_page": r.get("pdf_page"),
                "pdf_page_end": r.get("pdf_page_end"),
                "printed_page": r.get("printed_page"),
                "cfr_citations": format_cfr_list(r.get("cfr_keys") or []),
                "official_citation": normalize_official_citation(r.get("official_citation")),
            }
        )

    inspectors = []
    for x in (h.get("inspectors") or []):
        if x and x.get("canonical_name"):
            titles = [t for t in (x.get("titles") or []) if t]
            inspectors.append(
                {
                    "key": x.get("key"),
                    "canonical_name": x.get("canonical_name"),
                    "titles": titles,
                    "title": ", ".join(titles) if titles else None,
                }
            )
    return {
        "inspection": {
            "id": h["id"],
            "cam": h.get("cam"),
            "fei_number": fei,
            "firm_name": h.get("firm_name"),
            "fda_legal_name": h.get("fda_legal_name") or h.get("firm_name"),
            "fda_verified": bool(h.get("fda_verified")),
            "city": h.get("fda_city") or loc.get("city"),
            "state": h.get("fda_state") or loc.get("state"),
            "country": h.get("fda_country") or loc.get("country"),
            "street_address": h.get("firm_street_address"),
            "establishment_type": h.get("establishment_type"),
            "product_type": infer_product_type(wl_pt, h.get("establishment_type")),
            "date_issued": h.get("date_issued"),
            "date_issued_iso": h.get("date_issued_iso"),
            "inspection_start_date_iso": h.get("inspection_start_date_iso"),
            "inspection_end_date_iso": h.get("inspection_end_date_iso"),
            "total_pages": h.get("total_pages"),
            "observation_count": h.get("observation_count") or len(observations),
            "document_type": h.get("document_type") or "FDA-483",
            "escalated_to_warning_letter": bool(h.get("escalated_to_warning_letter") or wls),
            "classification": h.get("classification"),
            "classification_full": h.get("classification_full"),
            "classification_all": _as_list(h.get("classification_all")),
            "fda_inspection_id": h.get("fda_inspection_id"),
            "project_area": _as_list(h.get("project_area")),
            "dashboard_product_type": _as_list(h.get("dashboard_product_type")),
            "district_office": h.get("district_office"),
            "recipient": h.get("recipient"),
        },
        "establishment": {
            "id": h.get("est_id"),
            "fei_number": fei,
            "fda_legal_name": h.get("fda_legal_name"),
            "fda_verified": bool(h.get("fda_verified")),
            "fda_verification_source": h.get("fda_verification_source"),
            "city": h.get("fda_city") or loc.get("city"),
            "state": h.get("fda_state") or loc.get("state"),
            "country": h.get("fda_country") or loc.get("country"),
            "firms": [f for f in (h.get("firms") or []) if f],
        },
        "observations": observations,
        "inspectors": inspectors,
        "district_office": h.get("district_office"),
        "warning_letters": wls,
        "escalations": wls,
        "pdf_stem": pdf_stem,
        "pdf_available": pdf_available,
        "fda_media_url": fda_media_url,
        "elapsed_ms": round(max(res_hdr.elapsed_ms, res_obs.elapsed_ms), 2),
        "executed_cypher": [res_hdr.executed_cypher, res_obs.executed_cypher],
    }


async def get_warning_letter_detail(
    relate: RelateClient,
    evidence: EvidenceResolver,
    wl_id: str,
    *,
    wl_json_dir: Optional[Path] = None,
    wl_pdf_dir: Optional[Path] = None,
) -> Optional[dict[str, Any]]:
    """Fetch full Warning Letter metadata, full local letter text, PDF availability, and linked Form 483(s)."""
    wl_key = (wl_id or "").strip()
    if wl_key.startswith("WarningLetter:"):
        wl_key = wl_key[len("WarningLetter:") :].strip()
    if not wl_key:
        return None

    q_wl = """
    MATCH (w:WarningLetter)
    WHERE w.id = $id OR w.marcs_id = $id
    OPTIONAL MATCH (e:Establishment)-[:RECEIVED_WARNING_LETTER]->(w)
    OPTIONAL MATCH (i:Inspection)-[esc:ESCALATED_TO]->(w)
    OPTIONAL MATCH (i)-[:AT_ESTABLISHMENT]->(ie:Establishment)
    WITH w,
         collect(DISTINCT e)[0] AS e1,
         collect(DISTINCT ie)[0] AS e2,
         collect(DISTINCT CASE WHEN i IS NOT NULL THEN {
           inspection_id: i.id,
           cam: i.cam,
           fei: coalesce(i.fei, ie.fei),
           firm_name: i.firm_name,
           date_issued_iso: i.date_issued_iso,
           establishment_type: i.establishment_type,
           observation_count: i.observation_count,
           total_pages: i.total_pages,
           source_file: i.source_file,
           source_files: i.source_files,
           days_after_483: esc.days_after_483,
           match_tier: esc.match_tier,
           date_text_confirmed: esc.date_text_confirmed
         } END) AS inspections
    WITH w, coalesce(e1, e2) AS est, inspections
    RETURN w.id AS id,
           w.marcs_id AS marcs_id,
           coalesce(w.fei, est.fei) AS fei,
           w.action_type AS action_type,
           w.issue_date AS issue_date,
           w.company_name AS company_name,
           coalesce(est.fda_legal_name, w.fda_legal_name) AS fda_legal_name,
           w.product_type AS product_type,
           w.issuing_office AS issuing_office,
           w.subject AS subject,
           w.source_url AS source_url,
           w.text_preview AS text_preview,
           w.has_local_text AS has_local_text,
           w.local_json_path AS local_json_path,
           w.match_tier AS match_tier,
           est.id AS est_id,
           est.fda_verified AS fda_verified,
           est.fda_city AS fda_city,
           est.fda_state AS fda_state,
           est.fda_country AS fda_country,
           inspections
    LIMIT 1
    """
    res = await relate.query(q_wl, {"id": wl_key})
    if not res.rows:
        return None

    r = res.rows[0]
    fei = r.get("fei") or None
    enriched_inspections: list[dict[str, Any]] = []
    for raw_insp in r.get("inspections") or []:
        if not raw_insp or not raw_insp.get("inspection_id"):
            continue
        insp_fei = raw_insp.get("fei") or fei
        pdf_stem, pdf_available = evidence.resolve_pdf(
            raw_insp.get("source_file"),
            raw_insp.get("source_files"),
            cam=raw_insp.get("cam"),
        )
        fda_media_url = evidence.resolve_fda_media_url(
            pdf_stem=pdf_stem,
            cam=raw_insp.get("cam"),
            fei=insp_fei,
        )
        enriched_inspections.append(
            {
                "id": raw_insp["inspection_id"],
                "inspection_id": raw_insp["inspection_id"],
                "cam": raw_insp.get("cam"),
                "fei_number": insp_fei,
                "firm_name": raw_insp.get("firm_name"),
                "date_issued_iso": raw_insp.get("date_issued_iso"),
                "establishment_type": raw_insp.get("establishment_type"),
                "observation_count": raw_insp.get("observation_count"),
                "total_pages": raw_insp.get("total_pages"),
                "days_after_483": raw_insp.get("days_after_483"),
                "match_tier": raw_insp.get("match_tier"),
                "date_text_confirmed": bool(raw_insp.get("date_text_confirmed")),
                "pdf_stem": pdf_stem,
                "pdf_available": pdf_available,
                "fda_media_url": fda_media_url,
            }
        )

    enriched_inspections.sort(
        key=lambda x: (
            0 if x["pdf_available"] else 1,
            x.get("days_after_483") is None,
            x.get("days_after_483") or 9999,
        )
    )
    primary_insp = enriched_inspections[0] if enriched_inspections else None
    text_preview = r.get("text_preview") or None
    raw_full_text = resolve_wl_json_text(
        wl_json_dir, r.get("local_json_path"), r.get("marcs_id")
    )
    full_text = raw_full_text or text_preview
    has_local_text = (
        bool(r.get("has_local_text"))
        if r.get("has_local_text") is not None
        else bool(full_text)
    )
    archive_pdf = resolve_wl_archive_pdf(wl_pdf_dir, r.get("marcs_id"))
    wl_pdf_available = bool(full_text or archive_pdf is not None)
    wl_pdf_url = f"/api/warning-letter/{r['id']}/pdf" if wl_pdf_available else None

    return {
        "id": r["id"],
        "warning_letter_id": r["id"],
        "marcs_id": r.get("marcs_id"),
        "fei": fei,
        "fei_number": fei,
        "action_type": r.get("action_type") or "Warning Letter",
        "issue_date": r.get("issue_date") or None,
        "company_name": r.get("company_name") or None,
        "fda_legal_name": r.get("fda_legal_name") or r.get("company_name"),
        "product_type": r.get("product_type") or None,
        "issuing_office": r.get("issuing_office") or None,
        "subject": r.get("subject") or None,
        "source_url": r.get("source_url") or None,
        "text_preview": text_preview,
        "full_text": full_text,
        "has_local_text": has_local_text,
        "wl_pdf_available": wl_pdf_available,
        "wl_pdf_url": wl_pdf_url,
        "match_tier": r.get("match_tier") or None,
        "establishment": {
            "id": r.get("est_id"),
            "fei_number": fei,
            "fda_legal_name": r.get("fda_legal_name"),
            "fda_verified": bool(r.get("fda_verified")),
            "city": r.get("fda_city"),
            "state": r.get("fda_state"),
            "country": r.get("fda_country"),
        }
        if (r.get("est_id") or fei)
        else None,
        "inspection": primary_insp,
        "linked_inspections": enriched_inspections,
        "inspection_id": primary_insp["inspection_id"] if primary_insp else None,
        "linked_inspection_id": primary_insp["inspection_id"] if primary_insp else None,
        "days_after_483": primary_insp["days_after_483"] if primary_insp else None,
        "pdf_stem": primary_insp["pdf_stem"] if primary_insp else None,
        "pdf_available": primary_insp["pdf_available"] if primary_insp else False,
        "fda_media_url": (
            primary_insp["fda_media_url"]
            if primary_insp
            else evidence.resolve_fda_media_url(fei=fei)
        ),
        "elapsed_ms": res.elapsed_ms,
        "executed_cypher": [res.executed_cypher],
    }


async def get_recall_detail(
    relate: RelateClient,
    evidence: EvidenceResolver,
    recall_id: str,
    *,
    recall_json_dir: Optional[Path] = None,
) -> Optional[dict[str, Any]]:
    """Fetch full Recall Event metadata, ALCOA+ immutable JSON snapshot (products, press releases, audit history), and related Form 483s."""
    key = (recall_id or "").strip()
    if key.startswith("Recall:"):
        key = key[len("Recall:") :].strip()
    if not key:
        return None
    event_id_clean = key[len("RECALL:") :] if key.startswith("RECALL:") else key
    canonical_id = f"RECALL:{event_id_clean}"

    q_rc = """
    MATCH (rc:Recall)
    WHERE rc.id = $cid OR rc.event_id = $eid
    OPTIONAL MATCH (e:Establishment)-[:HAD_RECALL]->(rc)
    OPTIONAL MATCH (i:Inspection)-[rel:RELATED_RECALL]->(rc)
    WITH rc, collect(DISTINCT e)[0] AS est,
         collect(DISTINCT CASE WHEN i IS NOT NULL THEN {
           inspection_id: i.id,
           cam: i.cam,
           fei: coalesce(i.fei, rc.fei),
           firm_name: i.firm_name,
           date_issued_iso: i.date_issued_iso,
           observation_count: i.observation_count,
           source_file: i.source_file,
           source_files: i.source_files,
           days_from_483: rel.days_from_483,
           timing: rel.timing
         } END) AS related_inspections
    RETURN rc.id AS id,
           rc.event_id AS event_id,
           coalesce(rc.fei, est.fei) AS fei,
           rc.fei_match_type AS fei_match_type,
           rc.recalling_firm AS recalling_firm,
           rc.surviving_firm AS surviving_firm,
           rc.surviving_fei AS surviving_fei,
           coalesce(est.fda_legal_name, rc.recalling_firm) AS fda_legal_name,
           est.fda_verified AS fda_verified,
           coalesce(rc.city, est.fda_city) AS city,
           coalesce(rc.state, est.fda_state) AS state,
           coalesce(rc.country, est.fda_country) AS country,
           rc.center AS center,
           rc.product_type AS product_type,
           rc.classification AS classification,
           rc.status AS status,
           rc.voluntary_mandated AS voluntary_mandated,
           rc.initial_firm_notification AS initial_firm_notification,
           rc.distribution_pattern AS distribution_pattern,
           rc.reason_for_recall AS reason_for_recall,
           rc.product_summary AS product_summary,
           rc.recall_numbers AS recall_numbers,
           rc.product_count AS product_count,
           rc.initiation_date AS initiation_date,
           rc.classification_date AS classification_date,
           rc.enforcement_report_date AS enforcement_report_date,
           rc.termination_date AS termination_date,
           rc.event_last_modified AS event_last_modified,
           rc.official_ires_url AS official_ires_url,
           rc.press_release_urls AS press_release_urls,
           rc.press_release_count AS press_release_count,
           rc.audit_history_count AS audit_history_count,
           rc.product_ndcs AS product_ndcs,
           rc.application_numbers AS application_numbers,
           rc.record_sha256 AS record_sha256,
           rc.source_bulk_sha256 AS source_bulk_sha256,
           rc.retrieved_at_utc AS retrieved_at_utc,
           related_inspections
    LIMIT 1
    """
    res = await relate.query(q_rc, {"cid": canonical_id, "eid": event_id_clean})
    if not res.rows:
        return None
    r = res.rows[0]
    eid = str(r.get("event_id") or event_id_clean)
    alcoa_doc = resolve_recall_json(recall_json_dir, eid)

    enriched_insps: list[dict[str, Any]] = []
    for raw_i in r.get("related_inspections") or []:
        if not raw_i or not raw_i.get("inspection_id"):
            continue
        pdf_stem, pdf_available = evidence.resolve_pdf(
            raw_i.get("source_file"), raw_i.get("source_files"), cam=raw_i.get("cam")
        )
        enriched_insps.append(
            {
                "inspection_id": raw_i["inspection_id"],
                "firm_name": raw_i.get("firm_name"),
                "date_issued_iso": raw_i.get("date_issued_iso"),
                "observation_count": raw_i.get("observation_count"),
                "days_from_483": raw_i.get("days_from_483"),
                "timing": raw_i.get("timing"),
                "pdf_stem": pdf_stem,
                "pdf_available": pdf_available,
            }
        )
    enriched_insps.sort(key=lambda x: abs(int(x.get("days_from_483") or 0)))

    products = []
    for pr in (alcoa_doc or {}).get("raw_ires_rows") or []:
        products.append(
            {
                "recall_number": pr.get("RECALLNUM"),
                "product_id": pr.get("PRODUCTID"),
                "product_description": pr.get("PRODUCTDESCRIPTIONTXT"),
                "quantity": pr.get("PRODUCTDISTRIBUTEDQUANTITY"),
                "code_info": pr.get("CODEINFORMATION"),
                "classification": pr.get("CENTERCLASSIFICATIONTYPETXT"),
                "status": pr.get("PHASETXT"),
            }
        )

    rid = str(r.get("id") or canonical_id)
    return {
        "id": rid,
        "event_id": eid,
        "fei_number": r.get("fei"),
        "fei_match_type": r.get("fei_match_type") or "FIRMFEINUM",
        "recalling_firm": r.get("recalling_firm"),
        "surviving_firm": r.get("surviving_firm"),
        "surviving_fei": r.get("surviving_fei"),
        "fda_legal_name": r.get("fda_legal_name"),
        "fda_verified": bool(r.get("fda_verified")),
        "city": r.get("city"),
        "state": r.get("state"),
        "country": r.get("country"),
        "center": r.get("center"),
        "product_type": r.get("product_type"),
        "classification": r.get("classification"),
        "status": r.get("status"),
        "voluntary_mandated": r.get("voluntary_mandated"),
        "initial_firm_notification": r.get("initial_firm_notification"),
        "distribution_pattern": r.get("distribution_pattern"),
        "reason_for_recall": r.get("reason_for_recall"),
        "product_summary": r.get("product_summary"),
        "recall_numbers": r.get("recall_numbers") or [],
        "product_count": int(r.get("product_count") or len(products) or 0),
        "initiation_date": r.get("initiation_date"),
        "classification_date": r.get("classification_date"),
        "enforcement_report_date": r.get("enforcement_report_date"),
        "termination_date": r.get("termination_date"),
        "event_last_modified": r.get("event_last_modified"),
        "official_ires_url": r.get("official_ires_url") or f"https://www.accessdata.fda.gov/scripts/ires/?Event={eid}",
        "press_release_urls": r.get("press_release_urls") or [],
        "press_releases": (alcoa_doc or {}).get("press_releases") or [],
        "audit_history": (alcoa_doc or {}).get("audit_history") or [],
        "audit_history_count": int(r.get("audit_history_count") or len((alcoa_doc or {}).get("audit_history") or [])),
        "products": products,
        "product_ndcs": r.get("product_ndcs") or [],
        "application_numbers": r.get("application_numbers") or [],
        "record_sha256": r.get("record_sha256"),
        "source_bulk_sha256": r.get("source_bulk_sha256"),
        "retrieved_at_utc": r.get("retrieved_at_utc"),
        "alcoa_snapshot_available": alcoa_doc is not None,
        "recall_pdf_available": True,
        "recall_pdf_url": f"/api/recall/{rid}/pdf",
        "related_inspections": enriched_insps,
        "_alcoa_doc": alcoa_doc,
    }


async def get_graph_overview(
    relate: RelateClient,
    evidence: EvidenceResolver,
    limit: int = 60,
) -> dict[str, Any]:
    """Build an escalated regulatory overview subgraph bounded around `limit` nodes."""
    max_nodes = max(12, min(limit, 200))
    insp_limit = max(3, min(14, max_nodes // 5))
    q_escalated = """
    MATCH (e:Establishment)<-[:AT_ESTABLISHMENT]-(i:Inspection)-[esc:ESCALATED_TO]->(w:WarningLetter)
    WITH e, i, esc, w,
         CASE WHEN w.has_local_text = true THEN 0 ELSE 1 END AS wl_rank
    ORDER BY wl_rank ASC, esc.days_after_483 ASC, w.issue_date DESC
    LIMIT $insp_limit
    OPTIONAL MATCH (e)-[:KNOWN_AS]->(f:Firm)
    OPTIONAL MATCH (i)-[:ISSUED_BY]->(off:DistrictOffice)
    OPTIONAL MATCH (i)-[:SIGNED_BY]->(p:Inspector)
    OPTIONAL MATCH (i)-[:HAS_OBSERVATION]->(o:Observation)
    OPTIONAL MATCH (o)-[:CITES]->(c:CFRCitation)
    WITH e, i, esc, w, wl_rank,
         collect(DISTINCT f.display_name)[0] AS firm_name_node,
         collect(DISTINCT off)[0] AS office,
         collect(DISTINCT p)[0] AS inspector,
         o,
         collect(DISTINCT c.key) AS cfr_keys
    ORDER BY wl_rank ASC, esc.days_after_483 ASC, w.issue_date DESC, o.ordinal ASC
    WITH e, i, esc, w, wl_rank, firm_name_node, office, inspector,
         collect(CASE WHEN o IS NOT NULL THEN {
           obs_id: o.id, obs_number: o.number, obs_heading: o.heading,
           obs_text: o.text, is_repeat: o.is_repeat,
           pdf_page: o.pdf_page, pdf_page_end: o.pdf_page_end, printed_page: o.printed_page,
           cfr_keys: cfr_keys
         } END)[0..2] AS sample_obs
    RETURN e.id AS est_id, e.fei AS fei, e.fda_legal_name AS fda_legal_name,
           e.fda_country AS fda_country, e.fda_verified AS fda_verified,
           firm_name_node,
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
           office.id AS off_id, office.city AS off_city, office.state AS off_state,
           inspector.key AS insp_key, inspector.canonical_name AS inspector_name,
           sample_obs
    ORDER BY wl_rank ASC, days_after_483 ASC, wl_date DESC
    LIMIT $insp_limit
    """
    q_fallback = """
    MATCH (e:Establishment)<-[:AT_ESTABLISHMENT]-(i:Inspection)
    OPTIONAL MATCH (e)-[:KNOWN_AS]->(f:Firm)
    OPTIONAL MATCH (i)-[:ISSUED_BY]->(off:DistrictOffice)
    OPTIONAL MATCH (i)-[:SIGNED_BY]->(p:Inspector)
    OPTIONAL MATCH (i)-[:HAS_OBSERVATION]->(o:Observation)
    OPTIONAL MATCH (o)-[:CITES]->(c:CFRCitation)
    WITH e, i,
         collect(DISTINCT f.display_name)[0] AS firm_name_node,
         collect(DISTINCT off)[0] AS office,
         collect(DISTINCT p)[0] AS inspector,
         o,
         collect(DISTINCT c.key) AS cfr_keys
    ORDER BY i.date_issued_iso DESC, o.ordinal ASC
    WITH e, i, firm_name_node, office, inspector,
         collect(CASE WHEN o IS NOT NULL THEN {
           obs_id: o.id, obs_number: o.number, obs_heading: o.heading,
           obs_text: o.text, is_repeat: o.is_repeat,
           pdf_page: o.pdf_page, pdf_page_end: o.pdf_page_end, printed_page: o.printed_page,
           cfr_keys: cfr_keys
         } END)[0..2] AS sample_obs
    RETURN e.id AS est_id, e.fei AS fei, e.fda_legal_name AS fda_legal_name,
           e.fda_country AS fda_country, e.fda_verified AS fda_verified,
           firm_name_node,
           i.id AS insp_id, i.cam AS cam, i.firm_name AS firm_name,
           i.date_issued_iso AS date_issued_iso, i.establishment_type AS establishment_type,
           i.observation_count AS observation_count, i.escalated_to_warning_letter AS escalated_to_warning_letter,
           i.classification AS insp_classification,
           i.source_file AS source_file, i.source_files AS source_files, i.total_pages AS total_pages,
           null AS wl_id, null AS marcs_id, null AS action_type, null AS wl_company,
           null AS wl_date, null AS wl_product_type, null AS issuing_office,
           null AS wl_subject, null AS wl_url, null AS wl_text_preview,
           null AS wl_has_local_text, null AS days_after_483,
           office.id AS off_id, office.city AS off_city, office.state AS off_state,
           inspector.key AS insp_key, inspector.canonical_name AS inspector_name,
           sample_obs
    LIMIT $insp_limit
    """
    res = await relate.query(q_escalated, {"insp_limit": insp_limit})
    rows = res.rows
    if not rows:
        res = await relate.query(q_fallback, {"insp_limit": insp_limit})
        rows = res.rows

    gb = GraphBuilder(evidence)
    for r in rows:
        if len(gb.nodes) >= max_nodes:
            break
        est_nid = gb.add_establishment(
            r.get("est_id"),
            r.get("fei"),
            fda_legal_name=r.get("fda_legal_name"),
            firm_name=r.get("firm_name"),
            country=r.get("fda_country"),
            fda_verified=bool(r.get("fda_verified")),
        )
        if not est_nid:
            continue
        if r.get("firm_name_node") and len(gb.nodes) < max_nodes:
            f_nid = gb.add_node(
                f"Firm:{r['firm_name_node'].lower()}",
                "Firm",
                r["firm_name_node"],
                {"display_name": r["firm_name_node"]},
            )
            gb.add_rel(est_nid, f_nid, "KNOWN_AS")

        insp_nid = gb.add_inspection(r)
        if insp_nid:
            gb.add_rel(insp_nid, est_nid, "AT_ESTABLISHMENT")

            if r.get("wl_id") and len(gb.nodes) < max_nodes:
                wl_nid = gb.add_warning_letter(r)
                days = r.get("days_after_483")
                if wl_nid:
                    gb.add_rel(
                        insp_nid,
                        wl_nid,
                        "ESCALATED_TO",
                        caption=f"ESCALATED ({days}d)" if days is not None else "ESCALATED_TO",
                        properties={"days_after_483": days},
                    )
                    gb.add_rel(est_nid, wl_nid, "RECEIVED_WARNING_LETTER")

            if r.get("off_id") and len(gb.nodes) < max_nodes:
                off_label = f"FDA {r.get('off_city') or ''} {r.get('off_state') or ''}".strip() or r["off_id"]
                off_nid = gb.add_node(
                    f"DistrictOffice:{r['off_id']}",
                    "DistrictOffice",
                    off_label,
                    {"id": r["off_id"], "city": r.get("off_city"), "state": r.get("off_state")},
                )
                gb.add_rel(insp_nid, off_nid, "ISSUED_BY")

            if r.get("insp_key") and len(gb.nodes) < max_nodes:
                p_nid = gb.add_node(
                    f"Inspector:{r['insp_key']}",
                    "Inspector",
                    r.get("inspector_name") or r["insp_key"],
                    {"key": r["insp_key"], "canonical_name": r.get("inspector_name")},
                )
                gb.add_rel(insp_nid, p_nid, "SIGNED_BY")

            for obs in r.get("sample_obs") or []:
                if not obs or len(gb.nodes) >= max_nodes:
                    continue
                obs_nid = gb.add_observation(obs, r)
                if obs_nid:
                    gb.add_rel(insp_nid, obs_nid, "HAS_OBSERVATION")
                    for ck in (obs.get("cfr_keys") or [])[:2]:
                        if not ck or len(gb.nodes) >= max_nodes:
                            continue
                        c_nid = gb.add_cfr(ck)
                        if c_nid:
                            gb.add_rel(obs_nid, c_nid, "CITES")

    return gb.as_explorer_graph(res.elapsed_ms, [res.executed_cypher])


async def get_graph_establishment(
    relate: RelateClient,
    evidence: EvidenceResolver,
    fei_raw: str,
) -> Optional[dict[str, Any]]:
    """Build multi-hop ego graph for a specific Establishment FEI."""
    fei = fei_raw.strip()
    if fei.upper().startswith("FEI:"):
        fei = fei[4:].strip()

    q_est = """
    MATCH (e:Establishment)
    WHERE e.fei = $fei OR e.id = $est_id
    OPTIONAL MATCH (e)-[:KNOWN_AS]->(f:Firm)
    OPTIONAL MATCH (e)-[:RECEIVED_WARNING_LETTER]->(w:WarningLetter)
    RETURN e.id AS est_id, e.fei AS fei, e.fda_legal_name AS fda_legal_name,
           e.fda_city AS fda_city, e.fda_state AS fda_state, e.fda_country AS fda_country,
           e.fda_verified AS fda_verified, e.fda_verification_source AS fda_verification_source,
           collect(DISTINCT CASE WHEN f IS NOT NULL THEN {key: f.key, display_name: f.display_name} END) AS firms,
           collect(DISTINCT CASE WHEN w IS NOT NULL THEN {
             id: w.id, marcs_id: w.marcs_id, fei: coalesce(w.fei, e.fei),
             action_type: w.action_type, issue_date: w.issue_date,
             company_name: w.company_name, fda_legal_name: w.fda_legal_name,
             product_type: w.product_type, issuing_office: w.issuing_office,
             subject: w.subject, source_url: w.source_url,
             text_preview: w.text_preview, has_local_text: w.has_local_text
           } END) AS wls
    """
    q_insp = """
    MATCH (e:Establishment)<-[:AT_ESTABLISHMENT]-(i:Inspection)
    WHERE e.fei = $fei OR e.id = $est_id
    OPTIONAL MATCH (i)-[esc:ESCALATED_TO]->(w:WarningLetter)
    OPTIONAL MATCH (i)-[:ISSUED_BY]->(off:DistrictOffice)
    OPTIONAL MATCH (i)-[:ISSUED_TO]->(rr:ReportRecipient)
    OPTIONAL MATCH (i)-[:SIGNED_BY]->(p:Inspector)
    OPTIONAL MATCH (i)-[:HAS_OBSERVATION]->(o:Observation)
    OPTIONAL MATCH (o)-[:CITES]->(c:CFRCitation)
    WITH i, e, w, esc, off, rr,
         collect(DISTINCT CASE WHEN p IS NOT NULL THEN {key: p.key, canonical_name: p.canonical_name} END) AS inspectors,
         o,
         collect(DISTINCT c.key) AS cfr_keys
    ORDER BY i.date_issued_iso DESC, o.ordinal ASC
    RETURN i.id AS insp_id, i.cam AS cam, coalesce(e.fei, i.fei) AS fei,
           i.firm_name AS firm_name, i.date_issued_iso AS date_issued_iso,
           i.establishment_type AS establishment_type, i.observation_count AS observation_count,
           i.escalated_to_warning_letter AS escalated_to_warning_letter,
           i.classification AS insp_classification,
           i.source_file AS source_file, i.source_files AS source_files, i.total_pages AS total_pages,
           w.id AS esc_wl_id, esc.days_after_483 AS days_after_483,
           CASE WHEN w IS NOT NULL THEN {
             id: w.id, marcs_id: w.marcs_id, fei: coalesce(w.fei, e.fei),
             action_type: w.action_type, issue_date: w.issue_date,
             company_name: w.company_name, fda_legal_name: w.fda_legal_name,
             product_type: w.product_type, issuing_office: w.issuing_office,
             subject: w.subject, source_url: w.source_url,
             text_preview: w.text_preview, has_local_text: w.has_local_text
           } ELSE null END AS esc_wl,
           CASE WHEN off IS NOT NULL THEN {id: off.id, city: off.city, state: off.state} ELSE null END AS office,
           CASE WHEN rr IS NOT NULL THEN {key: rr.key, canonical_name: rr.canonical_name, title: rr.title} ELSE null END AS recipient,
           inspectors,
           collect(CASE WHEN o IS NOT NULL THEN {
             obs_id: o.id, obs_number: o.number, obs_heading: o.heading,
             obs_text: o.text, is_repeat: o.is_repeat,
             pdf_page: o.pdf_page, pdf_page_end: o.pdf_page_end, printed_page: o.printed_page,
             cfr_keys: cfr_keys
           } END) AS observations
    """
    params = {"fei": fei, "est_id": f"FEI:{fei}"}
    q_recalls = """
    MATCH (e:Establishment)-[:HAD_RECALL]->(rc:Recall)
    WHERE e.fei = $fei OR e.id = $est_id
    OPTIONAL MATCH (i:Inspection)-[rel:RELATED_RECALL]->(rc)
    WITH rc, e, collect(DISTINCT CASE WHEN i IS NOT NULL THEN {inspection_id: i.id, days_from_483: rel.days_from_483} END) AS rel_insps
    ORDER BY CASE rc.classification WHEN 'Class I' THEN 1 WHEN 'Class II' THEN 2 WHEN 'Class III' THEN 3 ELSE 4 END ASC,
             rc.initiation_date DESC
    LIMIT 12
    RETURN rc.id AS id, rc.event_id AS event_id, coalesce(rc.fei, e.fei) AS fei,
           rc.recalling_firm AS recalling_firm, rc.classification AS classification,
           rc.status AS status, rc.center AS center, rc.product_type AS product_type,
           rc.initiation_date AS initiation_date, rc.classification_date AS classification_date,
           rc.enforcement_report_date AS enforcement_report_date, rc.product_count AS product_count,
           rc.reason_for_recall AS reason_for_recall, rc.product_summary AS product_summary,
           rc.official_ires_url AS official_ires_url, rc.record_sha256 AS record_sha256,
           rc.press_release_count AS press_release_count, rc.audit_history_count AS audit_history_count,
           rel_insps
    """
    res_est, res_insp, res_recalls = await asyncio.gather(
        relate.query(q_est, params),
        relate.query(q_insp, params),
        relate.query(q_recalls, params),
    )
    if not res_est.rows:
        return None

    er = res_est.rows[0]
    gb = GraphBuilder(evidence)
    est_nid = gb.add_establishment(
        er["est_id"],
        er.get("fei") or fei,
        fda_legal_name=er.get("fda_legal_name"),
        city=er.get("fda_city"),
        state=er.get("fda_state"),
        country=er.get("fda_country"),
        fda_verified=bool(er.get("fda_verified")),
        fda_verification_source=er.get("fda_verification_source"),
    )
    if not est_nid:
        return None

    for f in er.get("firms") or []:
        if f and f.get("key"):
            fnid = gb.add_node(f"Firm:{f['key']}", "Firm", f.get("display_name") or f["key"], f)
            gb.add_rel(est_nid, fnid, "KNOWN_AS")

    esc_by_wl: dict[str, dict[str, Any]] = {}
    for ir in res_insp.rows:
        ewl = ir.get("esc_wl_id")
        if not ewl:
            continue
        cur = esc_by_wl.get(ewl)
        days = ir.get("days_after_483")
        cur_days = cur.get("days_after_483") if cur else None
        if cur is None or (days is not None and (cur_days is None or days < cur_days)):
            esc_by_wl[ewl] = ir

    def _register_wl(w_map: dict[str, Any]) -> Optional[str]:
        esc_row = esc_by_wl.get(w_map["id"])
        pdf_stem: Optional[str] = None
        pdf_available = False
        fda_media_url = evidence.resolve_fda_media_url(
            fei=w_map.get("fei") or er.get("fei") or fei
        )
        if esc_row:
            pdf_stem, pdf_available = evidence.resolve_pdf(
                esc_row.get("source_file"),
                esc_row.get("source_files"),
                cam=esc_row.get("cam"),
            )
            fda_media_url = evidence.resolve_fda_media_url(
                pdf_stem=pdf_stem,
                cam=esc_row.get("cam"),
                fei=esc_row.get("fei") or fei,
            )
        wnid = gb.add_warning_letter(
            w_map,
            linked_inspection_id=esc_row.get("insp_id") if esc_row else None,
            days_after_483=esc_row.get("days_after_483") if esc_row else None,
            pdf_stem=pdf_stem,
            pdf_available=pdf_available,
            fda_media_url=fda_media_url,
        )
        if wnid:
            gb.add_rel(est_nid, wnid, "RECEIVED_WARNING_LETTER")
        return wnid

    for w in er.get("wls") or []:
        if w and w.get("id"):
            _register_wl(w)

    for ir in res_insp.rows:
        insp_nid = gb.add_inspection(ir)
        if not insp_nid:
            continue
        gb.add_rel(insp_nid, est_nid, "AT_ESTABLISHMENT")

        if ir.get("esc_wl_id"):
            wl_nid = f"WarningLetter:{ir['esc_wl_id']}"
            if wl_nid not in gb.nodes and ir.get("esc_wl"):
                _register_wl(ir["esc_wl"])
            if wl_nid in gb.nodes:
                days = ir.get("days_after_483")
                gb.add_rel(
                    insp_nid,
                    wl_nid,
                    "ESCALATED_TO",
                    caption=f"ESCALATED ({days}d)" if days is not None else "ESCALATED_TO",
                    properties={"days_after_483": days},
                )

        off = ir.get("office")
        if off and off.get("id"):
            onid = gb.add_node(
                f"DistrictOffice:{off['id']}",
                "DistrictOffice",
                f"FDA {off.get('city') or ''} {off.get('state') or ''}".strip() or off["id"],
                off,
            )
            gb.add_rel(insp_nid, onid, "ISSUED_BY")

        rr = ir.get("recipient")
        if rr and rr.get("key"):
            rnid = gb.add_node(
                f"ReportRecipient:{rr['key']}",
                "ReportRecipient",
                rr.get("canonical_name") or rr["key"],
                rr,
            )
            gb.add_rel(insp_nid, rnid, "ISSUED_TO")

        for p in ir.get("inspectors") or []:
            if p and p.get("key"):
                pnid = gb.add_node(
                    f"Inspector:{p['key']}",
                    "Inspector",
                    p.get("canonical_name") or p["key"],
                    p,
                )
                gb.add_rel(insp_nid, pnid, "SIGNED_BY")

        for obs in (ir.get("observations") or [])[:12]:
            if not obs:
                continue
            obs_nid = gb.add_observation(obs, ir)
            if obs_nid:
                gb.add_rel(insp_nid, obs_nid, "HAS_OBSERVATION")
                for ck in (obs.get("cfr_keys") or [])[:5]:
                    if not ck:
                        continue
                    cnid = gb.add_cfr(ck)
                    if cnid:
                        gb.add_rel(obs_nid, cnid, "CITES")

    for rc in res_recalls.rows:
        rel_insps = [x for x in (rc.get("rel_insps") or []) if x and x.get("inspection_id")]
        first_rel = rel_insps[0] if rel_insps else None
        rc_nid = gb.add_recall(
            rc,
            linked_inspection_id=first_rel["inspection_id"] if first_rel else None,
            days_from_483=first_rel.get("days_from_483") if first_rel else None,
        )
        if rc_nid:
            if est_nid:
                gb.add_rel(est_nid, rc_nid, "HAD_RECALL")
            for ri in rel_insps:
                insp_key = f"Inspection:{ri['inspection_id']}"
                if insp_key in gb.nodes:
                    gb.add_rel(
                        insp_key,
                        rc_nid,
                        "RELATED_RECALL",
                        {"days_from_483": ri.get("days_from_483")},
                    )

    return gb.as_explorer_graph(
        round(max(res_est.elapsed_ms, res_insp.elapsed_ms, res_recalls.elapsed_ms), 2),
        [res_est.executed_cypher, res_insp.executed_cypher, res_recalls.executed_cypher],
    )
